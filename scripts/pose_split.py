#!/usr/bin/env python3
"""Pose-based limb candidate generation (production pipeline integration).

Replaces the experimental .still2rig-psd/pose-prototype code with a clean,
debug-free implementation that can run as part of `finalize`.

Input : <job>/processed/layers/  (handwear.png, legwear.png, footwear.png, src_img.png)
Output: <job>/processed/pose/
          candidates/<TARGET>.png   (only quality=accepted layers)
          pose-landmarks.json       (DWPose joints + confidence, character-side)
          rig-manifest.json         (candidate quality + image/character side)

Candidate targets use CHARACTER-side naming (front-facing character):
  image-left  (COCO r_*)  ->  Character Right -> *_R
  image-right (COCO l_*)  ->  Character Left  -> *_L

Quality states per candidate:
  accepted     - limb was cleanly split and the subdivided layer is usable
  ambiguous    - connected-component scores were too close / too far; the
                 original coarse layer must remain (no subdivided layer)
  unavailable  - the source layer is empty or joints could not be detected

Arms use connected-component assignment (A0) and split into
Shoulder / UpperArm / Forearm / Hand (Shoulder boundary adjustable).
Legs use polyline-distance logic and split into Thigh / Knee / LowerLeg,
where the knee is a band centred on the knee landmark (adjustable width).
Feet keep the ankle-mid split; an empty footwear layer yields no Foot candidate.

This script never modifies processed/layers; it only writes under
processed/pose/. The finalize integration decides which accepted candidates
are copied into processed/layers for PSD assembly.
"""
import argparse
import json
import os
import sys

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image

PROJECT_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

# ---- body parts (image side, matching See-through / split-lr) ----
BODY_NAMES = [
    "nose", "l_eye", "r_eye", "l_ear", "r_ear",
    "l_shoulder", "r_shoulder", "l_elbow", "r_elbow", "l_wrist", "r_wrist",
    "l_hip", "r_hip", "l_knee", "r_knee", "l_ankle", "r_ankle",
]
IMG_W = 1280

# Component tuning defaults (not final production thresholds; see report).
MIN_COMPONENT_PIXELS = 30
PIXEL_SAMPLE = 4


def preprocess(bgr_img, target_w=288, target_h=384):
    h, w = bgr_img.shape[:2]
    scale = target_w / w
    new_h = round(h * scale)
    resized = cv2.resize(bgr_img, (target_w, new_h), interpolation=cv2.INTER_LANCZOS4)
    canvas = np.full((target_h, target_w, 3), 114, dtype=np.float32)
    pad_top = (target_h - new_h) // 2
    canvas[pad_top:pad_top + new_h, :, :] = resized.astype(np.float32)
    mean = np.array([123.675, 116.28, 103.53], dtype=np.float32)
    std = np.array([58.395, 57.12, 57.375], dtype=np.float32)
    norm = (canvas - mean) / std
    return norm.transpose(2, 0, 1)[None].astype(np.float32), pad_top


def detect_joints(bgr_img, session, keypoints=None):
    """Return body joints, or named model indexes, in the pose coordinate scale."""
    input_, pad_top = preprocess(bgr_img)
    out = session.run(None, {"input": input_})
    simcc_x, simcc_y = out[0], out[1]
    x_norm = np.argmax(simcc_x, axis=-1)[0].astype(np.float32) / simcc_x.shape[-1]
    y_norm = np.argmax(simcc_y, axis=-1)[0].astype(np.float32) / simcc_y.shape[-1]
    x_conf = np.max(simcc_x, axis=-1)[0]
    y_conf = np.max(simcc_y, axis=-1)[0]
    conf = (x_conf + y_conf) / 2.0
    mx = x_norm * 288.0
    my = y_norm * 384.0
    x = mx / 288.0 * IMG_W
    y = (my - pad_top) / 288.0 * IMG_W
    indexes = enumerate(BODY_NAMES) if keypoints is None else keypoints.items()
    return {name: (float(x[i]), float(y[i]), float(conf[i])) for i, name in indexes if i < len(x)}


def point_segment(p, a, b):
    ax, ay = a
    bx, by = b
    px, py = p
    abx, aby = bx - ax, by - ay
    denom = abx * abx + aby * aby
    if denom == 0:
        return float(np.hypot(px - ax, py - ay)), 0.0
    t = ((px - ax) * abx + (py - ay) * aby) / denom
    t = max(0.0, min(1.0, t))
    cx, cy = ax + t * abx, ay + t * aby
    return float(np.hypot(px - cx, py - cy)), float(t)


