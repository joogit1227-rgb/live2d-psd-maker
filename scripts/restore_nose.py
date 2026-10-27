"""Extract only the supplied nose mark; keep all 38 existing PSD layers untouched."""
import argparse
import json
import struct
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from psd_tools import PSDImage

from align_expressions import transform_part
from verify_psd_roundtrip import inspect
from verify_expression_psd import layer_composite, metadata_without_index, pixel_comparison


def read_json(file):
    return json.loads(file.read_text(encoding="utf-8"))


def write_json(file, value):
    file.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def check_rect(rect, size):
    if len(rect) != 4 or any(not isinstance(v, int) for v in rect):
        raise ValueError("Pixel crop must contain four integers")
    l, t, r, b = rect
    if not 0 <= l < r <= size[0] or not 0 <= t < b <= size[1]:
        raise ValueError("Pixel crop is outside the source image")
    return l, t, r, b


def iris_centers(image, rect):
    l, t, r, b = check_rect(rect, image.size)
    array = np.asarray(image.convert("RGB"), dtype=float)[t:b, l:r]
    mask = ((array[:, :, 1] > array[:, :, 0] * 1.15) & (array[:, :, 1] > array[:, :, 2] * 1.1)
            & (array[:, :, 1] > 35)).astype("uint8")
    count, labels, stats, centers = cv2.connectedComponentsWithStats(mask)
    selected = sorted(range(1, count), key=lambda index: stats[index, 4], reverse=True)[:2]
    if len(selected) != 2 or min(stats[index, 4] for index in selected) < 3:
        raise ValueError("Two green iris anchors could not be verified; provide explicit anchors")
    return np.asarray(sorted((centers[index] + (l, t)).tolist() for index in selected))


def similarity(source, target):
    source, target = np.asarray(source, dtype=float), np.asarray(target, dtype=float)
    if source.shape != (2, 2) or target.shape != (2, 2) or not np.all(np.isfinite([source, target])):
        raise ValueError("Two finite eye anchors are required")
    v, w = source[1] - source[0], target[1] - target[0]
    if np.linalg.norm(v) < 2 or np.linalg.norm(w) < 2:
        raise ValueError("Eye anchors must be distinct")
    scale = np.linalg.norm(w) / np.linalg.norm(v)
    angle = np.arctan2(w[1], w[0]) - np.arctan2(v[1], v[0])
    a, b = scale * np.cos(angle), scale * np.sin(angle)
    linear = np.asarray([[a, -b], [b, a]])
    offset = target[0] - linear @ source[0]
    return [float(a), float(b), float(-b), float(a), float(offset[0]), float(offset[1])], float(scale), float(angle * 180 / np.pi)


def extract_mark(image, rect, min_contrast=4, full_contrast=9):
    rect = check_rect(rect, image.size)
    crop = np.asarray(image.convert("RGB").crop(rect)).copy()
    values = crop.astype(float)
    ramp = np.linspace(0, 1, crop.shape[1])[None, :, None]
    background = values[:, :2].mean(axis=1)[:, None, :] * (1 - ramp) + values[:, -2:].mean(axis=1)[:, None, :] * ramp
    contrast = np.max(background - values, axis=2)
    alpha = np.uint8(np.clip((contrast - min_contrast) / (full_contrast - min_contrast), 0, 1) * 255)
    count, labels = cv2.connectedComponents((alpha > 0).astype("uint8"))
    seed = np.unravel_index(np.argmax(contrast), contrast.shape)
    component = labels[seed]
    if not component or count < 2:
        raise ValueError("The selected crop contains no isolated nose mark")
    alpha[labels != component] = 0
    return Image.fromarray(np.dstack((crop, alpha)))


def prepare(folder):
    plan = read_json(folder / "plan.json")
    source_psd = PSDImage.open(folder / "original-38layers.psd")
    before, arrays = inspect(folder / "original-38layers.psd")
    target = layer_composite(before, arrays)
    reference = Image.open(folder / "references" / plan["source"])
    source_anchors = plan.get("sourceEyeAnchors")
    target_anchors = plan.get("targetEyeAnchors")
    if source_anchors is None:
        source_anchors = iris_centers(reference, plan["sourceEyeRect"])
    if target_anchors is None:
        target_anchors = iris_centers(target, plan["targetEyeRect"])
    matrix, scale, angle = similarity(source_anchors, target_anchors)
    mark = extract_mark(reference, plan["sourceNoseRect"])
    mark.save(folder / "nose-source.png")
    part = {"sourceRect": plan["sourceNoseRect"], "resolved": {"matrix": matrix}}
    nose, method = transform_part(mark, part, tuple(plan["canvas"]))
    alpha = np.asarray(nose.getchannel("A"))
    support = alpha > 0
    box = nose.getchannel("A").getbbox()
    if box is None:
        raise ValueError("The transformed nose is empty")
    l, t, r, b = plan["faceRect"]
    if not (l <= box[0] < box[2] <= r and t <= box[1] < box[3] <= b):
        raise ValueError("The nose is outside the original face")
    nose.save(folder / "nose-aligned.png")
    cached = source_psd.topil(apply_icc=False).convert("RGBA")
    cached_values = np.asarray(cached)
    if np.any(cached_values[:, :, 3][support] != 255):
        raise ValueError("Nose would touch translucent source pixels; stop to avoid re-matting original colors")
    expected = Image.alpha_composite(cached, nose)
    expected.save(folder / "expected-cached.png")
    # Preserve raw PSD channel values outside the small opaque face region. No white-matte round-trip.
    header = source_psd._record.header
    if header.depth != 8 or header.channels not in (3, 4) or int(source_psd.color_mode) != 3:
        raise ValueError("Only 8-bit RGB PSDs with 3/4 merged channels are supported")
    planes = [np.frombuffer(data, dtype="uint8").reshape(header.height, header.width).copy()
              for data in source_psd._record.image_data.get_data(header)]
    expected_values = np.asarray(expected)
    for index in range(3):
        planes[index][support] = expected_values[:, :, index][support]
    (folder / "cached-composite.bin").write_bytes(struct.pack(">H", 0) + b"".join(plane.tobytes() for plane in planes))
    profile = reference.info.get("icc_profile")
    write_json(folder / "registration.json", {"source": plan["source"], "sourceNoseRect": plan["sourceNoseRect"],
               "sourceEyeAnchors": np.asarray(source_anchors).tolist(), "targetEyeAnchors": np.asarray(target_anchors).tolist(),
               "matrix": matrix, "uniformScale": scale, "rotationDegrees": angle, "method": method,
               "visibleRect": list(box), "addedPixels": int(support.sum()), "sourceRgbPreserved": True,
               "referenceIccPresent": bool(profile), "colorConversion": False})


