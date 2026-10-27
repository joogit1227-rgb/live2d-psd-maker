#!/usr/bin/env python3
"""Evaluate arms from an existing PSD without changing or adopting its layers."""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import shutil
import uuid

import numpy as np
from PIL import Image, ImageDraw
from psd_tools import PSDImage

from arm_overlap import CHAIN, CORE, PROJECT_ROOT, digest, read_rgba, run, unit


def canvas_layer(layer, size):
    image = layer.topil(apply_icc=False)
    if image is None:
        raise ValueError(f"pixel layer required: {layer.name}")
    array = np.zeros((size[1], size[0], 4), dtype=np.uint8)
    left, top, right, bottom = layer.bbox
    if not (0 <= left < right <= size[0] and 0 <= top < bottom <= size[1]):
        raise ValueError(f"layer outside canvas: {layer.name}")
    array[top:bottom, left:right] = np.array(image.convert("RGBA"))
    return array


def validate_source(source, pose_root, side):
    """Require exact visible-pixel correspondence before reusing pose geometry."""
    psd = PSDImage.open(source)
    if psd.color_mode.name != "RGB" or psd.depth != 8 or psd.width != psd.height:
        raise ValueError("square 8-bit RGB PSD required")
    if any(layer.is_group() or layer.has_mask() or layer.has_vector_mask()
           or layer.has_effects() or layer.clipping
           or layer.blend_mode.name != "NORMAL" for layer in psd):
        raise ValueError("flat, normal-blend pixel layers without masks/effects required")
    names = [layer.name for layer in psd]
    if len(set(names)) != len(names):
        raise ValueError("unique layer names required")
    files = [pose_root / "job.json", pose_root / "processed/pose/rig-manifest.json",
             pose_root / "processed/pose/pose-landmarks.json"]
    hashes = {file: digest(file) for file in files}
    rig = json.loads(files[1].read_text(encoding="utf-8"))
    landmarks = json.loads(files[2].read_text(encoding="utf-8"))
    if landmarks["imageWidth"] != psd.width:
        raise ValueError("PSD and pose canvas dimensions differ")
    quality = {item["target"]: item["quality"] for item in rig["candidates"]}
    sides = ("R", "L") if side == "both" else (side,)
    layers, audits = {}, []
    for s in sides:
        candidates = []
        for part in CORE:
            name = f"{part}_{s}"
            if quality.get(name) != "accepted":
                raise ValueError(f"accepted pose candidate required: {name}")
            file = pose_root / "processed/layers" / f"{name}.png"
            candidate = read_rgba(file)
            if candidate.shape != (psd.height, psd.width, 4):
                raise ValueError(f"pose candidate canvas differs: {name}")
            hashes[file] = digest(file)
            candidates.append(candidate)
        for joint in ("shoulder", "elbow", "wrist"):
            point = landmarks["joints"][f"{s.lower()}_{joint}"]
            if (not np.isfinite([point["x"], point["y"], point["confidence"]]).all()
                    or point["confidence"] < 0.5
                    or not 0 <= point["x"] < psd.width
                    or not 0 <= point["y"] < psd.height):
                raise ValueError(f"invalid pose joint: {s} {joint}")
        points = [np.array([landmarks["joints"][f"{s.lower()}_{joint}"][key] for key in ("x", "y")])
                  for joint in ("shoulder", "elbow", "wrist")]
        unit(points[1] - points[0])
        unit(points[2] - points[1])
        for part in CHAIN:
            name = f"{part}_{s}"
            if name not in names:
                if part in CORE:
                    raise ValueError(f"required PSD layer missing: {name}")
                continue
            layer = psd[names.index(name)]
            if not layer.visible or layer.opacity != 255:
                raise ValueError(f"visible, fully opaque layer setting required: {name}")
            array = canvas_layer(layer, psd.size)
            visible = array[:, :, 3] > 0
            if not visible.any():
                raise ValueError(f"empty arm layer: {name}")
            matched = np.logical_or.reduce([np.all(array == ref, axis=2) for ref in candidates])
            mismatches = int((visible & ~matched).sum())
            if mismatches:
                raise ValueError(f"pose source does not match PSD: {name} ({mismatches} pixels)")
            layers[name] = array
            audits.append({"name": name, "rect": list(layer.bbox),
                           "visiblePixels": int(visible.sum()), "unmatchedVisiblePixels": mismatches})
    return psd, layers, audits, hashes, rig, landmarks