def polyline_segments(joints):
    segs = []
    cum = 0.0
    for i in range(len(joints) - 1):
        a = joints[i]
        b = joints[i + 1]
        L = float(np.hypot(b[0] - a[0], b[1] - a[1]))
        segs.append((a, b, cum, L))
        cum += L
    return segs, cum


def extend_for_hand(joints):
    s, e, w = joints
    d = np.array(w) - np.array(e)
    n = np.linalg.norm(d)
    if n < 1e-6:
        return joints + [w]
    tip = tuple((np.array(w) + d / n * (0.8 * n)).tolist())
    return joints + [tip]


def build_arm_parts(joints, overlap_px, shoulder_ratio=0.25, elbow_band_ratio=0.15):
    """Arm ranges along the shoulder->elbow->wrist->tip polyline.

    Shoulder region = top `shoulder_ratio` of the shoulder->elbow segment.
    The elbow is a band centred on the elbow landmark (half-width
    `elbow_band_ratio * shoulder->elbow distance`), NOT a single cut point.
    All boundaries overlap by overlap_px (adjustable constants).
    """
    segs, total = polyline_segments(joints)
    cum = [0.0]
    for (_a, _b, _start, L) in segs:
        cum.append(cum[-1] + L)
    o = overlap_px / 2.0
    shoulder_cut = max(0.0, min(shoulder_ratio * cum[1], cum[1]))
    half = elbow_band_ratio * cum[1]
    elbow_lo = max(0.0, cum[1] - half)
    elbow_hi = min(cum[2], cum[1] + half)
    return [
        ("Shoulder", 0.0, shoulder_cut + o),
        ("UpperArm", shoulder_cut - o, elbow_lo + o),
        ("Elbow", elbow_lo - o, elbow_hi + o),
        ("Forearm", elbow_hi - o, cum[2] + o),
        ("Hand", cum[2] - o, cum[-1]),
    ]


def build_leg_parts(joints, overlap_px, knee_band_ratio=0.10):
    """Leg ranges along the hip->knee->ankle polyline.

    The knee is NOT a single cut point: it is a band centred on the knee
    landmark, bounded `knee_band_ratio * hip->ankle` above and below the knee
    (adjustable constant). Boundaries overlap by overlap_px.
    """
    segs, total = polyline_segments(joints)
    cum = [0.0]
    for (_a, _b, _start, L) in segs:
        cum.append(cum[-1] + L)
    o = overlap_px / 2.0
    half = knee_band_ratio * cum[-1]
    knee_lo = max(0.0, cum[1] - half)
    knee_hi = min(cum[-1], cum[1] + half)
    return [
        ("Thigh", 0.0, knee_lo + o),
        ("Knee", knee_lo - o, knee_hi + o),
        ("LowerLeg", knee_hi - o, cum[-1]),
    ]


# ---- connected-component arm assignment (A0) ----

def extract_components(alpha, min_pixels):
    num, labels, stats, centroids = cv2.connectedComponentsWithStats(alpha, connectivity=8)
    comps = []
    for i in range(1, num):
        area = int(stats[i, cv2.CC_STAT_AREA])
        if area < min_pixels:
            continue
        mask = (labels == i)
        ys, xs = np.where(mask)
        comps.append({
            "label": int(i),
            "area": area,
            "bbox": (int(stats[i, cv2.CC_STAT_LEFT]), int(stats[i, cv2.CC_STAT_TOP]),
                     int(stats[i, cv2.CC_STAT_WIDTH]), int(stats[i, cv2.CC_STAT_HEIGHT])),
            "centroid": (float(centroids[i][0]), float(centroids[i][1])),
            "ys": ys.tolist(),
            "xs": xs.tolist(),
        })
    return comps


def polyline_min_dist(px, py, segs):
    best = 1e18
    for (a, b, _sa, _L) in segs:
        d, _t = point_segment((px, py), a, b)
        if d < best:
            best = d
    return best


