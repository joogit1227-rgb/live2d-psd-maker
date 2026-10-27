"""Independently verify original layers, hidden expression layers and default appearance."""
import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from psd_tools import PSDImage

from verify_psd_roundtrip import digest, inspect


def layer_composite(snapshot, arrays, visibility=None):
    canvas = Image.new("RGBA", tuple(snapshot["canvas"]))
    for layer, array in zip(snapshot["layers"], arrays):
        visible = visibility.get(layer["name"], layer["visible"]) if visibility else layer["visible"]
        if not visible or array is None:
            continue
        if layer["blendMode"] != "norm":
            raise ValueError("Unsupported blend mode for appearance verification")
        image = Image.fromarray(array)
        if layer["opacity"] != 255:
            image.putalpha(image.getchannel("A").point(lambda value: round(value * layer["opacity"] / 255)))
        placed = Image.new("RGBA", canvas.size)
        placed.paste(image, tuple(layer["rect"][:2]))
        canvas = Image.alpha_composite(canvas, placed)
    return canvas


def pixel_comparison(before, after):
    old, new = np.asarray(before.convert("RGBA")), np.asarray(after.convert("RGBA"))
    if old.shape != new.shape:
        return {"exact": False, "shapeChanged": True}
    changes = np.any(old != new, axis=2)
    return {"exact": not np.any(changes).item(), "changedPixels": int(np.count_nonzero(changes)),
            "beforeSha256": digest(old.tobytes()), "afterSha256": digest(new.tobytes())}


def metadata_without_index(layer):
    return {key: value for key, value in layer.items() if key != "index"}


def contact_sheet(panels, face_rect, output):
    sheet = Image.new("RGB", (960, 680), "#e9edf2")
    draw = ImageDraw.Draw(sheet)
    font_path = next((p for p in (Path("C:/Windows/Fonts/meiryo.ttc"),
                     Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc")) if p.exists()), None)
    font = ImageFont.truetype(str(font_path), 15) if font_path else ImageFont.load_default()
    left, top, right, bottom = face_rect
    for index, (title, fallback, image) in enumerate(panels):
        x, y = (index % 3) * 320, (index // 3) * 340
        crop = image.crop((left - 30, top - 30, right + 30, bottom + 30))
        factor = min(300 / crop.width, 300 / crop.height)
        crop = crop.resize((round(crop.width * factor), round(crop.height * factor)), Image.Resampling.LANCZOS)
        sheet.paste(crop, (x + (320 - crop.width) // 2, y + 30), crop)
        draw.text((x + 10, y + 8), title if font_path else fallback, font=font, fill="#15283c")
    sheet.save(output, quality=95)


def verify(source, output, manifest, report_file):
    before, source_arrays = inspect(source)
    after, output_arrays = inspect(output)
    additions = {entry["name"]: entry for entry in manifest["additions"]}
    original_entries = [layer for layer in after["layers"] if layer["name"] not in additions]
    original_exact = [metadata_without_index(layer) for layer in before["layers"]] == [metadata_without_index(layer) for layer in original_entries]
    new_layers = [layer for layer in after["layers"] if layer["name"] in additions]
    additions_exact = len(new_layers) == 4 and {layer["name"] for layer in new_layers} == set(additions) and all(
        layer["visible"] is False and layer["opacity"] == 255 and layer["blendMode"] == "norm"
        and layer["rect"] == [0, 0, *before["canvas"]]
        and layer["rgbaSha256"] == additions[layer["name"]]["rgbaSha256"] for layer in new_layers)
    document_exact = all(before[key] == after[key] for key in ("canvas", "depth", "colorMode", "icc"))
    before_image = layer_composite(before, source_arrays)
    after_image = layer_composite(after, output_arrays)
    appearance = pixel_comparison(before_image, after_image)
    before_image.save(report_file.parent / "original-visible.png")
    after_image.save(report_file.parent / "output-visible.png")
    cached_before = PSDImage.open(source).topil(apply_icc=False).convert("RGBA")
    cached_after = PSDImage.open(output).topil(apply_icc=False).convert("RGBA")
    cached = pixel_comparison(cached_before, cached_after)
    cached_before.save(report_file.parent / "original-cached.png")
    cached_after.save(report_file.parent / "output-cached.png")
    panels = [("元34レイヤー", "Original", before_image), ("38レイヤー・初期表示", "Export / default", after_image)]
    titles = {"Mouth_Open": "開いた口", "Mouth_Smile": "笑い口", "Mouth_Angry": "ぷんすか口", "Smile_Jaw": "あご単体・用途未確認"}
    for name in ("Mouth_Open", "Mouth_Smile", "Mouth_Angry", "Smile_Jaw"):
        switches = {key: key == name for key in additions}
        switches["Mouth"] = False
        preview = layer_composite(after, output_arrays, switches)
        preview.save(report_file.parent / f"preview-{name}.png")
        panels.append((titles[name], name, preview))
    alignment = json.loads((report_file.parent / "alignment.json").read_text(encoding="utf-8"))
    contact_sheet(panels, alignment["body"]["faceRect"], report_file.parent / "contact-sheet.jpg")
    report = {"schemaVersion": 1, "reader": "psd-tools", "applyIcc": False,
              "originalLayersExact": original_exact, "additionsExact": additions_exact,
              "documentExact": document_exact, "layerCount": len(after["layers"]),
              "expectedLayerCount": manifest["expectedLayerCount"], "defaultAppearance": appearance,
              "cachedAppearance": cached, "before": before, "after": after,
              "jawInitiallyHidden": all(not layer["visible"] for layer in new_layers if layer["name"] == "Smile_Jaw"),
              "jawAutomaticallyLinked": False}
    report["ok"] = original_exact and additions_exact and document_exact and appearance["exact"] and cached["exact"] and len(after["layers"]) == manifest["expectedLayerCount"]
    report_file.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser()
    for name in ("source", "output", "manifest", "report"):
        parser.add_argument(f"--{name}", type=Path, required=True)
    args = parser.parse_args()
    verify(args.source, args.output, json.loads(args.manifest.read_text(encoding="utf-8")), args.report)


if __name__ == "__main__":
    main()