def character_preview(psd, replacements):
    result = Image.new("RGBA", psd.size)
    for layer in psd:
        if not layer.visible:
            continue
        array = replacements.get(layer.name)
        if array is None:
            array = canvas_layer(layer, psd.size)
        image = Image.fromarray(array)
        if layer.opacity != 255:
            image.putalpha(image.getchannel("A").point(lambda value: round(value * layer.opacity / 255)))
        result.alpha_composite(image)
    return result


def neutral_review(before, after, directory, arm_layers):
    """Expose neutral-pose regressions; preservation of layers alone is not enough."""
    original, completed = np.array(before), np.array(after)
    changed = np.any(original != completed, axis=2)
    old_visible = original[:, :, 3] > 0
    delta = np.zeros_like(completed)
    delta[changed] = completed[changed]
    Image.fromarray(delta).save(directory / "character-difference.png")
    mask = np.logical_or.reduce([array[:, :, 3] > 0 for array in arm_layers.values()])
    yy, xx = np.where(mask)
    box = (max(0, int(xx.min()) - 32), max(0, int(yy.min()) - 32),
           min(before.width, int(xx.max()) + 33), min(before.height, int(yy.max()) + 33))
    tile_size = (320, 640)
    sheet = Image.new("RGB", (tile_size[0] * 2, tile_size[1] + 24), "white")
    draw = ImageDraw.Draw(sheet)
    for index, (label, image) in enumerate((("Before", before), ("After (candidate)", after))):
        crop = image.crop(box)
        crop.thumbnail(tile_size, Image.Resampling.LANCZOS)
        background = Image.new("RGBA", tile_size, "white")
        background.alpha_composite(crop, ((tile_size[0] - crop.width) // 2, 0))
        sheet.paste(background.convert("RGB"), (index * tile_size[0], 24))
        draw.text((index * tile_size[0] + 8, 6), label, fill="black")
    sheet.save(directory / "character-arm-comparison.jpg", quality=95)
    return {"changedCompositePixels": int(changed.sum()),
            "changedOriginallyVisibleCompositePixels": int((changed & old_visible).sum()),
            "requiresVisualReview": True,
            "note": "Per-layer original RGBA is protected; overlap can still change the visible composite. No automatic acceptance."}


def evaluate_psd(source, pose_root, side="R", completion_px=20, joint_preview="raw"):
    source, pose_root = Path(source).resolve(), Path(pose_root).resolve()
    if side not in ("R", "L", "both") or not isinstance(completion_px, int) or not 0 <= completion_px <= 256:
        raise ValueError("invalid side or completion width")
    if joint_preview not in ("raw", "controlled"):
        raise ValueError("joint_preview must be raw or controlled")
    jobs = (PROJECT_ROOT / ".still2rig-psd/jobs").resolve()
    if pose_root.parent != jobs:
        raise ValueError("existing project pose job required")
    source_hash = digest(source)
    psd, layers, audits, hashes, rig, landmarks = validate_source(source, pose_root, side)
    job_id = "arm-psd-" + datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:8]
    root = jobs / job_id
    root.mkdir(parents=True, exist_ok=False)
    for directory in ("input", "processed/layers", "processed/pose"):
        (root / directory).mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, root / "input/source.psd")
    if digest(root / "input/source.psd") != source_hash:
        raise ValueError("source PSD changed while copying")
    profile = psd.image_resources.get_data(1039)
    for name, array in layers.items():
        Image.fromarray(array).save(root / "processed/layers" / f"{name}.png", icc_profile=profile)
    provenance = {
        "schemaVersion": 1, "sourceSha256": source_hash, "sourceFile": str(source),
        "sourceLayerCount": len(psd), "canvas": list(psd.size),
        "colorConversion": False, "iccPresent": bool(profile), "poseJobId": pose_root.name,
        "poseSourceFiles": [{"file": str(p.relative_to(pose_root)), "sha256": value}
                            for p, value in hashes.items()],
        "matching": "Every visible RGBA pixel must exactly match a same-side pose candidate.",
        "layers": audits, "adopted": False,
    }
    (root / "job.json").write_text(json.dumps({
        "schemaVersion": 1, "jobId": job_id, "createdAt": datetime.now(timezone.utc).isoformat(),
        "state": "arm-evaluation", "kind": "arm-overlap-psd",
        "input": {"file": (root / "input/source.psd").relative_to(PROJECT_ROOT).as_posix(),
                  "sha256": source_hash, "mediaType": "image/vnd.adobe.photoshop"},
    }, indent=2) + "\n", encoding="utf-8")
    (root / "input/source-audit.json").write_text(json.dumps(provenance, indent=2) + "\n", encoding="utf-8")
    # Accepted here means verified input geometry, never adoption of completion.
    extracted_rig = {**rig, "jobId": job_id, "candidates": [
        {"target": name, "quality": "accepted", "source": "verified-PSD-extraction"} for name in layers]}
    (root / "processed/pose/rig-manifest.json").write_text(json.dumps(extracted_rig, indent=2), encoding="utf-8")
    (root / "processed/pose/pose-landmarks.json").write_text(json.dumps(landmarks, indent=2), encoding="utf-8")
    result = run(root, side, completion_px, joint_preview)
    output = PROJECT_ROOT / result["directory"]
    report_file = output / "manifest.json"
    report = json.loads(report_file.read_text(encoding="utf-8"))
    try:
        original = character_preview(psd, {})
        completed = character_preview(psd, {name: read_rgba(output / "after" / f"{name}.png") for name in layers})
        original.save(output / "character-before.png", icc_profile=profile)
        completed.save(output / "character-after.png", icc_profile=profile)
        if joint_preview == "controlled":
            # The controlled neutral view deliberately keeps the original composition.
            shutil.copyfile(output / "character-before.png", output / "character-controlled-neutral.png")
            report["artifacts"]["controlledNeutral"] = "character-controlled-neutral.png"
        report["neutralPoseReview"] = neutral_review(original, completed, output, layers)
        report["qualityStatus"] = "requires-visual-review"
        # Extraction itself is tested after PNG reload, including transparent RGB.
        extraction_exact = all(np.array_equal(array, read_rgba(root / "processed/layers" / f"{name}.png"))
                               for name, array in layers.items())
        unchanged = digest(source) == source_hash and all(digest(p) == value for p, value in hashes.items())
        if not unchanged or not extraction_exact:
            raise ValueError("PSD source/pose changed or extraction failed exact-pixel validation")
        report["psdSource"] = {**provenance, "sourceAndPoseUnchanged": unchanged,
                               "extractionRgbaExact": extraction_exact,
                               "characterPreview": "Layer composition for evaluation; PSD cached preview is not rewritten."}
        report["artifacts"].update({"characterBefore": "character-before.png", "characterAfter": "character-after.png",
                                    "neutralComparison": "character-arm-comparison.jpg",
                                    "neutralDifference": "character-difference.png"})
        result.update({"sourceLayerCount": len(psd), "sourceAndPoseUnchanged": unchanged,
                       "extractionRgbaExact": extraction_exact, "adopted": False,
                       "qualityStatus": "requires-visual-review"})
    except Exception as error:
        report["status"], report["error"] = "failed", str(error)
        raise
    finally:
        report_file.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--pose-job-root", type=Path, required=True)
    parser.add_argument("--side", choices=("R", "L", "both"), default="R")
    parser.add_argument("--completion-px", type=int, default=20)
    parser.add_argument("--joint-preview", choices=("raw", "controlled"), default="raw")
    args = parser.parse_args()
    print(json.dumps(evaluate_psd(args.source, args.pose_job_root, args.side, args.completion_px, args.joint_preview)))
