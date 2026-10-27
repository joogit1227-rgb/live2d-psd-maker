"""Import transparent painted mouth strokes within their existing positions and bounds."""
import argparse
import struct
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from psd_tools import PSDImage

from expression_variants import render_previews, write_preview, presets, load, save, MOUTHS
from revise_mouths import find_face, UPDATED_MOUTHS
from verify_psd_roundtrip import inspect, digest
from verify_expression_psd import layer_composite, metadata_without_index, pixel_comparison

TARGETS = ("Mouth_Normal", "Mouth_Smile")


def fit_painted_stroke(original, paint):
    original = original.convert("RGBA")
    paint = paint.convert("RGBA")
    alpha = np.asarray(paint)[:, :, 3]
    ys, xs = np.nonzero(alpha > 12)
    if not len(xs) or np.count_nonzero(alpha) > alpha.size * 0.25:
        raise ValueError("Paint must contain only a stroke on a genuinely transparent background")
    source_box = (int(xs.min()), int(ys.min()), int(xs.max() + 1), int(ys.max() + 1))
    target_box = original.getchannel("A").getbbox()
    if target_box is None:
        raise ValueError("The original mouth has no bounds to preserve")
    l, t, r, b = target_box
    patch = paint.crop(source_box).convert("RGBa").resize((r - l, b - t), Image.Resampling.LANCZOS).convert("RGBA")
    result = original.copy()
    result.paste(patch, (l, t))
    if result.getchannel("A").getbbox() != target_box:
        raise ValueError("Painted stroke changed the existing mouth geometry")
    return result, source_box, target_box


def strength(array, background):
    return np.maximum(0, np.max((background[:, :, :3].astype(float) - array[:, :, :3].astype(float))
                               * (array[:, :, 3:4] / 255), axis=2))


def continuity(array, background, box):
    l, t, r, b = box
    ink = strength(array, background)[t:b, l:r]
    peaks = ink.max(axis=0)
    count, labels, stats, centers = cv2.connectedComponentsWithStats((ink >= 20).astype("uint8"), connectivity=8)
    spans = [int(stats[i, cv2.CC_STAT_WIDTH]) for i in range(1, count)]
    return {"peakContrastByColumn": peaks.round(2).tolist(), "minimumColumnContrast": float(peaks.min()),
            "visibleGaps": int(np.count_nonzero(peaks < 20)), "connectedAcrossWidth": max(spans, default=0) == r - l}


def prepare(folder):
    before, arrays = inspect(folder / "original-45layers.psd")
    canvas = tuple(before["canvas"])
    (folder / "repaired").mkdir()
    clean = layer_composite(before, arrays, {name: False for name in [*MOUTHS.values(), *UPDATED_MOUTHS.values()]})
    background = np.asarray(clean)
    repairs, result_parts = [], {}
    for name in TARGETS:
        index = next(i for i, layer in enumerate(before["layers"]) if layer["name"] == name)
        if before["layers"][index]["rect"] != [0, 0, *canvas]:
            raise ValueError("Mouth line replacement requires full-canvas mouth layers")
        with Image.open(folder / "paint" / f"{name}.png") as paint:
            result, paint_box, box = fit_painted_stroke(Image.fromarray(arrays[index]), paint)
        result.save(folder / "repaired" / f"{name}.png")
        result_parts[name] = result
        old_quality = continuity(arrays[index], background, box)
        new_quality = continuity(np.asarray(result), background, box)
        if new_quality["visibleGaps"] or not new_quality["connectedAcrossWidth"]:
            raise ValueError(f"{name}: repaired line still contains a visible gap")
        repairs.append({"layer": name, "paintSourceRect": list(paint_box), "originalInkRect": list(box),
                        "resultInkRect": list(result.getchannel("A").getbbox()), "positionChanged": False,
                        "before": old_quality, "after": new_quality, "rgbaSha256": digest(np.asarray(result).tobytes())})
    default_before = layer_composite(before, arrays)
    expected = Image.alpha_composite(clean, result_parts["Mouth_Normal"])
    expected.save(folder / "expected-visible.png")
    changed = np.any(np.asarray(default_before) != np.asarray(expected), axis=2)
    source = PSDImage.open(folder / "original-45layers.psd")
    cached = np.asarray(source.topil(apply_icc=False).convert("RGBA")).copy()
    if np.any(cached[:, :, 3][changed] != 255) or np.any(np.asarray(expected)[:, :, 3][changed] != 255):
        raise ValueError("Mouth repair touches translucent cached pixels")
    cached[changed] = np.asarray(expected)[changed]
    Image.fromarray(cached).save(folder / "expected-cached.png")
    header = source._record.header
    if header.depth != 8 or header.channels not in (3, 4) or int(source.color_mode) != 3:
        raise ValueError("Only 8-bit RGB PSD composite data is supported")
    planes = [np.frombuffer(data, dtype="uint8").reshape(header.height, header.width).copy()
              for data in source._record.image_data.get_data(header)]
    for channel in range(3):
        planes[channel][changed] = cached[:, :, channel][changed]
    (folder / "cached-composite.bin").write_bytes(struct.pack(">H", 0) + b"".join(plane.tobytes() for plane in planes))
    save(folder / "repairs.json", repairs)
    save(folder / "expression-presets.json", presets(UPDATED_MOUTHS))


