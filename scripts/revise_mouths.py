"""Keep original mouth artwork as hidden spares and add reference-backed mouth choices."""
import argparse
import struct
from pathlib import Path

import numpy as np
from PIL import Image
from psd_tools import PSDImage

from align_expressions import transform_part
from restore_nose import iris_centers, similarity
from expression_variants import extract_eye, presets, render_previews, write_preview, load, save, MOUTHS
from verify_psd_roundtrip import inspect, digest
from verify_expression_psd import layer_composite, metadata_without_index, pixel_comparison, contact_sheet

TARGETS = ("Mouth_Normal", "Mouth_Punsuka")
UPDATED_MOUTHS = {**MOUTHS, "normal": "Mouth_Normal", "angry": "Mouth_Punsuka"}


def find_face(snapshot, arrays):
    index = next(i for i, layer in enumerate(snapshot["layers"]) if layer["name"] == "Face")
    box = Image.fromarray(arrays[index]).getchannel("A").getbbox()
    l, t = snapshot["layers"][index]["rect"][:2]
    return [box[0] + l, box[1] + t, box[2] + l, box[3] + t]


def make_part(folder, plan, part, target, face_rect):
    with Image.open(folder / "references" / part["source"]) as reference:
        source_anchors = part.get("sourceEyeAnchors")
        target_anchors = part.get("targetEyeAnchors")
        if source_anchors is None:
            source_anchors = iris_centers(reference, part["sourceEyeRect"])
        if target_anchors is None:
            target_anchors = iris_centers(target, part["targetEyeRect"])
        matrix, scale, angle = similarity(source_anchors, target_anchors)
        crop = extract_eye(reference, part["rect"])
        icc = bool(reference.info.get("icc_profile"))
    crop.save(folder / "assets" / f"{part['name']}.png")
    baseline_matrix = list(matrix)
    adjustment = part.get("adjustment", {"dx": 0, "dy": 0})
    dx, dy = adjustment.get("dx", 0), adjustment.get("dy", 0)
    if not np.all(np.isfinite([dx, dy])) or max(abs(dx), abs(dy)) > 10:
        raise ValueError("Mouth manual offsets must be finite and within 10 body pixels")
    matrix[4] += dx
    matrix[5] += dy
    image, method = transform_part(crop, {"sourceRect": part["rect"], "resolved": {"matrix": matrix}}, tuple(plan["canvas"]))
    box = image.getchannel("A").getbbox()
    if box is None or not (face_rect[0] <= box[0] < box[2] <= face_rect[2] and face_rect[1] <= box[1] < box[3] <= face_rect[3]):
        raise ValueError(f"{part['name']} is empty or outside the face")
    image.save(folder / "aligned" / f"{part['name']}.png")
    baseline, _ = transform_part(crop, {"sourceRect": part["rect"], "resolved": {"matrix": baseline_matrix}}, tuple(plan["canvas"]))
    baseline.save(folder / "aligned" / f"{part['name']}-reference-position.png")
    return image, {**part, "sourceEyeAnchors": np.asarray(source_anchors).tolist(), "targetEyeAnchors": np.asarray(target_anchors).tolist(),
                   "referenceMatrix": baseline_matrix, "matrix": matrix, "uniformScale": scale, "rotationDegrees": angle,
                   "adjustment": {"dx": dx, "dy": dy}, "visibleRect": list(box), "sourceRgbPreserved": True,
                   "iccPresent": icc, "method": method, "rgbaSha256": digest(np.asarray(image).tobytes())}


def prepare(folder):
    plan = load(folder / "plan.json")
    before, arrays = inspect(folder / "original-43layers.psd")
    target = layer_composite(before, arrays)
    face_rect = find_face(before, arrays)
    (folder / "assets").mkdir()
    (folder / "aligned").mkdir()
    parts, entries = {}, []
    for part in plan["parts"]:
        parts[part["name"]], entry = make_part(folder, plan, part, target, face_rect)
        entries.append(entry)
    without_old = layer_composite(before, arrays, {"Mouth": False})
    expected_visible = Image.alpha_composite(without_old, parts["Mouth_Normal"])
    changed = np.any(np.asarray(target) != np.asarray(expected_visible), axis=2)
    mouth_index = next(i for i, layer in enumerate(before["layers"]) if layer["name"] == "Mouth")
    old_support = np.zeros(changed.shape, dtype=bool)
    l, t, r, b = before["layers"][mouth_index]["rect"]
    old_support[t:b, l:r] = arrays[mouth_index][:, :, 3] > 0
    union = old_support | (np.asarray(parts["Mouth_Normal"])[:, :, 3] > 0)
    if np.any(changed & ~union):
        raise ValueError("Default image changed outside old/new normal mouth pixels")
    source_psd = PSDImage.open(folder / "original-43layers.psd")
    cached = source_psd.topil(apply_icc=False).convert("RGBA")
    cached_values = np.asarray(cached).copy()
    if np.any(cached_values[:, :, 3][changed] != 255) or np.any(np.asarray(expected_visible)[:, :, 3][changed] != 255):
        raise ValueError("Mouth replacement touches translucent pixels")
    cached_values[changed] = np.asarray(expected_visible)[changed]
    Image.fromarray(cached_values).save(folder / "expected-cached.png")
    expected_visible.save(folder / "expected-visible.png")
    header = source_psd._record.header
    if header.depth != 8 or header.channels not in (3, 4) or int(source_psd.color_mode) != 3:
        raise ValueError("Only 8-bit RGB PSD composite data is supported")
    planes = [np.frombuffer(data, dtype="uint8").reshape(header.height, header.width).copy()
              for data in source_psd._record.image_data.get_data(header)]
    for channel in range(3):
        planes[channel][changed] = cached_values[:, :, channel][changed]
    (folder / "cached-composite.bin").write_bytes(struct.pack(">H", 0) + b"".join(plane.tobytes() for plane in planes))
    save(folder / "registration.json", {"schemaVersion": 1, "faceRect": face_rect, "colorConversion": False, "parts": entries})
    save(folder / "expression-presets.json", presets(UPDATED_MOUTHS))


