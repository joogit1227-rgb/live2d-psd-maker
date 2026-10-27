#!/usr/bin/env python3
"""Non-destructive arm seam completion and rigid-rotation evaluation.

Only this explicit command writes arm-overlap/<unique-run>/; the existing pose,
PSD assembly, adoption state and source PNGs are never modified.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import shutil
import uuid

import cv2
import numpy as np
from PIL import Image, ImageDraw

PROJECT_ROOT = Path(__file__).resolve().parents[1]
CORE = ("UpperArm", "Forearm", "Hand")
CHAIN = ("Shoulder", "UpperArm", "Elbow", "Forearm", "Hand")
ANGLES = (0, 15, 30, 45, -15, -30, -45)
ALPHA_THRESHOLD = 16  # geometry/preview only; pixel protection ALWAYS uses > 0


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def read_rgba(path):
    with Image.open(path) as image:
        if image.mode != "RGBA":
            raise ValueError(f"RGBA PNG required: {Path(path).name}")
        return np.array(image)


def unit(vector):
    vector = np.asarray(vector, dtype=np.float64)
    length = np.linalg.norm(vector)
    if not np.isfinite(length) or length < 1e-6:
        raise ValueError("degenerate arm direction")
    return vector / length


def distance_from_original(original):
    # Exact pixel-centre Euclidean distances, not the approximate 3x3 transform.
    return cv2.distanceTransform((original[:, :, 3] == 0).astype(np.uint8),
                                 cv2.DIST_L2, cv2.DIST_MASK_PRECISE)


def extend_end(original, pivot, outward, completion_px, distances=None):
    """Extend one cut with a rounded cap; return only newly generated pixels.

    The cut is fitted from the terminal 8px band in limb coordinates. Its RGB
    cross-section and bounded interior colour gradient are continued into the
    cap. No resampling/cleaning touches any original RGBA pixel.
    """
    delta = np.zeros_like(original)
    if completion_px == 0:
        return delta, {"status": "disabled", "addedPixels": 0}
    axis = unit(outward)
    normal = np.array([-axis[1], axis[0]])
    pivot = np.asarray(pivot, dtype=np.float64)
    ys, xs = np.where(original[:, :, 3] > ALPHA_THRESHOLD)
    if len(xs) < 8:
        raise ValueError("not enough visible pixels to estimate a cut")
    points = np.column_stack((xs, ys)) - pivot
    s, t = points @ axis, points @ normal
    terminal = float(np.percentile(s, 99.5))
    band = s >= terminal - 8
    lo, hi = np.percentile(t[band], [1, 99])
    radius = float((hi - lo) / 2)
    center = float((hi + lo) / 2)
    if radius < 2:
        raise ValueError("cut is too narrow")
    # Wrong landmarks must not extend an unrelated extremity of the drawing.
    if np.hypot(terminal, center) > max(32, 2 * radius + completion_px):
        raise ValueError("cut is too far from the expected joint")
    bins = np.rint(t[band]).astype(int)
    edge_t, edge_s = [], []
    for value in np.unique(bins):
        edge_t.append(value)
        edge_s.append(float(s[band][bins == value].max()))
    slope, intercept = np.polyfit(edge_t, edge_s, 1)
    if abs(slope) > 1:
        raise ValueError("cut angle is ambiguous")
    # Pixel centres lie half a pixel inside the physical cut edge. Without
    # this offset a 1px cap would have zero coverage at the next pixel centre.
    intercept += 0.5

    height, width = original.shape[:2]
    # Work only near the terminal face; never dilate the whole arm silhouette.
    cut_center = pivot + axis * (slope * center + intercept) + normal * center
    reach = int(np.ceil(radius * 2 + completion_px + 12))
    x0, y0 = np.maximum(0, np.floor(cut_center - reach)).astype(int)
    x1, y1 = np.minimum([width, height], np.ceil(cut_center + reach + 1)).astype(int)
    yy, xx = np.mgrid[y0:y1, x0:x1]
    positions = np.stack((xx, yy), axis=-1) - pivot
    ss, tt = positions @ axis, positions @ normal
    extension = ss - (slope * tt + intercept)
    ellipse = (extension / completion_px) ** 2 + ((tt - center) / radius) ** 2
    distances = distance_from_original(original) if distances is None else distances
    allowed = ((original[y0:y1, x0:x1, 3] == 0) & (extension > 0)
               & (extension <= completion_px) & (ellipse < 1)
               & (distances[y0:y1, x0:x1] <= completion_px))

    # Map the rounded cap back to the full cut profile, retaining side outlines.
    scale = np.sqrt(np.maximum(1e-4, 1 - (extension / completion_px) ** 2))
    sample_t = center + (tt - center) / scale
    sample_s = slope * sample_t + intercept

    def sample(depth):
        locations = (pivot + (sample_s - depth)[..., None] * axis
                     + sample_t[..., None] * normal)
        return cv2.remap(original, locations[:, :, 0].astype(np.float32),
                         locations[:, :, 1].astype(np.float32), cv2.INTER_NEAREST,
                         borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0, 0))

    near, far = sample(2), sample(8)
    allowed &= near[:, :, 3] > ALPHA_THRESHOLD
    gradient = (near[:, :, :3].astype(float) - far[:, :, :3]) / 6
    gradient[far[:, :, 3] <= ALPHA_THRESHOLD] = 0
    shift = np.clip(gradient * extension[:, :, None], -12, 12)
    rgb = np.clip(np.rint(near[:, :, :3].astype(float) + shift), 0, 255).astype(np.uint8)
    feather = np.clip((1 - np.sqrt(ellipse)) * min(radius, completion_px), 0, 1)
    alpha = np.rint(feather * near[:, :, 3]).astype(np.uint8)
    allowed &= alpha > 0
    tile = delta[y0:y1, x0:x1]
    tile[allowed, :3] = rgb[allowed]
    tile[allowed, 3] = alpha[allowed]
    return delta, {
        "status": "completed" if allowed.any() else "no-addition",
        "addedPixels": int(allowed.sum()),
        "cutCenter": cut_center.tolist(), "cutWidthPx": 2 * radius,
        "outward": axis.tolist(),
        "maxExtensionPx": float(extension[allowed].max()) if allowed.any() else 0,
    }


def check_pixels(before, after, delta, completion_px):
    protected = before[:, :, 3] > 0
    added = delta[:, :, 3] > 0
    reconstructed = before.copy()
    reconstructed[added] = delta[added]
    distance = distance_from_original(before)
    maximum = float(distance[added].max()) if added.any() else 0
    checks = {
        "visibleRgbaUnchanged": bool(np.array_equal(before[protected], after[protected])),
        "onlyOriginallyTransparent": bool(not (added & protected).any()),
        "deltaReconstructsAfter": bool(np.array_equal(reconstructed, after)),
        "outsideDeltaUnchanged": bool(np.array_equal(before[~added], after[~added])),
        "withinCompletionPx": maximum <= completion_px,
        "canvasUnchanged": before.shape == after.shape == delta.shape,
    }
    return {"checks": checks, "pass": all(checks.values()),
            "addedPixels": int(added.sum()), "maxAddedDistancePx": maximum}


def bbox_of(arrays):
    mask = np.logical_or.reduce([a[:, :, 3] > 0 for a in arrays])
    ys, xs = np.where(mask)
    if not len(xs):
        return (0, 0, arrays[0].shape[1], arrays[0].shape[0])
    return (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)


def checker(size):
    yy, xx = np.indices((size[1], size[0]))
    rgb = np.where(((xx // 12 + yy // 12) % 2)[..., None], 208, 244)
    return Image.fromarray(np.repeat(rgb.astype(np.uint8), 3, axis=2)).convert("RGBA")


def comparison_sheet(rows, destination, tile_size=240):
    sheet = Image.new("RGB", (tile_size * 3, (tile_size + 30) * len(rows)), "white")
    draw = ImageDraw.Draw(sheet)
    for row, (name, arrays) in enumerate(rows):
        box = bbox_of(arrays)
        for column, (label, array) in enumerate(zip(("Before", "After", "Added only"), arrays)):
            image = Image.fromarray(array).crop(box)
            image.thumbnail((tile_size - 12, tile_size - 12), Image.Resampling.NEAREST)
            tile = checker((tile_size, tile_size))
            tile.alpha_composite(image, ((tile_size - image.width) // 2, (tile_size - image.height) // 2))
            x, y = column * tile_size, row * (tile_size + 30)
            sheet.paste(tile.convert("RGB"), (x, y))
            draw.text((x + 5, y + tile_size + 6), f"{name} / {label}", fill="black")
    sheet.save(destination, quality=94)


def warp_rgba(array, matrix, size):
    # Interpolate premultiplied RGB only in disposable previews, avoiding dark
    # fringes from transparent RGB. Original before/after images stay exact.
    data = array.astype(np.float32) / 255
    data[:, :, :3] *= data[:, :, 3:4]
    warped = cv2.warpAffine(data, matrix, size, flags=cv2.INTER_LINEAR)
    alpha = warped[:, :, 3:4]
    np.divide(warped[:, :, :3], alpha, out=warped[:, :, :3], where=alpha > 0)
    return np.clip(np.rint(warped * 255), 0, 255).astype(np.uint8)


def composite(arrays):
    result = Image.new("RGBA", (arrays[0].shape[1], arrays[0].shape[0]))
    for array in arrays:
        result.alpha_composite(Image.fromarray(array))
    return np.array(result)


def join_metrics(fixed, moving, center, radius):
    yy, xx = np.indices(fixed.shape[:2])
    region = (xx - center[0]) ** 2 + (yy - center[1]) ** 2 <= radius ** 2
    a = ((fixed[:, :, 3] > ALPHA_THRESHOLD) & region).astype(np.uint8)
    b = ((moving[:, :, 3] > ALPHA_THRESHOLD) & region).astype(np.uint8)
    overlap = int((a & b).sum())
    return {"overlapPixels": overlap,
            "connected": bool((cv2.dilate(a, np.ones((3, 3), np.uint8)) & b).any()),
            "roiRadiusPx": radius, "alphaThreshold": ALPHA_THRESHOLD}


def joint_preview_geometry(before, joints, side, joint_name):
    """Estimate joint width and skin from source limb cross-sections."""
    if joint_name == "elbow":
        fixed_part, moving_part = "UpperArm", "Forearm"
        fixed_axis = unit(joints["elbow"] - joints["shoulder"])
        moving_axis = unit(joints["wrist"] - joints["elbow"])
    else:
        fixed_part, moving_part = "Forearm", "Hand"
        fixed_axis = moving_axis = unit(joints["wrist"] - joints["elbow"])
    pivot = joints[joint_name]
    widths, colours = [], []
    for part, axis, direction in ((fixed_part, fixed_axis, -1), (moving_part, moving_axis, 1)):
        original = before[f"{part}_{side}"]
        yy, xx = np.indices(original.shape[:2])
        position = np.stack((xx, yy), axis=-1) - pivot
        along = position @ axis
        across = position @ np.array([-axis[1], axis[0]])
        visible = original[:, :, 3] > ALPHA_THRESHOLD
        band = visible & (abs(along) <= 16)
        if band.sum() < 8:
            raise ValueError(f"joint cross-section unavailable: {part}_{side}")
        widths.append(float(np.percentile(abs(across[band]), 98)))
        interior = cv2.erode(visible.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool)
        samples = interior & (along * direction >= 8) & (along * direction <= 36)
        if samples.sum() < 8:
            raise ValueError(f"interior skin sample unavailable: {part}_{side}")
        # Median along the bone avoids extending the elbow crease or side ink.
        colours.append(np.rint(np.median(original[samples, :3], axis=0)).astype(np.uint8))
    return {"radius": max(2, max(widths)), "fixedAxis": fixed_axis,
            "movingAxis": moving_axis, "colours": colours}


def controlled_joint_frame(before, after, pivot, geometry, moving_parts, angle, size, center,
                           enabled=True):
    """Disposable view masks; never alter a source or completed part texture.

    Partition dangling source ends at the bend bisector. Render generated
    skin below ALL original art, so cap outlines cannot cross the original skin.
    These masks are a rigid-preview experiment, not a baked PSD correction.
    """
    original_snapshot = {name: array.copy() for name, array in before.items()}
    height, width = next(iter(before.values())).shape[:2]
    yy, xx = np.indices((height, width))
    positions = np.stack((xx, yy), axis=-1) - pivot
    radial_distance = np.linalg.norm(positions, axis=2)
    rotation = cv2.getRotationMatrix2D((0.0, 0.0), angle, 1)[:, :2]
    seam_normal = unit(geometry["fixedAxis"] + rotation @ geometry["movingAxis"])
    patch_radius = geometry["radius"] / max(0.5, np.cos(np.radians(angle / 2))) + 1
    masks, underlays, statistics = {}, {}, []
    warped_originals, warped_underlays = [], []
    group_originals, group_underlays = [[], []], [[], []]
    unmasked_groups = [[], []]
    active = enabled and angle != 0
    for name, original in before.items():
        moving = name.split("_")[0] in moving_parts
        group = int(moving)
        normal = rotation.T @ seam_normal if moving else seam_normal
        along = positions @ normal
        plane = along if moving else -along
        coverage = np.clip(plane + 0.5, 0, 1) if active else np.ones((height, width))
        mask = np.rint(coverage * 255).astype(np.uint8)
        masked = original.copy()
        masked[:, :, 3] = np.rint(original[:, :, 3] * (mask.astype(float) / 255)).astype(np.uint8)
        addition = (original[:, :, 3] == 0) & (after[name][:, :, 3] > 0)
        underlay = np.zeros_like(original)
        if active:
            allowed = addition & (radial_distance <= patch_radius)
            underlay[allowed, :3] = geometry["colours"][group]
            underlay[allowed, 3] = np.rint(after[name][allowed, 3] * coverage[allowed]).astype(np.uint8)
        matrix = cv2.getRotationMatrix2D(tuple(pivot), angle if moving else 0, 1)
        matrix[:, 2] += center - pivot
        warped = warp_rgba(masked, matrix, size)
        if active:
            # Include the saved bounded cap in silhouette support. Otherwise a
            # slanted source cut is mistaken for the outer edge of the limb.
            unmasked_groups[group].append(warp_rgba(after[name], matrix, size))
        patch = warp_rgba(underlay, matrix, size)
        warped_originals.append(warped)
        warped_underlays.append(patch)
        group_originals[group].append(warped)
        group_underlays[group].append(patch)
        masks[name], underlays[name] = mask, underlay
        statistics.append({"target": name,
                           "maskedOriginalPixels": int(((original[:, :, 3] > 0) & (mask < 255)).sum()),
                           "rawAddedPixels": int(addition.sum()),
                           "displayedUnderlayPixels": int((underlay[:, :, 3] > 0).sum())})
    groups = [composite(group_underlays[i] + group_originals[i]) for i in range(2)]
    seam_underlay = np.zeros((size[1], size[0], 4), dtype=np.uint8)
    if active:
        # Original pose cuts can contain long alpha fades. Masking the other
        # part exposes those fades, even several pixels away from the seam.
        # Fill only the INTERIOR of the owner's silhouette, never the dangling
        # fixed end beyond the moving limb. This is a separate preview layer.
        fy, fx = np.indices((size[1], size[0]))
        local = np.stack((fx, fy), axis=-1) - center
        seam_distance = local @ seam_normal
        support = [np.maximum.reduce([array[:, :, 3] for array in group]) for group in unmasked_groups]
        owned = np.where(seam_distance <= 0, support[0], support[1]) > ALPHA_THRESHOLD
        near_seam = abs(seam_distance) <= 2
        owned[near_seam] = np.maximum(support[0], support[1])[near_seam] > ALPHA_THRESHOLD
        interior = cv2.erode(owned.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
        interior &= np.linalg.norm(local, axis=2) <= patch_radius
        seam_underlay[interior, :3] = np.rint(np.mean(geometry["colours"], axis=0)).astype(np.uint8)
        seam_underlay[interior, 3] = 255
        frame = composite([seam_underlay] + warped_underlays + warped_originals)
        groups[0] = composite([seam_underlay, groups[0]])
    else:
        frame = composite(groups)
    if not all(np.array_equal(original_snapshot[name], array) for name, array in before.items()):
        raise ValueError("preview modified an original texture")
    return frame, groups, masks, underlays, statistics, seam_underlay


def rotation_previews(before, after, joints, side, out_root, completion_px, joint_preview="raw"):
    names = list(before)
    rows, reports = [], []
    for joint_name, moving_parts in (("elbow", ("Forearm", "Hand")), ("wrist", ("Hand",))):
        joint_rows = []
        controlled_rows, controlled_reports = [], []
        pivot = joints[joint_name]
        box = bbox_of(list(before.values()) + list(after.values()))
        corners = np.array([[box[0], box[1]], [box[0], box[3]],
                            [box[2], box[1]], [box[2], box[3]]])
        half = int(np.ceil(np.linalg.norm(corners - pivot, axis=1).max())) + 8
        size = (half * 2 + 1, half * 2 + 1)
        center = np.array([half, half])
        bone_length = np.linalg.norm(joints["wrist"] - joints["elbow"])
        radius = max(24, int(bone_length * 0.25) + completion_px)
        joint_dir = out_root / "rotation" / f"{joint_name}_{side}"
        joint_dir.mkdir(parents=True)
        control_dir = out_root / "rotation-controlled" / f"{joint_name}_{side}"
        geometry = None
        geometry_error = None
        if joint_preview == "controlled":
            control_dir.mkdir(parents=True)
            try:
                geometry = joint_preview_geometry(before, joints, side, joint_name)
            except ValueError as error:
                geometry_error = str(error)
        for angle in ANGLES:
            frames, measurements, saved_frames = [], {}, {}
            for state, layers in (("before", before), ("after", after)):
                fixed, moving = [], []
                for name in names:
                    rotates = name.split("_")[0] in moving_parts
                    matrix = cv2.getRotationMatrix2D(tuple(pivot), angle if rotates else 0, 1)
                    matrix[:, 2] += center - pivot
                    (moving if rotates else fixed).append(warp_rgba(layers[name], matrix, size))
                fixed_rgba, moving_rgba = composite(fixed), composite(moving)
                frame = composite([fixed_rgba, moving_rgba])
                image = Image.fromarray(frame)
                filename = f"{angle:+04d}-{state}.png"
                image.save(joint_dir / filename)
                saved_frames[state] = frame
                measurements[state] = join_metrics(fixed_rgba, moving_rgba, center, radius)
                crop = image.crop((half - radius, half - radius, half + radius + 1, half + radius + 1))
                crop = crop.resize((240, 240), Image.Resampling.NEAREST)
                tile = checker((240, 240))
                tile.alpha_composite(crop)
                draw = ImageDraw.Draw(tile)
                draw.line((116, 120, 124, 120), fill="red", width=1)
                draw.line((120, 116, 120, 124), fill="red", width=1)
                frames.append(tile.convert("RGB"))
            if joint_preview == "controlled":
                if geometry is not None:
                    controlled, groups, masks, underlays, statistics, seam_underlay = controlled_joint_frame(
                        before, after, pivot, geometry, moving_parts, angle, size, center,
                        enabled=completion_px > 0)
                    metrics = join_metrics(*groups, center, radius)
                    mask_dir = control_dir / "masks" / f"{angle:+04d}"
                    delta_dir = control_dir / "underlays" / f"{angle:+04d}"
                    mask_dir.mkdir(parents=True)
                    delta_dir.mkdir(parents=True)
                    for name, mask in masks.items():
                        # Source-coordinate masks and patches remain separate from textures.
                        Image.fromarray(mask).save(mask_dir / f"{name}.png")
                        Image.fromarray(underlays[name]).save(delta_dir / f"{name}.png")
                    Image.fromarray(seam_underlay).save(control_dir / f"{angle:+04d}-joint-underlay.png")
                else:
                    controlled = saved_frames["before"]
                    metrics, statistics = measurements["before"], []
                if (angle == 0 or completion_px == 0) and not np.array_equal(controlled, saved_frames["before"]):
                    raise ValueError("controlled preview changed neutral/OFF appearance")
                control_file = control_dir / f"{angle:+04d}-controlled.png"
                Image.fromarray(controlled).save(control_file)
                crop = Image.fromarray(controlled).crop((half - radius, half - radius, half + radius + 1, half + radius + 1))
                crop = crop.resize((240, 240), Image.Resampling.NEAREST)
                tile = checker((240, 240))
                tile.alpha_composite(crop)
                draw = ImageDraw.Draw(tile)
                draw.line((116, 120, 124, 120), fill="red", width=1)
                draw.line((120, 116, 120, 124), fill="red", width=1)
                controlled_rows.append((f"{joint_name}_{side} {angle:+d} deg", frames + [tile.convert("RGB")]))
                controlled_reports.append({"joint": joint_name, "side": side, "angleDegrees": angle,
                    "status": "fallback" if geometry_error else "preview-only", "fallbackReason": geometry_error,
                    "radiusPx": geometry["radius"] if geometry else None, "metrics": metrics,
                    "before": (joint_dir / f"{angle:+04d}-before.png").relative_to(out_root).as_posix(),
                    "image": control_file.relative_to(out_root).as_posix(), "parts": statistics,
                    "jointUnderlay": (control_dir / f"{angle:+04d}-joint-underlay.png").relative_to(out_root).as_posix()
                    if geometry else None,
                    "neutralOrOffExact": bool(np.array_equal(controlled, saved_frames["before"]))
                    if angle == 0 or completion_px == 0 else None})
            row = (f"{joint_name}_{side} {angle:+d} deg", frames)
            rows.append(row)
            joint_rows.append(row)
            reports.append({"joint": joint_name, "side": side, "angleDegrees": angle,
                            "pivot": pivot.tolist(), "metrics": measurements,
                            "before": (joint_dir / f"{angle:+04d}-before.png").relative_to(out_root).as_posix(),
                            "after": (joint_dir / f"{angle:+04d}-after.png").relative_to(out_root).as_posix()})
        rotation_sheet(joint_rows, joint_dir / "contact-sheet.jpg")
        if controlled_rows:
            rotation_sheet(controlled_rows, control_dir / "contact-sheet.jpg",
                           labels=("Before", "Raw completion", "Masked preview"))
            (control_dir / "manifest.json").write_text(json.dumps({
                "schemaVersion": 1, "previewOnly": True, "adopted": False,
                "angleDependentMasks": True, "sourceTexturesModified": False,
                "colourMethod": "median interior skin on generated underlay only",
                "jointUnderlayCoordinates": "rotated preview; interior of ownership silhouette only",
                "geometryFailure": geometry_error, "rotation": controlled_reports,
            }, indent=2) + "\n", encoding="utf-8")
    return rows, reports


def rotation_sheet(rows, destination, labels=("Before", "After")):
    sheet = Image.new("RGB", (240 * len(labels), 270 * len(rows)), "white")
    draw = ImageDraw.Draw(sheet)
    for i, (label, frames) in enumerate(rows):
        for col, (state, frame) in enumerate(zip(labels, frames)):
            sheet.paste(frame, (col * 240, i * 270))
            draw.text((col * 240 + 5, i * 270 + 246), f"{label} / {state}", fill="black")
    sheet.save(destination, quality=94)


def load_inputs(job_root, side):
    layer_dir = job_root / "processed" / "layers"
    pose_root = job_root / "processed" / "pose"
    source_files = [pose_root / "rig-manifest.json", pose_root / "pose-landmarks.json"]
    rig, landmarks = [json.loads(p.read_text(encoding="utf-8")) for p in source_files]
    quality = {c["target"]: c["quality"] for c in rig.get("candidates", [])}
    layers = {}
    for part in CHAIN:
        name = f"{part}_{side}"
        if quality.get(name) != "accepted":
            if part in CORE:
                raise ValueError(f"accepted candidate required: {name}")
            continue
        file = layer_dir / f"{name}.png"
        if not file.resolve().is_relative_to(layer_dir.resolve()):
            raise ValueError("source PNG escaped the layer directory")
        layers[name] = read_rgba(file)
        source_files.append(file)
    shapes = {a.shape for a in layers.values()}
    if len(shapes) != 1:
        raise ValueError("arm PNG dimensions differ")
    height, width, _ = next(iter(shapes))
    if width != landmarks["imageWidth"] or height != width:
        raise ValueError("arm PNG canvas does not match pose coordinates")
    prefix = side.lower()  # COCO + *_L/R both use character-side, never image-side.
    joints = {}
    for name in ("shoulder", "elbow", "wrist"):
        point = landmarks["joints"][f"{prefix}_{name}"]
        xy = np.array([point["x"], point["y"]], dtype=float)
        if not np.isfinite(xy).all() or not (0 <= xy[0] < width and 0 <= xy[1] < height):
            raise ValueError(f"invalid {side} {name} joint")
        if not np.isfinite(point["confidence"]) or point["confidence"] < 0.5:
            raise ValueError(f"low-confidence {side} {name} joint")
        joints[name] = xy
    unit(joints["elbow"] - joints["shoulder"])
    unit(joints["wrist"] - joints["elbow"])
    return layers, joints, source_files


def endpoints(layers, joints, side):
    upper = unit(joints["elbow"] - joints["shoulder"])
    lower = unit(joints["wrist"] - joints["elbow"])
    result = {name: [] for name in layers}
    names = list(layers)
    for a, b in zip(names, names[1:]):
        pa, pb = a.split("_")[0], b.split("_")[0]
        joint = "wrist" if pb == "Hand" else "elbow"
        pivot = joints[joint]
        # Optional Shoulder/Elbow bands have cuts away from the actual pivot.
        # Use their existing overlap centroid for completion, not for rotation.
        if pa in ("Shoulder", "Elbow") or pb == "Elbow":
            overlap = (layers[a][:, :, 3] > ALPHA_THRESHOLD) & (layers[b][:, :, 3] > ALPHA_THRESHOLD)
            yy, xx = np.where(overlap)
            if len(xx):
                pivot = np.array([np.median(xx), np.median(yy)])
        da = upper if pa in ("Shoulder", "UpperArm") else lower
        db = -upper if pb == "UpperArm" else -lower
        if pb == "Elbow":
            db = -upper
        result[a].append((pivot, da, b))
        result[b].append((pivot, db, a))
    return result


def run(job_root, side="R", completion_px=20, joint_preview="raw"):
    job_root = Path(job_root).resolve()
    jobs_root = (PROJECT_ROOT / ".still2rig-psd" / "jobs").resolve()
    if job_root.parent != jobs_root or not (job_root / "job.json").is_file():
        raise ValueError("existing project job required")
    if side not in ("R", "L", "both"):
        raise ValueError("side must be R, L, or both")
    if not isinstance(completion_px, int) or not 0 <= completion_px <= 256:
        raise ValueError("completion_px must be an integer from 0 to 256")
    if joint_preview not in ("raw", "controlled"):
        raise ValueError("joint_preview must be raw or controlled")
    sides = ("R", "L") if side == "both" else (side,)
    inputs = {s: load_inputs(job_root, s) for s in sides}
    # Snapshot all existing job files (including PSD, reports and settings), so
    # the command checks that its only writes were its own isolated artifacts.
    protected = {p: digest(p) for p in job_root.rglob("*")
                 if p.is_file() and "arm-overlap" not in p.relative_to(job_root).parts}
    run_id = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-%f") + "-" + uuid.uuid4().hex[:8]
    root = job_root / "processed" / "arm-overlap" / run_id
    if not root.resolve().is_relative_to(job_root):
        raise ValueError("output escaped the job directory")
    root.mkdir(parents=True, exist_ok=False)
    for directory in ("before", "after", "delta", "rotation"):
        (root / directory).mkdir()
    manifest = {
        "schemaVersion": 1, "algorithm": "oriented-rounded-cap-v1", "runId": run_id,
        "jobId": job_root.name, "side": side, "completion_px": completion_px,
        "settings": {"profileBandPx": 8, "maxColourExtrapolation": 12,
                     "previewAnglesDegrees": list(ANGLES), "protectedAlphaMinimum": 1,
                     "jointPreview": joint_preview},
        "status": "running", "parts": [], "rotation": [],
        "limitations": ["Rigid rotation only; not Cubism deformation.",
                        "Connectivity is a diagnostic, not proof of a gap-free silhouette.",
                        "Occluded anatomy is extrapolated, not reconstructed."],
    }
    comparison_rows, rotation_rows = [], []
    try:
        for s, (layers, joints, files) in inputs.items():
            ends = endpoints(layers, joints, s)
            completed = {}
            for name, original in layers.items():
                source = job_root / "processed" / "layers" / f"{name}.png"
                shutil.copyfile(source, root / "before" / source.name)
                after, delta = original.copy(), np.zeros_like(original)
                end_reports = []
                try:
                    distances = distance_from_original(original)
                    for pivot, outward, neighbour in ends[name]:
                        addition, report = extend_end(original, pivot, outward, completion_px, distances)
                        mask = (addition[:, :, 3] > 0) & (after[:, :, 3] == 0)
                        after[mask], delta[mask] = addition[mask], addition[mask]
                        end_reports.append({"neighbour": neighbour, **report})
                    state = "disabled" if completion_px == 0 else "completed"
                except ValueError as error:
                    after, delta = original.copy(), np.zeros_like(original)
                    state = "fallback"
                    end_reports.append({"status": "fallback", "reason": str(error)})
                if np.array_equal(after, original):
                    # OFF/fallback keeps the original file bytes and metadata too.
                    shutil.copyfile(source, root / "after" / source.name)
                else:
                    with Image.open(source) as input_image:
                        profile = input_image.info.get("icc_profile")
                    Image.fromarray(after).save(root / "after" / source.name, icc_profile=profile)
                Image.fromarray(delta).save(root / "delta" / source.name)
                # Verify the saved PNGs, not merely their in-memory inputs.
                qa = check_pixels(read_rgba(root / "before" / source.name),
                                  read_rgba(root / "after" / source.name),
                                  read_rgba(root / "delta" / source.name), completion_px)
                if not qa["pass"]:
                    raise ValueError(f"pixel preservation failed: {name}")
                manifest["parts"].append({"target": name, "status": state,
                                          "inputSha256": protected[source],
                                          "endpoints": end_reports, **qa})
                completed[name] = after
                comparison_rows.append((name, (original, after, delta)))
            rows, reports = rotation_previews(layers, completed, joints, s, root, completion_px, joint_preview)
            rotation_rows.extend(rows)
            manifest["rotation"].extend(reports)
        comparison_sheet(comparison_rows, root / "contact-sheet.jpg")
        rotation_sheet(rotation_rows, root / "rotation" / "contact-sheet.jpg")
        unchanged = all(p.is_file() and digest(p) == value for p, value in protected.items())
        manifest["sourceFilesUnchanged"] = unchanged
        manifest["inputs"] = [{"file": p.relative_to(job_root).as_posix(), "sha256": value}
                              for p, value in protected.items()]
        if not unchanged:
            raise ValueError("existing job files changed during completion")
        manifest["status"] = "partial" if any(p["status"] == "fallback" for p in manifest["parts"]) else "completed"
        manifest["pixelChecksPass"] = all(p["pass"] for p in manifest["parts"])
        manifest["artifacts"] = {"comparison": "contact-sheet.jpg", "rotation": "rotation/contact-sheet.jpg"}
        if joint_preview == "controlled":
            manifest["controlledPreview"] = {
                "previewOnly": True, "adopted": False,
                "sourceTexturesModified": False, "angleDependentMasks": True,
                "reports": [f"rotation-controlled/{joint}_{s}/manifest.json"
                            for s in sides for joint in ("elbow", "wrist")],
            }
            manifest["limitations"].append("Controlled previews use angle-dependent masks and separate underlays; they are not a baked PSD or Cubism deformation.")
    except Exception as error:
        manifest["status"], manifest["error"] = "failed", str(error)
        raise RuntimeError(f"{error}; report: {root / 'manifest.json'}") from error
    finally:
        (root / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return {"jobId": job_root.name, "runId": run_id,
            "directory": root.relative_to(PROJECT_ROOT).as_posix(),
            "status": manifest["status"], "pixelChecksPass": manifest["pixelChecksPass"],
            "sourceFilesUnchanged": manifest["sourceFilesUnchanged"],
            "addedPixels": sum(p["addedPixels"] for p in manifest["parts"])}


def main():
    parser = argparse.ArgumentParser(description="Arm seam completion (evaluation only)")
    parser.add_argument("--job-root", required=True, type=Path)
    parser.add_argument("--side", choices=("R", "L", "both"), default="R")
    parser.add_argument("--completion-px", type=int, default=20)
    parser.add_argument("--joint-preview", choices=("raw", "controlled"), default="raw")
    args = parser.parse_args()
    print(json.dumps(run(args.job_root, args.side, args.completion_px, args.joint_preview)))


if __name__ == "__main__":
    main()