def verify(folder):
    before, old_arrays = inspect(folder / "original-45layers.psd")
    after, arrays = inspect(folder / "candidate.psd")
    other_old = [metadata_without_index(layer) for layer in before["layers"] if layer["name"] not in TARGETS]
    other_new = [metadata_without_index(layer) for layer in after["layers"] if layer["name"] not in TARGETS]
    original_exact = other_old == other_new
    repairs = load(folder / "repairs.json")
    target_checks = []
    for repair in repairs:
        name = repair["layer"]
        old_i = next(i for i, layer in enumerate(before["layers"]) if layer["name"] == name)
        new_i = next(i for i, layer in enumerate(after["layers"]) if layer["name"] == name)
        old_meta = metadata_without_index(before["layers"][old_i]); new_meta = metadata_without_index(after["layers"][new_i])
        old_meta.pop("rgbaSha256"); new_meta.pop("rgbaSha256")
        mask = np.ones(old_arrays[old_i].shape[:2], dtype=bool)
        l, t, r, b = repair["originalInkRect"]
        mask[t:b, l:r] = False
        outside = int(np.count_nonzero(np.any(old_arrays[old_i] != arrays[new_i], axis=2) & mask))
        target_checks.append({"layer": name, "metadataExact": old_meta == new_meta, "changedPixelsOutsideInkRect": outside,
                              "rgbaExact": after["layers"][new_i]["rgbaSha256"] == repair["rgbaSha256"],
                              "boundsExact": list(Image.fromarray(arrays[new_i]).getchannel("A").getbbox()) == repair["originalInkRect"],
                              "continuous": repair["after"]["connectedAcrossWidth"] and repair["after"]["visibleGaps"] == 0})
    document_exact = all(before[key] == after[key] for key in ("canvas", "depth", "colorMode", "icc"))
    old_default = layer_composite(before, old_arrays); new_default = layer_composite(after, arrays)
    expected_visible = pixel_comparison(Image.open(folder / "expected-visible.png"), new_default)
    old_cached = PSDImage.open(folder / "original-45layers.psd").topil(apply_icc=False).convert("RGBA")
    new_cached = PSDImage.open(folder / "candidate.psd").topil(apply_icc=False).convert("RGBA")
    expected_cached = pixel_comparison(Image.open(folder / "expected-cached.png"), new_cached)
    allowed = np.zeros(tuple(reversed(before["canvas"])), dtype=bool)
    normal = next(repair for repair in repairs if repair["layer"] == "Mouth_Normal")
    l, t, r, b = normal["originalInkRect"]; allowed[t:b, l:r] = True
    outside_visible = int(np.count_nonzero(np.any(np.asarray(old_default) != np.asarray(new_default), axis=2) & ~allowed))
    outside_cached = int(np.count_nonzero(np.any(np.asarray(old_cached) != np.asarray(new_cached), axis=2) & ~allowed))
    face_rect = find_face(after, arrays)
    checks = render_previews(folder, after, arrays, face_rect, old_default, UPDATED_MOUTHS)
    write_preview(folder, "character-eye-mouth-expressions-45layers-mouth-lines-repaired.psd", 45, UPDATED_MOUTHS)
    panels = []
    for name, label in [("Mouth_Normal", "通常口"), ("Mouth_Smile", "微笑み口")]:
        switches = {layer: False for layer in [*MOUTHS.values(), *UPDATED_MOUTHS.values()]}; switches[name] = True
        panels.extend([(f"{label}・補修前", layer_composite(before, old_arrays, switches)),
                       (f"{label}・補修後", layer_composite(after, arrays, switches))])
    sheet = Image.new("RGB", (640, 680), "#edf1f6"); draw = ImageDraw.Draw(sheet)
    font_path = Path("C:/Windows/Fonts/meiryo.ttc")
    font = ImageFont.truetype(str(font_path), 16) if font_path.exists() else ImageFont.load_default()
    l, t, r, b = face_rect
    for index, (label, image) in enumerate(panels):
        face = image.crop((l - 16, t - 16, r + 16, b + 16))
        factor = min(300 / face.width, 300 / face.height)
        face = face.resize((round(face.width * factor), round(face.height * factor)), Image.Resampling.LANCZOS)
        x, y = index % 2 * 320, index // 2 * 340
        sheet.paste(face, (x + (320 - face.width) // 2, y + 30), face)
        draw.text((x + 10, y + 8), label if font_path.exists() else f"Mouth {'before' if index % 2 == 0 else 'after'}", font=font, fill="#18334a")
    sheet.save(folder / "mouth-lines-comparison.jpg", quality=95)
    report = {"schemaVersion": 1, "reader": "psd-tools", "layerCount": len(after["layers"]), "other43LayersExact": original_exact,
              "targets": target_checks, "documentExact": document_exact, "expectedVisibleAppearance": expected_visible,
              "expectedCachedAppearance": expected_cached, "changedPixelsOutsideNormalMouth": outside_visible,
              "changedCachedPixelsOutsideNormalMouth": outside_cached, "presets": checks, "before": before, "after": after}
    report["ok"] = bool(original_exact and document_exact and len(after["layers"]) == 45 and expected_visible["exact"] and expected_cached["exact"]
                        and outside_visible == outside_cached == 0 and all(all([check["metadataExact"], check["rgbaExact"], check["boundsExact"], check["continuous"], check["changedPixelsOutsideInkRect"] == 0]) for check in target_checks)
                        and all(check["ok"] for check in checks))
    save(folder / "verification.json", report)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("prepare", "verify"))
    parser.add_argument("--folder", type=Path, required=True)
    args = parser.parse_args(); (prepare if args.mode == "prepare" else verify)(args.folder)


if __name__ == "__main__":
    main()