def verify(folder):
    plan = read_json(folder / "plan.json")
    before, old_arrays = inspect(folder / "original-38layers.psd")
    after, new_arrays = inspect(folder / "candidate.psd")
    originals = [layer for layer in after["layers"] if layer["name"] != "Nose"]
    originals_exact = [metadata_without_index(layer) for layer in before["layers"]] == [metadata_without_index(layer) for layer in originals]
    nose_indices = [index for index, layer in enumerate(after["layers"]) if layer["name"] == "Nose"]
    nose = Image.open(folder / "nose-aligned.png").convert("RGBA")
    nose_values = np.asarray(nose)
    support = nose_values[:, :, 3] > 0
    nose_exact = len(nose_indices) == 1 and after["layers"][nose_indices[0]]["visible"] and np.array_equal(new_arrays[nose_indices[0]], nose_values)
    visible_before = layer_composite(before, old_arrays)
    visible_after = layer_composite(after, new_arrays)
    expected = Image.alpha_composite(visible_before, nose)
    visible_exact = pixel_comparison(expected, visible_after)
    changed_visible = np.any(np.asarray(visible_before) != np.asarray(visible_after), axis=2)
    cached_before = PSDImage.open(folder / "original-38layers.psd").topil(apply_icc=False).convert("RGBA")
    cached_after = PSDImage.open(folder / "candidate.psd").topil(apply_icc=False).convert("RGBA")
    cached_exact = pixel_comparison(Image.open(folder / "expected-cached.png"), cached_after)
    changed_cached = np.any(np.asarray(cached_before) != np.asarray(cached_after), axis=2)
    outside_visible = int(np.count_nonzero(changed_visible & ~support))
    outside_cached = int(np.count_nonzero(changed_cached & ~support))
    visible_before.save(folder / "before.png")
    visible_after.save(folder / "after.png")
    cached_after.save(folder / "after-cached.png")
    document_exact = all(before[key] == after[key] for key in ("canvas", "depth", "colorMode", "icc"))
    result = {"schemaVersion": 1, "reader": "psd-tools", "original38LayersExact": originals_exact,
              "layerCount": len(after["layers"]), "noseExact": bool(nose_exact), "documentExact": document_exact,
              "expectedVisibleAppearance": visible_exact, "expectedCachedAppearance": cached_exact,
              "changedVisiblePixelsOutsideNose": outside_visible, "changedCachedPixelsOutsideNose": outside_cached,
              "changedVisiblePixels": int(changed_visible.sum()), "changedCachedPixels": int(changed_cached.sum()),
              "before": before, "after": after, "scope": "nose-only"}
    result["ok"] = bool(originals_exact and nose_exact and document_exact and len(after["layers"]) == 39
                        and visible_exact["exact"] and cached_exact["exact"] and outside_visible == outside_cached == 0
                        and changed_visible.any() and changed_cached.any())
    write_json(folder / "verification.json", result)
    panels = [("追加前", "Before", visible_before), ("鼻のみ追加", "Nose only", visible_after)]
    for name in plan["references"]:
        reference = Image.open(folder / "references" / name).convert("RGB")
        panels.append((name, name, reference.crop(tuple(plan["referenceFaceRects"][name]))))
    sheet = Image.new("RGB", (320 * len(panels), 340), "#edf0f4")
    draw = ImageDraw.Draw(sheet)
    font_path = Path("C:/Windows/Fonts/meiryo.ttc")
    font = ImageFont.truetype(str(font_path), 15) if font_path.exists() else ImageFont.load_default()
    for index, (title, fallback, image) in enumerate(panels):
        if index < 2:
            l, t, r, b = plan["faceRect"]
            image = image.crop((l - 12, t - 12, r + 12, b + 12))
        factor = min(300 / image.width, 300 / image.height)
        image = image.resize((round(image.width * factor), round(image.height * factor)), Image.Resampling.LANCZOS)
        if image.mode != "RGBA":
            image = image.convert("RGBA")
        sheet.paste(image, (index * 320 + (320 - image.width) // 2, 30), image)
        draw.text((index * 320 + 8, 8), title if font_path.exists() else fallback, font=font, fill="#18324b")
    sheet.save(folder / "contact-sheet.jpg", quality=95)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("prepare", "verify"))
    parser.add_argument("--folder", type=Path, required=True)
    args = parser.parse_args()
    (prepare if args.mode == "prepare" else verify)(args.folder)


if __name__ == "__main__":
    main()
