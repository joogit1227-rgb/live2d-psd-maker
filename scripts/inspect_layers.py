#!/usr/bin/env python3
"""Normalize layer sources into cleaned full-canvas PNG layers with a manifest.

Input sources:
  see-through: raw See-through output root (rglob locates the semantic layer dir)
  psd:         a PSD file (requires psd-tools, available in the project venv)
  png:         a directory of full-canvas PNG layers

Output:
  output-dir:    cleaned full-canvas PNG layers
  report:        layer-inspection.json (geometry + source manifest)
  contact-sheet: thumbnail contact sheet
  layers.json:   normalized layer manifest next to the output directory
"""

from __future__ import annotations

import argparse
import json
import math
import tempfile
from collections import deque
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

try:
    from psd_tools import PSDImage
except ImportError:  # pragma: no cover - venv-only dependency
    PSDImage = None


OPTIONAL_DROP = {"bottomwear.png", "handwear.png", "earwear.png", "headwear.png"}
# 口・目の差し替え可能レイヤー。mouth.png は口の基本（閉じ口）で、See-through が
# 空のまま生成してしまうケース（口 empty）の修復に必須。mouth_open / mouth_close /
# eye_close は表情（アニメーション）用レイヤー。--expressions はこれらを一括で差し替える。
EXPRESSION_FILES = {"mouth.png", "mouth_open.png", "mouth_close.png", "eye_close.png"}


def locate_layer_dir(root: Path) -> Path:
    candidates = []
    for face in root.rglob("face.png"):
        parent = face.parent
        score = sum((parent / name).is_file() for name in ("face.png", "eyewhite.png", "irides.png", "mouth.png"))
        if score >= 3:
            candidates.append((score, len(parent.parts), parent))
    if not candidates:
        raise FileNotFoundError("could not locate a See-through layer directory")
    candidates.sort(key=lambda item: (-item[0], item[1], item[2].as_posix()))
    return candidates[0][2]


def safe_layer_name(name: str) -> str:
    safe = "".join(ch if ch.isalnum() or ch in " ._-" else "_" for ch in name).strip(" .")
    return safe or "layer"


def collect_see_through_sources(root: Path) -> tuple[dict[str, Path], str]:
    layer_dir = locate_layer_dir(root)
    return {path.name: path for path in layer_dir.glob("*.png")}, "see-through"


def collect_png_sources(layer_dir: Path) -> tuple[dict[str, Path], str]:
    if not layer_dir.is_dir():
        raise FileNotFoundError(layer_dir)
    sources = {path.name: path for path in layer_dir.glob("*.png")}
    if not sources:
        raise ValueError(f"no PNG layers found in {layer_dir}")
    return sources, "png-layers"


def collect_psd_sources(psd_file: Path) -> tuple[dict[str, Path], str, tempfile.TemporaryDirectory]:
    # PSD の各レイヤーを「フルキャンバス RGBA」へラスタライズして取り出す。
    # 後続の全工程（clean_alpha / buildPsd / QA）はフルキャンバス画像を前提とするため、
    # ここでレイヤーの座標（offset）をキャンバス位置へ焼き込む。
    if PSDImage is None:
        raise RuntimeError("Importing a PSD requires psd-tools. Run this command with the project venv python.")
    if not psd_file.is_file():
        raise FileNotFoundError(psd_file)
    psd = PSDImage.open(psd_file)
    temp = tempfile.TemporaryDirectory(prefix="still2rig-psd-layers-")
    temp_dir = Path(temp.name)
    sources = {}
    for layer in psd:
        if not getattr(layer, "visible", True) or not layer.name:
            continue
        image = layer.composite()
        x, y = layer.offset
        canvas = Image.new("RGBA", (psd.width, psd.height), (0, 0, 0, 0))
        canvas.paste(image, (x, y), image)
        name = safe_layer_name(layer.name) + ".png"
        canvas.save(temp_dir / name, optimize=True)
        sources[name] = temp_dir / name
    if not sources:
        raise ValueError(f"No visible layers found in {psd_file.name}")
    return sources, "psd", temp


def clean_alpha(image: Image.Image, threshold: int, min_pixels: int) -> tuple[Image.Image, int]:
    # アルファ閾値以下のピクセルを「接続成分（連結ピクセル）単位」で除去する。
    # 単純な点ノイズだけでなく、小さなゴミの固まりも消せる。最後に MaxFilter(7) で
    # マスクを膨張させ、アンチエイリアス端の半透明ピクセルを保持したままにする。
    rgba = image.convert("RGBA")
    width, height = rgba.size
    alpha = rgba.getchannel("A").tobytes()
    seen = bytearray(width * height)
    keep = bytearray(width * height)
    for start in range(width * height):
        if seen[start] or alpha[start] <= threshold:
            continue
        queue = deque([start])
        seen[start] = 1
        component = []
        while queue:
            position = queue.popleft()
            component.append(position)
            x = position % width
            for neighbor in (position - 1, position + 1, position - width, position + width):
                if neighbor < 0 or neighbor >= width * height or seen[neighbor]:
                    continue
                if abs(neighbor % width - x) > 1:
                    continue
                if alpha[neighbor] > threshold:
                    seen[neighbor] = 1
                    queue.append(neighbor)
        if len(component) >= min_pixels:
            for position in component:
                keep[position] = 255
    mask = Image.frombytes("L", (width, height), bytes(keep)).filter(ImageFilter.MaxFilter(7))
    cleaned_alpha = Image.composite(rgba.getchannel("A"), Image.new("L", rgba.size, 0), mask)
    rgba.putalpha(cleaned_alpha)
    meaningful = sum(value > threshold for value in cleaned_alpha.tobytes())
    return rgba, meaningful