def verify(folder):
    before, old_arrays = inspect(folder / "original-43layers.psd")
    after, arrays = inspect(folder / "candidate.psd")
    expected_originals = []
    for layer in before["layers"]:
        entry = metadata_without_index(layer)
        if layer["name"] == "Mouth":
            entry["visible"] = False
        expected_originals.append(entry)
    originals = [metadata_without_index(layer) for layer in after["layers"] if layer["name"] not in TARGETS]
    original_exact = originals == expected_originals
    registration = load(folder / "registration.json")
    expected = {entry["name"]: entry for entry in registration["parts"]}
    additions = [layer for layer in after["layers"] if layer["name"] in TARGETS]
    added_exact = len(additions) == 2 and {layer["name"] for layer in additions} == set(TARGETS) and all(
        layer["visible"] == (layer["name"] == "Mouth_Normal") and layer["opacity"] == 255 and layer["blendMode"] == "norm"
        and layer["rgbaSha256"] == expected[layer["name"]]["rgbaSha256"] for layer in additions)
    default_before = layer_composite(before, old_arrays)
    default_after = layer_composite(after, arrays)
    visible_expected = pixel_comparison(Image.open(folder / "expected-visible.png"), default_after)
    cached_before = PSDImage.open(folder / "original-43layers.psd").topil(apply_icc=False).convert("RGBA")
    cached_after = PSDImage.open(folder / "candidate.psd").topil(apply_icc=False).convert("RGBA")
    cached_expected = pixel_comparison(Image.open(folder / "expected-cached.png"), cached_after)
    union = np.zeros(tuple(reversed(before["canvas"])), dtype=bool)
    for snapshot, items, name in [(before, old_arrays, "Mouth"), (after, arrays, "Mouth_Normal")]:
        i = next(i for i, layer in enumerate(snapshot["layers"]) if layer["name"] == name)
        l, t, r, b = snapshot["layers"][i]["rect"]
        union[t:b, l:r] |= items[i][:, :, 3] > 0
    changed_visible = np.any(np.asarray(default_before) != np.asarray(default_after), axis=2)
    changed_cached = np.any(np.asarray(cached_before) != np.asarray(cached_after), axis=2)
    outside_visible = int(np.count_nonzero(changed_visible & ~union))
    outside_cached = int(np.count_nonzero(changed_cached & ~union))
    document_exact = all(before[key] == after[key] for key in ("canvas", "depth", "colorMode", "icc"))
    checks = render_previews(folder, after, arrays, registration["faceRect"], default_before, UPDATED_MOUTHS)
    write_preview(folder, "character-eye-mouth-expressions-45layers.psd", 45, UPDATED_MOUTHS)
    baseline_pout = Image.open(folder / "aligned" / "Mouth_Punsuka-reference-position.png").convert("RGBA")
    without = layer_composite(after, arrays, {name: False for name in [*MOUTHS.values(), *TARGETS]})
    old_angry = layer_composite(before, old_arrays, {"Mouth": False, "Mouth_Angry": True})
    panels = [("旧ノーマル口（予備として保持）", "Original normal", default_before),
              ("見本1のノーマル口", "Reference normal", default_after),
              ("旧ぷんすか口（予備として保持）", "Original angry", old_angry)]
    for shift in (0, -1, -2):
        shifted = Image.new("RGBA", baseline_pout.size)
        shifted.paste(baseline_pout, (0, shift))
        panels.append((f"見本2のぷんすか口・{abs(shift)}px上", f"Reference pout / dy={shift}", Image.alpha_composite(without, shifted)))
    contact_sheet(panels, registration["faceRect"], folder / "mouth-comparison.jpg")
    report = {"schemaVersion": 1, "reader": "psd-tools", "originalLayersPreserved": original_exact,
              "allowedVisibilityChanges": ["Mouth"], "layerCount": len(after["layers"]), "additionsExact": added_exact,
              "documentExact": document_exact, "expectedVisibleAppearance": visible_expected, "expectedCachedAppearance": cached_expected,
              "changedPixelsOutsideMouth": outside_visible, "changedCachedPixelsOutsideMouth": outside_cached,
              "presets": checks, "before": before, "after": after}
    report["ok"] = bool(original_exact and added_exact and document_exact and len(after["layers"]) == 45 and visible_expected["exact"]
                        and cached_expected["exact"] and outside_visible == outside_cached == 0 and all(check["ok"] for check in checks))
    save(folder / "verification.json", report)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("prepare", "verify"))
    parser.add_argument("--folder", type=Path, required=True)
    args = parser.parse_args()
    (prepare if args.mode == "prepare" else verify)(args.folder)


if __name__ == "__main__":
    main()
