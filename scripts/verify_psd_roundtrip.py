"""Independent PSD round-trip checks. No compositing, ICC conversion or cleanup."""
import argparse
import hashlib
import json
from importlib.metadata import version
from pathlib import Path

import numpy as np
from psd_tools import PSDImage
from psd_tools.constants import Resource


def digest(data):
    return hashlib.sha256(data).hexdigest()


def inspect(file):
    psd = PSDImage.open(file)
    profile = psd.image_resources.get_data(Resource.ICC_PROFILE)
    layers, arrays = [], []
    for index, layer in enumerate(psd.descendants()):
        image = layer.topil(apply_icc=False)
        array = np.asarray(image.convert("RGBA")) if image is not None else None
        layers.append({"index": index, "name": layer.name, "rect": list(layer.bbox),
                       "visible": layer.visible, "opacity": layer.opacity,
                       "blendMode": layer.blend_mode.value.decode("ascii"),
                       "shape": list(array.shape) if array is not None else None,
                       "rgbaSha256": digest(array.tobytes()) if array is not None else None})
        arrays.append(array)
    snapshot = {"canvas": list(psd.size), "depth": psd.depth, "colorMode": int(psd.color_mode),
                "icc": {"present": profile is not None, "bytes": len(profile) if profile is not None else 0,
                        "sha256": digest(profile) if profile is not None else None}, "layers": layers}
    return snapshot, arrays


def duplicate_pairs(snapshot, arrays):
    pairs = []
    names = [layer["name"] for layer in snapshot["layers"]]
    for left, right in (("EarL", "EarR"), ("EyeWhiteL", "EyeWhiteR"), ("EyeL", "EyeR"),
                        ("EyelashL", "EyelashR"), ("EyebrowL", "EyebrowR")):
        if left not in names or right not in names:
            continue
        li, ri = names.index(left), names.index(right)
        l, r = snapshot["layers"][li], snapshot["layers"][ri]
        identical = l["rect"] == r["rect"] and l["rgbaSha256"] == r["rgbaSha256"]
        alpha = arrays[li][:, :, 3]
        mid = snapshot["canvas"][0] / 2 - l["rect"][0]
        columns = np.arange(alpha.shape[1])
        halves = [int(np.count_nonzero(alpha[:, columns < mid])), int(np.count_nonzero(alpha[:, columns >= mid]))]
        partial = int(np.count_nonzero((alpha > 0) & (alpha < 255)))
        pairs.append({"layers": [left, right], "indices": [li, ri], "identicalRgbaAndRect": identical,
                      "rect": l["rect"], "rgbaSha256": l["rgbaSha256"], "visiblePixelsByCanvasHalf": halves,
                      "partialAlphaPixelsPerLayer": partial, "action": "preserved-without-repair", "indexBase": 0,
                      "impact": ["Identical bilateral art cannot be moved as independent left/right parts without separation.",
                                 "Drawing duplicate translucent pixels twice increases opacity; opaque duplicates may appear unchanged."]})
    return pairs


def compare(source, output):
    before, source_arrays = inspect(source)
    after, output_arrays = inspect(output)
    changes = []
    for index, (old, new) in enumerate(zip(source_arrays, output_arrays)):
        if old is None or new is None or old.shape != new.shape:
            continue
        mask = np.any(old != new, axis=2)
        if np.any(mask):
            changes.append({"index": index, "name": before["layers"][index]["name"],
                            "changedPixels": int(np.count_nonzero(mask)),
                            "changedOriginallyVisiblePixels": int(np.count_nonzero(mask & (old[:, :, 3] > 0))),
                            "changedOriginallyTransparentPixels": int(np.count_nonzero(mask & (old[:, :, 3] == 0)))})
    return {"schemaVersion": 1, "reader": f"psd-tools {version('psd-tools')}", "applyIcc": False,
            "ok": before == after, "before": before, "after": after, "pixelChanges": changes,
            "duplicatePairs": duplicate_pairs(before, source_arrays),
            "scope": "Layer RGBA including alpha-zero RGB, geometry, visibility, opacity, blend mode, order, document size/depth/mode and ICC bytes. Other PSD metadata is not certified."}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    report = compare(args.source, args.output)
    args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