def component_score(comp, segs, tip, sample):
    xs = comp["xs"][::sample]
    ys = comp["ys"][::sample]
    if not xs:
        return 1e18
    dists = sorted(polyline_min_dist(x, y, segs) for x, y in zip(xs, ys))
    n = len(dists)
    p10 = dists[max(0, n // 10 - 1)]
    median = dists[n // 2]
    cx, cy = comp["centroid"]
    d_c = polyline_min_dist(cx, cy, segs)
    tip_d = min(float(np.hypot(x - tip[0], y - tip[1])) for x, y in zip(xs, ys))
    return 0.30 * median + 0.25 * p10 + 0.20 * d_c + 0.25 * tip_d


def assign_component(comp, segsL, segsR, tipL, tipR, max_skel_dist, ambig_ratio, sample):
    sL = component_score(comp, segsL, tipL, sample)
    sR = component_score(comp, segsR, tipR, sample)
    s_best = min(sL, sR)
    if s_best > max_skel_dist:
        return None, sL, sR
    if abs(sL - sR) <= ambig_ratio * max(s_best, 1.0):
        return None, sL, sR
    return ("L" if sL < sR else "R"), sL, sR


def split_component_by_arm(comp, joints, ranges, layer_rgba, canvases, suffix):
    segs, _total = polyline_segments(joints)
    for (xi, yi) in zip(comp["xs"], comp["ys"]):
        px, py = float(xi), float(yi)
        best_d = 1e18
        best_arc = 0.0
        for (a, b, sa, L) in segs:
            d, t = point_segment((px, py), a, b)
            if d < best_d:
                best_d = d
                best_arc = sa + t * L
        rgba = tuple(int(v) for v in layer_rgba[yi, xi])
        for (pname, lo, hi) in ranges:
            if lo <= best_arc <= hi:
                canvases[pname + "_" + suffix][yi, xi] = rgba


def classify_to_canvases(layer, poly_infos):
    """Legacy pixel-to-nearest-polyline split (used for legs)."""
    arr = np.asarray(layer.convert("RGBA"))
    alpha = arr[:, :, 3]
    ys, xs = np.where(alpha > 0)
    seg_list = [polyline_segments(pi["joints"])[0] for pi in poly_infos]
    canvases = {}
    for pi in poly_infos:
        for (pname, _lo, _hi) in pi["ranges"]:
            key = pname + "_" + pi["suffix"]
            canvases[key] = np.zeros((IMG_W, IMG_W, 4), dtype=np.uint8)
    for xi, yi in zip(xs.tolist(), ys.tolist()):
        px, py = float(xi), float(yi)
        best_d = 1e18
        best_arc = 0.0
        best_idx = -1
        for pi_idx, pi in enumerate(poly_infos):
            segs = seg_list[pi_idx]
            d = 1e18
            arc = 0.0
            for (a, b, sa, L) in segs:
                dd, t = point_segment((px, py), a, b)
                if dd < d:
                    d = dd
                    arc = sa + t * L
            if best_d is None or d < best_d:
                best_d = d
                best_arc = arc
                best_idx = pi_idx
        pi = poly_infos[best_idx]
        rgba = tuple(arr[yi, xi].tolist())
        for (pname, lo, hi) in pi["ranges"]:
            if lo <= best_arc <= hi:
                canvases[pname + "_" + pi["suffix"]][yi, xi] = rgba
    return canvases


def split_footwear(footwear, kps, overlap_px):
    arr = np.asarray(footwear.convert("RGBA"))
    alpha = arr[:, :, 3]
    split_x = (kps["l_ankle"][0] + kps["r_ankle"][0]) / 2.0
    o = overlap_px / 2.0
    canvases = {
        "Foot_L": np.zeros((IMG_W, IMG_W, 4), dtype=np.uint8),
        "Foot_R": np.zeros((IMG_W, IMG_W, 4), dtype=np.uint8),
    }
    ys, xs = np.where(alpha > 0)
    for xi, yi in zip(xs.tolist(), ys.tolist()):
        rgba = tuple(arr[yi, xi].tolist())
        if xi <= split_x + o:
            canvases["Foot_L"][yi, xi] = rgba
        if xi >= split_x - o:
            canvases["Foot_R"][yi, xi] = rgba
    return canvases, split_x


# image-side -> character-side naming (front-facing: mirror)
SIDE_MIRROR = {"L": "R", "R": "L"}
# Character-side parent chain for future Rig Assistant use (PSD stays flat).
PART_PARENT = {
    "Shoulder": None,
    "UpperArm": "Shoulder",
    "Elbow": "UpperArm",
    "Forearm": "Elbow",
    "Hand": "Forearm",
    "Thigh": None,
    "Knee": "Thigh",
    "LowerLeg": "Knee",
    "Foot": "LowerLeg",
}


def layer_pixels(img):
    return int((np.asarray(img.convert("RGBA"))[:, :, 3] > 0).sum())


def main():
    ap = argparse.ArgumentParser(description="Pose-based limb candidate generation")
    ap.add_argument("--job-id", help="job id under .still2rig-psd/jobs (uses processed/layers)")
    ap.add_argument("--layers-dir", help="direct path to a processed/layers dir")
    ap.add_argument("--out-root", help="output root (default <job>/processed/pose)")
    ap.add_argument("--model", default=os.path.join(PROJECT_ROOT, ".still2rig-psd", "models", "dw-ll_ucoco_384.onnx"))
    ap.add_argument("--overlap-px", type=float, default=40.0)
    ap.add_argument("--shoulder-ratio", type=float, default=0.25,
                    help="Shoulder region = top fraction of the shoulder->elbow segment (adjustable)")
    ap.add_argument("--elbow-band-ratio", type=float, default=0.15,
                    help="elbow band half-width = fraction of shoulder->elbow distance, band centred on the elbow (adjustable)")
    ap.add_argument("--knee-band-ratio", type=float, default=0.10,
                    help="knee band half-width = fraction of hip->ankle distance, band centred on the knee (adjustable)")
    ap.add_argument("--conf-threshold", type=float, default=0.5,
                    help="below this, affected candidates are marked low-confidence")
    ap.add_argument("--max-skel-dist", type=float, default=200.0,
                    help="component too far from any arm skeleton -> ambiguous")
    ap.add_argument("--ambig-ratio", type=float, default=0.30,
                    help="|scoreL-scoreR| <= ratio*min -> ambiguous")
    ap.add_argument("--min-component-pixels", type=int, default=30)
    ap.add_argument("--joints-file", default=None,
                    help="optional JSON (same joints shape as pose-landmarks.json: "
                         "{ joints: { name: {x, y} } }) overriding detected joint "
                         "positions with hand-edited coordinates. Edited joints are "
                         "treated as manually confirmed (confidence=1.0) so the region "
                         "low-confidence gate does not reject them.")
    args = ap.parse_args()

    if args.layers_dir:
        layers_dir = os.path.abspath(args.layers_dir)
        job_id = None
    elif args.job_id:
        job_id = args.job_id
        layers_dir = os.path.join(PROJECT_ROOT, ".still2rig-psd", "jobs", job_id, "processed", "layers")
    else:
        raise SystemExit("specify --job-id or --layers-dir")
    if not os.path.isdir(layers_dir):
        raise SystemExit(f"layers dir not found: {layers_dir}")

    if args.out_root:
        out_root = os.path.abspath(args.out_root)
    elif job_id:
        out_root = os.path.join(PROJECT_ROOT, ".still2rig-psd", "jobs", job_id, "processed", "pose")
    else:
        out_root = os.path.abspath(os.path.join(layers_dir, "..", "pose"))
    cand_dir = os.path.join(out_root, "candidates")
    os.makedirs(cand_dir, exist_ok=True)

    bgr = cv2.imread(os.path.join(layers_dir, "src_img.png"))
    if bgr is None:
        raise SystemExit(f"cannot read src_img.png in {layers_dir}")
    model_path = os.path.abspath(args.model)
    if not os.path.exists(model_path):
        raise SystemExit(f"model not found: {model_path}")
    session = ort.InferenceSession(model_path, providers=["CPUExecutionProvider"])
    kps = detect_joints(bgr, session)
    if args.joints_file:
        # 手動編集（joint-edits.json）を検出結果へ上書きマージする。
        # 編集した関節は「人が確認して直した位置」なので confidence=1.0 とし、
        # region の low-confidence 判定（全関節の最小値）に引きずられないようにする。
        if not os.path.exists(args.joints_file):
            raise SystemExit(f"joints file not found: {args.joints_file}")
        with open(args.joints_file, encoding="utf-8") as f:
            edits = json.load(f).get("joints", {})
        for name, val in edits.items():
            if name not in kps:
                raise SystemExit(f"unknown joint name in joints file: {name}")
            kps[name] = (float(val["x"]), float(val["y"]), 1.0)

    joints = ["l_shoulder", "r_shoulder", "l_elbow", "r_elbow", "l_wrist", "r_wrist",
              "l_hip", "r_hip", "l_knee", "r_knee", "l_ankle", "r_ankle"]
    arm_joint_names = ["r_shoulder", "r_elbow", "r_wrist", "l_shoulder", "l_elbow", "l_wrist"]
    leg_joint_names = ["r_hip", "r_knee", "r_ankle", "l_hip", "l_knee", "l_ankle"]
    # low-confidence is decided per body region (the joints that region uses).
    low_arm = min(kps[n][2] for n in arm_joint_names) < args.conf_threshold
    low_leg = min(kps[n][2] for n in leg_joint_names) < args.conf_threshold
    low_foot = min(kps["r_ankle"][2], kps["l_ankle"][2]) < args.conf_threshold
    landmarks = {
        "schemaVersion": 1,
        "model": os.path.basename(model_path),
        "imageWidth": IMG_W,
        "note": "COCO keypoints are CHARACTER-side (person view). For a front-facing "
                "character, image-left limbs use COCO r_* joints.",
        "joints": {n: {"x": round(kps[n][0], 1), "y": round(kps[n][1], 1),
                       "confidence": round(kps[n][2], 4)} for n in BODY_NAMES},
    }
    with open(os.path.join(out_root, "pose-landmarks.json"), "w", encoding="utf-8") as f:
        json.dump(landmarks, f, ensure_ascii=False, indent=2)

    rep = {
        "schemaVersion": 1,
        "jobId": job_id,
        "poseModel": os.path.basename(model_path),
        "conf_threshold": args.conf_threshold,
        "overlap_px": args.overlap_px,
        "characterFacing": "front",
        "leftAsCharacterLeft": True,
        "candidates": [],
    }
    manifest = rep["candidates"]

    def add_candidate(part, image_side, quality, pixels, source_layer):
        char_side = SIDE_MIRROR[image_side]
        parent_part = PART_PARENT.get(part)
        parent = f"{parent_part}_{char_side}" if parent_part else None
        manifest.append({
            "target": f"{part}_{char_side}",
            "part": part,
            "parent": parent,
            "sourceLayer": source_layer,
            "imageSide": image_side,
            "characterSide": char_side,
            "quality": quality,
            "pixels": pixels,
        })

    def save_candidate(part, image_side, canvas):
        char_side = SIDE_MIRROR[image_side]
        path = os.path.join(cand_dir, f"{part}_{char_side}.png")
        Image.fromarray(canvas).save(path)
        return path

    # ---- arms: connected-component assignment ----
    hand_path = os.path.join(layers_dir, "handwear.png")
    hand_pixels = layer_pixels(Image.open(hand_path)) if os.path.exists(hand_path) else 0
    armL_joints = extend_for_hand([tuple(kps[n][:2]) for n in
                                   ["r_shoulder", "r_elbow", "r_wrist"]])
    armR_joints = extend_for_hand([tuple(kps[n][:2]) for n in
                                   ["l_shoulder", "l_elbow", "l_wrist"]])
    arm_ranges = build_arm_parts(armL_joints, args.overlap_px, args.shoulder_ratio, args.elbow_band_ratio)
    arm_canvases = {}
    for suffix in ("L", "R"):
        for (pname, _lo, _hi) in arm_ranges:
            arm_canvases[pname + "_" + suffix] = np.zeros((IMG_W, IMG_W, 4), dtype=np.uint8)

    if hand_pixels > 0:
        hand_arr = np.asarray(Image.open(hand_path).convert("RGBA"))
        comps = extract_components(hand_arr[:, :, 3], args.min_component_pixels)
        segsL, _ = polyline_segments(armL_joints)
        segsR, _ = polyline_segments(armR_joints)
        by_side = {"L": [], "R": []}
        for comp in comps:
            side, _sL, _sR = assign_component(comp, segsL, segsR,
                                              armL_joints[-1], armR_joints[-1],
                                              args.max_skel_dist, args.ambig_ratio,
                                              PIXEL_SAMPLE)
            if side in by_side:
                by_side[side].append(comp)
        for suffix, joints in (("L", armL_joints), ("R", armR_joints)):
            for comp in by_side[suffix]:
                split_component_by_arm(comp, joints, arm_ranges, hand_arr,
                                       arm_canvases, suffix)

    for suffix in ("L", "R"):
        # Distribution check: if the handwear of one arm concentrates in <=1
        # part (e.g. everything lands in UpperArm), the DWPose arm direction
        # is likely wrong -> mark the whole side ambiguous, keep original.
        part_px = {}
        for (pname, _lo, _hi) in arm_ranges:
            canvas = arm_canvases[pname + "_" + suffix]
            part_px[pname] = int((canvas[:, :, 3] > 0).sum())
        arm_ok = sum(1 for p in part_px.values() if p > 0) >= 2
        for (pname, _lo, _hi) in arm_ranges:
            px = part_px[pname]
            if px > 0 and arm_ok:
                q = "low-confidence" if low_arm else "accepted"
                save_candidate(pname, suffix, arm_canvases[pname + "_" + suffix])
                add_candidate(pname, suffix, q, px, "handwear.png")
            else:
                add_candidate(pname, suffix, "ambiguous", 0, "handwear.png")

    # ---- legs: existing polyline logic + knee band ----
    leg_path = os.path.join(layers_dir, "legwear.png")
    leg_pixels = layer_pixels(Image.open(leg_path)) if os.path.exists(leg_path) else 0
    legL_joints = [tuple(kps[n][:2]) for n in ["r_hip", "r_knee", "r_ankle"]]
    legR_joints = [tuple(kps[n][:2]) for n in ["l_hip", "l_knee", "l_ankle"]]
    leg_ranges_by_side = {
        "L": build_leg_parts(legL_joints, args.overlap_px, args.knee_band_ratio),
        "R": build_leg_parts(legR_joints, args.overlap_px, args.knee_band_ratio),
    }
    leg_canvases = {}
    for suffix, joints in (("L", legL_joints), ("R", legR_joints)):
        for (pname, _lo, _hi) in leg_ranges_by_side[suffix]:
            leg_canvases[pname + "_" + suffix] = np.zeros((IMG_W, IMG_W, 4), dtype=np.uint8)
    if leg_pixels > 0:
        leg_img = Image.open(leg_path).convert("RGBA")
        leg_polys = [
            {"suffix": "L", "joints": legL_joints, "ranges": leg_ranges_by_side["L"]},
            {"suffix": "R", "joints": legR_joints, "ranges": leg_ranges_by_side["R"]},
        ]
        leg_canvases.update(classify_to_canvases(leg_img, leg_polys))
    for suffix in ("L", "R"):
        part_names = [pname for (pname, _lo, _hi) in leg_ranges_by_side[suffix]]
        part_px = {}
        for pname in part_names:
            key = f"{pname}_{suffix}"
            canvas = leg_canvases[key]
            part_px[pname] = int((canvas[:, :, 3] > 0).sum())
        leg_ok = sum(1 for p in part_px.values() if p > 0) >= 2
        for pname in part_names:
            key = f"{pname}_{suffix}"
            canvas = leg_canvases[key]
            px = part_px[pname]
            if px > 0 and leg_ok:
                q = "low-confidence" if low_leg else "accepted"
                save_candidate(pname, suffix, canvas)
                add_candidate(pname, suffix, q, px, "legwear.png")
            else:
                add_candidate(pname, suffix,
                              "unavailable" if leg_pixels == 0 else "ambiguous",
                              0, "legwear.png")

    # ---- feet: only if footwear has visible pixels ----
    foot_path = os.path.join(layers_dir, "footwear.png")
    foot_pixels = layer_pixels(Image.open(foot_path)) if os.path.exists(foot_path) else 0
    if foot_pixels > 0:
        foot_img = Image.open(foot_path).convert("RGBA")
        foot_cands, _split_x = split_footwear(foot_img, kps, args.overlap_px)
        for suffix in ("L", "R"):
            canvas = foot_cands[f"Foot_{suffix}"]
            px = int((canvas[:, :, 3] > 0).sum())
            if px > 0:
                q = "low-confidence" if low_foot else "accepted"
                save_candidate("Foot", suffix, canvas)
                add_candidate("Foot", suffix, q, px, "footwear.png")
            else:
                add_candidate("Foot", suffix, "ambiguous", 0, "footwear.png")
    else:
        for suffix in ("L", "R"):
            add_candidate("Foot", suffix, "unavailable", 0, "footwear.png")

    # ---- write rig-manifest.json ----
    with open(os.path.join(out_root, "rig-manifest.json"), "w", encoding="utf-8") as f:
        json.dump(rep, f, ensure_ascii=False, indent=2)
    print(json.dumps(rep, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()


