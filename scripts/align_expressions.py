"""Render reversible expression alignment drafts. Never writes a PSD or input PNG."""
import argparse
import hashlib
import json
import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


def transform_part(image, part, size):
    """Matrix maps original PSD document coordinates into body coordinates."""
    a, b, c, d, e, f = part["resolved"]["matrix"]
    left, top = part["sourceRect"][:2]
    e += a * left + c * top
    f += b * left + d * top
    if all(abs(v - target) < 1e-10 for v, target in zip((a, b, c, d), (1, 0, 0, 1))) and abs(e - round(e)) < 1e-10 and abs(f - round(f)) < 1e-10:
        canvas = Image.new("RGBA", size)
        canvas.paste(image, (round(e), round(f)))
        return canvas, "integer-translation-exact"
    determinant = a * d - b * c
    if not math.isfinite(determinant) or determinant <= 0:
        raise ValueError("Invalid affine transform")
    inverse = (d / determinant, -c / determinant, (c * f - d * e) / determinant,
               -b / determinant, a / determinant, (b * e - a * f) / determinant)
    # Premultiply before resampling to avoid dark fringes at transparent edges.
    transformed = image.convert("RGBa").transform(size, Image.Transform.AFFINE, inverse,
                                                   Image.Resampling.BICUBIC, fillcolor=(0, 0, 0, 0))
    return transformed.convert("RGBA"), "premultiplied-bicubic"


def layer_canvas(root, layer, size):
    canvas = Image.new("RGBA", size)
    with Image.open(root / layer["asset"]) as image:
        canvas.paste(image.convert("RGBA"), tuple(layer["sourceRect"][:2]))
    return canvas


def prepare_reference(root, config):
    size = tuple(config["body"]["canvas"])
    under, over, reference = (Image.new("RGBA", size) for _ in range(3))
    after_mouth = False
    for layer in config["body"]["layers"]:
        if layer["hidden"]:
            continue
        image = layer_canvas(root, layer, size)
        reference = Image.alpha_composite(reference, image)
        if layer["layer"] == "Mouth":
            image.save(root / "normal-mouth.png")
            after_mouth = True
            continue
        if after_mouth:
            over = Image.alpha_composite(over, image)
        else:
            under = Image.alpha_composite(under, image)
    for name, image in (("reference", reference), ("under-mouth", under), ("over-mouth", over)):
        image.save(root / f"{name}.png")


def face_crop(image, rect, border=30):
    left, top, right, bottom = rect
    return image.crop((left - border, top - border, right + border, bottom + border))


def render(root, config, output):
    size = tuple(config["body"]["canvas"])
    (output / "aligned").mkdir(parents=True, exist_ok=False)
    (output / "preview").mkdir()
    aligned, report = {}, {}
    for role, part in config["parts"].items():
        with Image.open(root / part["asset"]) as image:
            image = image.convert("RGBA")
            aligned[role], method = transform_part(image, part, size)
        aligned[role].save(output / "aligned" / f"{role}.png")
        alpha_box = aligned[role].getchannel("A").getbbox()
        # Geometric bounds are pre-clipping; report rather than hide out-of-canvas placement.
        a, b, c, d, e, f = part["resolved"]["matrix"]
        l, t, r, btm = part["contentRect"]
        corners = [(a * x + c * y + e, b * x + d * y + f) for x in (l, r) for y in (t, btm)]
        clipped = any(x < 0 or y < 0 or x > size[0] or y > size[1] for x, y in corners)
        report[role] = {"method": method, "visibleRect": alpha_box,
                        "empty": alpha_box is None, "clipped": clipped,
                        "matrix": part["resolved"]["matrix"],
                        "assetSha256": hashlib.sha256((root / part["asset"]).read_bytes()).hexdigest()}
    with Image.open(root / "under-mouth.png") as image:
        under = image.convert("RGBA")
    with Image.open(root / "over-mouth.png") as image:
        over = image.convert("RGBA")
    with Image.open(root / "reference.png") as image:
        reference = image.convert("RGBA")
    panels = [("原本の通常口", "Original / normal", reference)]
    for mouth in ("normal", "open", "smile", "angry"):
        if mouth == "normal":
            # Normal mouth retains its original z-order; chin sits above Mouth.
            base = under.copy()
            layer = next(layer for layer in config["body"]["layers"] if layer["layer"] == "Mouth")
            base = Image.alpha_composite(base, layer_canvas(root, layer, size))
        else:
            base = under.copy()
        if config["chinEnabled"]:
            base = Image.alpha_composite(base, aligned["chin"])
        if mouth != "normal":
            base = Image.alpha_composite(base, aligned[mouth])
        preview = Image.alpha_composite(base, over)
        preview.save(output / "preview" / f"{mouth}.png")
        titles = {"normal": "通常口", "open": "開いた口", "smile": "笑い口", "angry": "ぷんすか口"}
        panels.append((titles[mouth], mouth, preview))
    panels.append(("あご単体（独立素材）", "chin only (independent)", Image.alpha_composite(Image.alpha_composite(under, aligned["chin"]), over)))
    sheet = Image.new("RGB", (960, 680), "#e9edf2")
    draw = ImageDraw.Draw(sheet)
    font_path = next((p for p in (Path("C:/Windows/Fonts/meiryo.ttc"),
        Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc")) if p.exists()), None)
    font = ImageFont.truetype(str(font_path), 16) if font_path else ImageFont.load_default()
    for index, (title, fallback, image) in enumerate(panels):
        x, y = (index % 3) * 320, (index // 3) * 340
        crop = face_crop(image, config["body"]["faceRect"])
        factor = min(300 / crop.width, 300 / crop.height)
        crop = crop.resize((round(crop.width * factor), round(crop.height * factor)), Image.Resampling.LANCZOS)
        sheet.paste(crop, (x + (320 - crop.width) // 2, y + 30), crop)
        draw.text((x + 10, y + 8), title if font_path else fallback, font=font, fill="#15283c")
    sheet.save(output / "contact-sheet.jpg", quality=95)
    manifest = {"schemaVersion": 1, "revision": config["revision"], "status": "draft",
                "psdExported": False, "colorConversion": False, "chinEnabled": config["chinEnabled"],
                "parts": report, "notes": ["Initial placement is a heuristic, not landmark registration.",
                "Transformed derivatives resample pixels; raw assets and PSD copies remain unchanged.",
                "No shared document coordinates are assumed across expression PSDs."]}
    (output / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--session", type=Path, required=True)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--prepare", action="store_true")
    args = parser.parse_args()
    config = json.loads(args.config.read_text(encoding="utf-8"))
    if args.prepare:
        prepare_reference(args.session, config)
    render(args.session, config, args.output)


if __name__ == "__main__":
    main()
