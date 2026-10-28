#!/usr/bin/env python3
"""Prepare bounded hidden overlaps, then independently verify the new PSD."""
import argparse
import json
from pathlib import Path
import shutil

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from psd_tools import PSDImage

from arm_overlap import check_pixels, comparison_sheet, read_rgba
from arm_overlap_psd import canvas_layer
from verify_psd_roundtrip import digest, inspect
from verify_expression_psd import layer_composite, metadata_without_index, pixel_comparison


def save_json(file, value):
    file.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")


def cap_colours(original, delta, endpoints):
    """Only colour new pixels. Use a median cross-section, without side ink/crease extension."""
    result = delta.copy()
    yy, xx = np.indices(original.shape[:2])
    positions = np.stack((xx, yy), axis=-1)
    interior = cv2.erode((original[:, :, 3] > 16).astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool)
    ends = [entry for entry in endpoints if "cutCenter" in entry and "outward" in entry]
    if not ends:
        raise ValueError("cut colour samples unavailable")
    distances = [np.linalg.norm(positions - entry["cutCenter"], axis=2) for entry in ends]
    owner = np.argmin(distances, axis=0)
    for index, entry in enumerate(ends):
        axis = np.array(entry["outward"], dtype=float)
        normal = np.array([-axis[1], axis[0]])
        local = positions - entry["cutCenter"]
        along, across = local @ axis, local @ normal
        samples = interior & (along <= -8) & (along >= -32) & (abs(across) <= entry["cutWidthPx"] / 2)
        if samples.sum() < 8:
            raise ValueError("not enough interior pixels for a hidden overlap")
        bins = np.rint(across[samples] / 3).astype(int)
        values, colours = [], []
        for bin_value in np.unique(bins):
            values.append(float(bin_value * 3))
            colours.append(np.median(original[samples, :3][bins == bin_value], axis=0))
        colours = np.array(colours)
        mask = (delta[:, :, 3] > 0) & (owner == index)
        for channel in range(3):
            result[:, :, channel][mask] = np.rint(np.interp(across[mask], values, colours[:, channel])).astype(np.uint8)
    return result


def source_data(folder):
    snapshot, arrays = inspect(folder / "original.psd")
    psd = PSDImage.open(folder / "original.psd")
    if snapshot["depth"] != 8 or snapshot["colorMode"] != 3 or psd.width != psd.height:
        raise ValueError("square 8-bit RGB PSD required")
    if any(layer.is_group() or layer.has_mask() or layer.has_vector_mask() or layer.has_effects()
           or layer.clipping or layer.blend_mode.name != "NORMAL" for layer in psd):
        raise ValueError("flat normal-blend layers without masks, effects or clipping required")
    names = [layer["name"] for layer in snapshot["layers"]]
    if len(set(names)) != len(names):
        raise ValueError("unique source layer names required")
    return psd, snapshot, arrays, names


def prepare(folder):
    config = json.loads((folder / "export-input.json").read_text(encoding="utf-8"))
    psd, snapshot, arrays, names = source_data(folder)
    profile = psd.image_resources.get_data(1039)
    # A rounded composite alpha of 255 is insufficient. At least one truly
    # opaque source pixel must hide each patch, so background RGB cannot leak.
    opaque_cover = np.zeros((psd.height, psd.width), dtype=bool)
    for layer in psd:
        if layer.visible and layer.opacity == 255:
            opaque_cover |= canvas_layer(layer, psd.size)[:, :, 3] == 255
    for directory in ("parts-before", "parts-after", "overlaps"):
        (folder / directory).mkdir()
    additions, reports, rows = [], [], []
    for part in config["parts"]:
        name = part["target"]
        if name not in names:
            raise ValueError(f"arm layer missing: {name}")
        original = canvas_layer(psd[names.index(name)], psd.size)
        before = read_rgba(folder / "raw/before" / f"{name}.png")
        after = read_rgba(folder / "raw/after" / f"{name}.png")
        delta = read_rgba(folder / "raw/delta" / f"{name}.png")
        if not np.array_equal(original, before):
            raise ValueError(f"PSD arm extraction mismatch: {name}")
        if not check_pixels(before, after, delta, config["completion_px"])["pass"]:
            raise ValueError(f"raw completion pixel checks failed: {name}")
        patch = np.zeros_like(original)
        state = part["status"]
        reason = next((entry.get("reason") for entry in part["endpoints"] if entry.get("reason")), None) if state == "fallback" else None
        if state == "completed" and delta[:, :, 3].any():
            try:
                patch = cap_colours(original, delta, part["endpoints"])
                patch[~opaque_cover] = 0
            except ValueError as error:
                state, reason = "fallback", str(error)
                patch[:] = 0
        merged = original.copy()
        mask = patch[:, :, 3] > 0
        merged[mask] = patch[mask]
        qa = check_pixels(original, merged, patch, config["completion_px"])
        if not qa["pass"]:
            raise ValueError(f"hidden overlap pixel checks failed: {name}")
        shutil.copyfile(folder / "raw/before" / f"{name}.png", folder / "parts-before" / f"{name}.png")
        Image.fromarray(merged).save(folder / "parts-after" / f"{name}.png", icc_profile=profile)
        patch_name = f"Overlap_{name}"
        if patch_name in names:
            raise ValueError(f"overlap layer name already exists: {patch_name}")
        file = f"overlaps/{patch_name}.png"
        Image.fromarray(patch).save(folder / file, icc_profile=profile)
        if mask.any():
            additions.append({"name": patch_name, "sourceLayer": name, "moveWith": name,
                              "file": file, "rgbaSha256": digest(patch.tobytes()),
                              "visible": True, "placement": "behind-all-original-layers",
                              "addedPixels": qa["addedPixels"]})
        reports.append({"sourceLayer": name, "status": state, "fallbackReason": reason,
                        "rawAddedPixels": int((delta[:, :, 3] > 0).sum()),
                        "discardedUncoveredPixels": int(((delta[:, :, 3] > 0) & ~opaque_cover).sum()), **qa})
        rows.append((name, (original, merged, patch)))
    comparison_sheet(rows, folder / "parts-contact-sheet.jpg")
    visible = layer_composite(snapshot, arrays)
    visible.save(folder / "original-visible.png", icc_profile=profile)
    save_json(folder / "preparation.json", {"schemaVersion": 1, "additions": additions, "parts": reports,
        "originalLayerCount": len(names), "completion_px": config["completion_px"],
        "colourMethod": "median interior cross-section; only new overlap pixels",
        "occlusion": "at least one visible, fully opaque original layer pixel",
        "angleMasksIncluded": False, "rigConfigured": False, "adopted": False})