def geometry(image: Image.Image, threshold: int) -> dict:
    alpha = image.convert("RGBA").getchannel("A")
    bbox = alpha.point(lambda value: 255 if value > threshold else 0).getbbox()
    if bbox is None:
        return {"bbox": None, "centroid": None, "visiblePixels": 0}
    pixels = alpha.load()
    sx = sy = weight = 0.0
    visible = 0
    for y in range(bbox[1], bbox[3]):
        for x in range(bbox[0], bbox[2]):
            value = pixels[x, y]
            if value <= threshold:
                continue
            visible += 1
            sx += x * value
            sy += y * value
            weight += value
    return {
        "bbox": list(bbox),
        "centroid": {"x": round(sx / weight, 4), "y": round(sy / weight, 4)},
        "visiblePixels": visible,
    }


def make_contact_sheet(files: list[Path], destination: Path) -> None:
    cell = 220
    label = 30
    columns = 4
    rows = max(1, math.ceil(len(files) / columns))
    sheet = Image.new("RGB", (columns * cell, rows * (cell + label)), "white")
    draw = ImageDraw.Draw(sheet)
    checker = Image.new("RGB", (cell, cell), "white")
    checker_draw = ImageDraw.Draw(checker)
    for y in range(0, cell, 16):
        for x in range(0, cell, 16):
            if (x // 16 + y // 16) % 2:
                checker_draw.rectangle((x, y, x + 15, y + 15), fill=(226, 229, 235))
    for index, path in enumerate(files):
        image = Image.open(path).convert("RGBA")
        image.thumbnail((cell, cell), Image.Resampling.LANCZOS)
        tile = checker.copy().convert("RGBA")
        tile.alpha_composite(image, ((cell - image.width) // 2, (cell - image.height) // 2))
        ox = (index % columns) * cell
        oy = (index // columns) * (cell + label)
        sheet.paste(tile.convert("RGB"), (ox, oy))
        draw.text((ox + 5, oy + cell + 8), path.name[:32], fill="black")
    destination.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(destination, quality=90, optimize=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input-type", choices=["see-through", "psd", "png"], required=True,
                        help="see-through raw root, PSD file, or PNG layer directory")
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--contact-sheet", type=Path, required=True)
    parser.add_argument("--expressions", type=Path)
    parser.add_argument("--layer-overrides", type=Path)
    parser.add_argument("--alpha-threshold", type=int, default=16)
    parser.add_argument("--minimum-component-pixels", type=int, default=40)
    parser.add_argument("--drop-optional-below", type=int, default=1000)
    args = parser.parse_args()

    temp = None
    try:
        if args.input_type == "psd":
            sources, source_tag, temp = collect_psd_sources(args.input)
        elif args.input_type == "png":
            sources, source_tag = collect_png_sources(args.input)
        else:
            sources, source_tag = collect_see_through_sources(args.input)

        args.output_dir.mkdir(parents=True, exist_ok=True)
        expression_names = []
        override_names = []
        # 差し替え・表情レイヤーは、取り込み済みレイヤーと同名であること（差し替え対象が
        # 存在すること）を必須とし、後段のサイズ検証（image.size != canvas）で
        # フルキャンバスであることも保証する。
        if args.layer_overrides:
            if not args.layer_overrides.is_dir():
                raise FileNotFoundError(args.layer_overrides)
            for candidate in sorted(args.layer_overrides.glob("*.png")):
                if candidate.name not in sources:
                    raise ValueError(f"layer override does not match an imported layer: {candidate.name}")
                if candidate.name in EXPRESSION_FILES:
                    raise ValueError(f"use --expressions for expression layer: {candidate.name}")
                sources[candidate.name] = candidate
                override_names.append(candidate.name)
        if args.expressions:
            if not args.expressions.is_dir():
                raise FileNotFoundError(args.expressions)
            for name in sorted(EXPRESSION_FILES):
                candidate = args.expressions / name
                if candidate.is_file():
                    sources[name] = candidate
                    expression_names.append(name)

        canvas = None
        rows = []
        for name, source in sorted(sources.items()):
            image = Image.open(source).convert("RGBA")
            if canvas is None:
                canvas = image.size
            if image.size != canvas:
                raise ValueError(f"layer dimensions differ: {name}={image.size}, expected={canvas}")
            cleaned, meaningful = clean_alpha(image, args.alpha_threshold, args.minimum_component_pixels)
            dropped = name in OPTIONAL_DROP and meaningful < args.drop_optional_below
            target = args.output_dir / name
            if not dropped:
                cleaned.save(target, optimize=True)
            row = {"name": name, **geometry(cleaned, args.alpha_threshold), "dropped": dropped}
            rows.append(row)

        written = sorted(path for path in args.output_dir.glob("*.png") if path.is_file())
        make_contact_sheet(written, args.contact_sheet)
        report = {
            "schemaVersion": 1,
            "source": source_tag,
            "canvas": list(canvas or (0, 0)),
            "layers": rows,
            "expressionFiles": expression_names,
            "layerOverrides": override_names,
            "counts": {"source": len(sources), "written": len(written), "dropped": sum(row["dropped"] for row in rows)},
        }
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

        manifest = {
            "schemaVersion": 1,
            "source": source_tag,
            "canvas": list(canvas or (0, 0)),
            "layers": [
                {"name": row["name"], "dropped": row["dropped"]}
                for row in sorted(rows, key=lambda row: row["name"])
            ],
        }
        (args.output_dir.parent / "layers.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

        print(json.dumps(report))
    finally:
        if temp is not None:
            temp.cleanup()


if __name__ == "__main__":
    main()