def verify(folder):
    preparation = json.loads((folder / "preparation.json").read_text(encoding="utf-8"))
    source, before, arrays, names = source_data(folder)
    after, output_arrays = inspect(folder / "candidate.psd")
    count = len(preparation["additions"])
    output_originals = after["layers"][count:]
    originals_exact = [metadata_without_index(layer) for layer in before["layers"]] == [
        metadata_without_index(layer) for layer in output_originals]
    visible_before = layer_composite(before, arrays)
    visible_after = layer_composite(after, output_arrays)
    visible_after.save(folder / "candidate-visible.png", icc_profile=source.image_resources.get_data(1039))
    cached_before = source.topil(apply_icc=False).convert("RGBA")
    cached_after = PSDImage.open(folder / "candidate.psd").topil(apply_icc=False).convert("RGBA")
    additions_exact = True
    pixel_checks = []
    for index, entry in enumerate(preparation["additions"]):
        layer = after["layers"][index]
        patch = read_rgba(folder / entry["file"])
        expected_rect = [0, 0, *before["canvas"]]
        additions_exact &= (layer["name"] == entry["name"] and layer["rect"] == expected_rect
                            and layer["visible"] and layer["opacity"] == 255 and layer["blendMode"] == "norm"
                            and np.array_equal(patch, output_arrays[index])
                            and digest(patch.tobytes()) == entry["rgbaSha256"])
        original = canvas_layer(source[names.index(entry["sourceLayer"])], source.size)
        merged = original.copy()
        mask = patch[:, :, 3] > 0
        merged[mask] = patch[mask]
        pixel_checks.append({"name": entry["name"], **check_pixels(original, merged, patch, preparation["completion_px"])})
    checks = {"originalLayersExact": originals_exact, "additionsExact": bool(additions_exact),
              "layerCountExact": len(after["layers"]) == len(before["layers"]) + count,
              "documentExact": all(before[key] == after[key] for key in ("canvas", "depth", "colorMode", "icc")),
              "neutralVisibleExact": pixel_comparison(visible_before, visible_after)["exact"],
              "cachedCompositeExact": pixel_comparison(cached_before, cached_after)["exact"],
              "overlapPixelChecksPass": all(check["pass"] for check in pixel_checks)}
    report = {"schemaVersion": 1, "reader": "psd-tools; apply_icc=False", "ok": all(checks.values()),
              "checks": checks, "originalLayerCount": len(before["layers"]), "outputLayerCount": len(after["layers"]),
              "parts": pixel_checks, "adopted": False, "rigConfigured": False,
              "limitations": ["Neutral pose and source pixels are verified; deformation quality requires rigging.",
                              "Overlap layers must move with their source layers when rigged."]}
    save_json(folder / "verification.json", report)
    # Side-by-side full-body proof; raw per-part overlaps have their own sheet.
    sheet = Image.new("RGB", (640, 664), "white")
    draw = ImageDraw.Draw(sheet)
    font_path = next((file for file in (Path("C:/Windows/Fonts/meiryo.ttc"),
                     Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc")) if file.exists()), None)
    font = ImageFont.truetype(str(font_path), 15) if font_path else ImageFont.load_default()
    for index, image in enumerate((visible_before, visible_after)):
        label = ("元のPSD" if index == 0 else "重なり代を追加した候補") if font_path else ("Original PSD" if index == 0 else "Candidate with overlaps")
        draw.text((index * 320 + 8, 3), label, font=font, fill="black")
        panel = image.copy()
        panel.thumbnail((320, 640), Image.Resampling.LANCZOS)
        base = Image.new("RGBA", (320, 640), "white")
        base.alpha_composite(panel, ((320 - panel.width) // 2, 0))
        sheet.paste(base.convert("RGB"), (index * 320, 24))
    sheet.save(folder / "contact-sheet.jpg", quality=95)
    if not report["ok"]:
        raise ValueError("independent PSD readback verification failed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("prepare", "verify"))
    parser.add_argument("--folder", type=Path, required=True)
    args = parser.parse_args()
    (prepare if args.mode == "prepare" else verify)(args.folder)
