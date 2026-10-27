"""Add source-backed eye layers and independent eye/mouth visibility presets."""
import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from psd_tools import PSDImage

from align_expressions import transform_part
from restore_nose import check_rect
from verify_psd_roundtrip import inspect, digest
from verify_expression_psd import layer_composite, metadata_without_index, pixel_comparison

ORIGINAL_EYES = ["EyeWhiteL", "EyeWhiteR", "EyeL", "EyeR", "EyelashL", "EyelashR"]
EYES = {"normal": ORIGINAL_EYES, "sleep": ["Eye_Sleep_R", "Eye_Sleep_L"], "smile": ["Eye_Smile_R", "Eye_Smile_L"]}
MOUTHS = {"normal": "Mouth", "open": "Mouth_Open", "smile": "Mouth_Smile", "angry": "Mouth_Angry"}
EYE_LABELS = {"normal": "通常の目", "sleep": "眠り目", "smile": "笑い目"}
MOUTH_LABELS = {"normal": "通常口", "open": "開いた口", "smile": "微笑み", "angry": "ぷんすか口"}
NEW_EYES = EYES["sleep"] + EYES["smile"]


def load(file):
    return json.loads(file.read_text(encoding="utf-8"))


def save(file, value):
    file.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def extract_eye(image, rect):
    rect = check_rect(rect, image.size)
    rgb = np.asarray(image.convert("RGB").crop(rect)).copy()
    values = rgb.astype(float)
    # Keep source eyelash/lid colors, removing surrounding skin and pink hair.
    background = np.percentile(values[:, :, 0], 90, axis=1)[:, None]
    alpha = np.uint8(np.clip((background - values[:, :, 0] - 4) / 8, 0, 1) * 255)
    pink_hair = (values[:, :, 2] > values[:, :, 1] + 8) & (values[:, :, 0] > 150)
    alpha[pink_hair] = 0
    if np.count_nonzero(alpha) < 3:
        raise ValueError("The selected eye crop contains no usable line art")
    return Image.fromarray(np.dstack((rgb, alpha)))


def check_similarity(matrix):
    if len(matrix) != 6 or not np.all(np.isfinite(matrix)):
        raise ValueError("Six finite transform coefficients are required")
    a, b, c, d, e, f = matrix
    if abs(a - d) > 1e-7 or abs(b + c) > 1e-7 or a * d - b * c < 1e-6:
        raise ValueError("Eye transforms must preserve aspect ratio")


def presets(mouths=None):
    mouths = mouths or MOUTHS
    result = []
    all_eyes = ORIGINAL_EYES + NEW_EYES
    for eye, shown in EYES.items():
        for mouth, layer in mouths.items():
            visibility = {name: name in shown for name in all_eyes}
            visibility.update({name: name == layer for name in dict.fromkeys([*MOUTHS.values(), *mouths.values()])})
            visibility.update({"Smile_Jaw": False, "Nose": True})
            result.append({"id": f"{eye}-{mouth}", "eyes": eye, "mouth": mouth,
                           "label": f"{EYE_LABELS[eye]}・{MOUTH_LABELS[mouth]}", "visibility": visibility})
    return {"schemaVersion": 1, "characterSide": "L=image-right; R=image-left", "presets": result}


def prepare(folder):
    plan = load(folder / "plan.json")
    before, arrays = inspect(folder / "original-39layers.psd")
    face = next(index for index, layer in enumerate(before["layers"]) if layer["name"] == "Face")
    face_image = Image.fromarray(arrays[face])
    visible = face_image.getchannel("A").getbbox()
    left, top = before["layers"][face]["rect"][:2]
    face_rect = [visible[0] + left, visible[1] + top, visible[2] + left, visible[3] + top]
    (folder / "assets").mkdir()
    (folder / "aligned").mkdir()
    entries = []
    for part in plan["parts"]:
        check_similarity(part["matrix"])
        with Image.open(folder / "references" / part["source"]) as source:
            cropped = extract_eye(source, part["rect"])
            icc = bool(source.info.get("icc_profile"))
        cropped.save(folder / "assets" / f"{part['name']}.png")
        image, method = transform_part(cropped, {"sourceRect": part["rect"], "resolved": {"matrix": part["matrix"]}}, tuple(plan["canvas"]))
        box = image.getchannel("A").getbbox()
        if box is None or not (face_rect[0] <= box[0] < box[2] <= face_rect[2] and face_rect[1] <= box[1] < box[3] <= face_rect[3]):
            raise ValueError(f"{part['name']} is outside the face")
        image.save(folder / "aligned" / f"{part['name']}.png")
        entries.append({**part, "visibleRect": list(box), "sourceRgbPreserved": True,
                        "iccPresent": icc, "method": method, "rgbaSha256": digest(np.asarray(image).tobytes())})
    save(folder / "registration.json", {"schemaVersion": 1, "faceRect": face_rect, "colorConversion": False, "parts": entries})
    save(folder / "expression-presets.json", presets())


def write_preview(folder, psd_name="character-eye-mouth-expressions-43layers.psd", layer_count=43, mouths=None):
    mouths = mouths or MOUTHS
    # A standalone local page uses PNG files, so it also works via file:// without fetch/CORS.
    html = '''<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>目と口の表情プレビュー</title><style>body{font:16px system-ui;background:#edf1f6;color:#20364a;margin:24px auto;max-width:1000px;padding:0 16px}h1{font-size:24px}label{display:inline-block;margin:8px 18px 12px 0}select{font:inherit;padding:8px}img{display:block;width:min(520px,100%);height:auto;margin:12px auto;background:repeating-conic-gradient(#dde3ea 0 25%,#f7f9fb 0 50%) 0/20px 20px;border:1px solid #bcc9d7;border-radius:12px}p{line-height:1.7}.note{font-size:14px}</style>
<h1>目と口の表情プレビュー</h1><p>目と口を別々に選んで、12通りの表情を確認できます。鼻はすべて同じ位置・大きさです。</p>
<label>目 <select id="eyes"><option value="normal">通常の目</option><option value="sleep">眠り目</option><option value="smile">笑い目</option></select></label>
<label>口 <select id="mouth"><option value="normal">通常口</option><option value="open">開いた口</option><option value="smile">微笑み</option><option value="angry">ぷんすか口</option></select></label>
<label><input id="full" type="checkbox">全身を表示</label><img id="preview" src="previews/face-normal-normal.png" alt="目と口を組み合わせた表情">
<p><a href="character-eye-mouth-expressions-43layers.psd" download>43レイヤーPSD</a> ／ <a href="レイヤー切替手順.txt">レイヤー切替手順</a></p>
<p class="note">PSDは通常の目・通常口で開きます。眠り目や笑い目を使うときは、元の白目・瞳・まつげ6枚をまとめて非表示にします。あごは独立した非表示素材として保持しています。</p>
<script>const eyes=document.getElementById('eyes'),mouth=document.getElementById('mouth'),full=document.getElementById('full'),preview=document.getElementById('preview');function draw(){preview.src='previews/'+(full.checked?'':'face-')+eyes.value+'-'+mouth.value+'.png'}[eyes,mouth,full].forEach(control=>control.addEventListener('change',draw));</script></html>'''
    html = html.replace("character-eye-mouth-expressions-43layers.psd", psd_name).replace("43レイヤーPSD", f"{layer_count}レイヤーPSD")
    (folder / "expression-preview.html").write_text(html, encoding="utf-8")
    guide = "目と口の切替手順\n\n鼻と全身はそのまま、目と口を別々に選びます。\n\n"
    guide += "【目】\n通常：EyeWhiteL / EyeWhiteR / EyeL / EyeR / EyelashL / EyelashR を表示。追加の目4枚は非表示。\n"
    guide += "眠り目：元の目6枚と Eye_Smile_L / Eye_Smile_R を非表示。Eye_Sleep_L / Eye_Sleep_R を表示。\n"
    guide += "笑い目：元の目6枚と Eye_Sleep_L / Eye_Sleep_R を非表示。Eye_Smile_L / Eye_Smile_R を表示。\n\n"
    guide += "【口】\n" + " / ".join(f"{name}（{MOUTH_LABELS[mode]}）" for mode, name in mouths.items()) + "から1枚だけ表示。\n\n"
    if mouths != MOUTHS:
        guide += "旧 Mouth と Mouth_Angry は予備素材として非表示で保持しています。\n\n"
    guide += "Nose は表示したままです。Smile_Jaw は非表示のまま独立して保持しています。\n元の目は左右の絵が重複しているため、通常目のレイヤー1枚だけを隠しても片目の切替にはなりません。\n追加目の L は人物の左（画面右）、R は人物の右（画面左）です。\n"
    (folder / "レイヤー切替手順.txt").write_text(guide, encoding="utf-8")


def render_previews(folder, after, arrays, face_rect, default_before, mouths=None):
    mouths = mouths or MOUTHS
    nose_index = next(index for index, layer in enumerate(after["layers"]) if layer["name"] == "Nose")
    nose_support = np.zeros(tuple(reversed(after["canvas"])), dtype=bool)
    nose_array = arrays[nose_index]
    l, t, r, b = after["layers"][nose_index]["rect"]
    nose_support[t:b, l:r] = nose_array[:, :, 3] > 0
    outside_face = np.ones(tuple(reversed(after["canvas"])), dtype=bool)
    outside_face[face_rect[1]:face_rect[3], face_rect[0]:face_rect[2]] = False
    (folder / "previews").mkdir()
    sheet = Image.new("RGB", (960, 810), "#edf1f6")
    draw = ImageDraw.Draw(sheet)
    font_path = Path("C:/Windows/Fonts/meiryo.ttc")
    font = ImageFont.truetype(str(font_path), 14) if font_path.exists() else ImageFont.load_default()
    checks = []
    all_presets = presets(mouths)["presets"]
    for index, preset in enumerate(all_presets):
        image = layer_composite(after, arrays, preset["visibility"])
        values = np.asarray(image)
        changed = np.any(values != np.asarray(default_before), axis=2)
        nose_unchanged = np.array_equal(values[nose_support], np.asarray(default_before)[nose_support])
        outside = int(np.count_nonzero(changed & outside_face))
        visible_eyes = [name for name in ORIGINAL_EYES + NEW_EYES if preset["visibility"][name]]
        visible_mouths = [name for name in dict.fromkeys([*MOUTHS.values(), *mouths.values()]) if preset["visibility"][name]]
        valid = nose_unchanged and outside == 0 and visible_eyes == EYES[preset["eyes"]] and visible_mouths == [mouths[preset["mouth"]]]
        checks.append({"id": preset["id"], "ok": valid, "noseUnchanged": nose_unchanged, "changedPixelsOutsideFace": outside,
                       "visibleEyeLayers": visible_eyes, "visibleMouthLayers": visible_mouths})
        image.save(folder / "previews" / f"{preset['id']}.png")
        l, t, r, b = face_rect
        face = image.crop((l - 12, t - 12, r + 12, b + 12))
        face.save(folder / "previews" / f"face-{preset['id']}.png")
        factor = min(220 / face.width, 240 / face.height)
        face = face.resize((round(face.width * factor), round(face.height * factor)), Image.Resampling.LANCZOS)
        x, y = index % 4 * 240, index // 4 * 270
        sheet.paste(face, (x + (240 - face.width) // 2, y + 27), face)
        draw.text((x + 8, y + 6), preset["label"] if font_path.exists() else preset["id"], font=font, fill="#19334b")
    sheet.save(folder / "contact-sheet.jpg", quality=95)
    return checks


def verify(folder):
    before, old_arrays = inspect(folder / "original-39layers.psd")
    after, arrays = inspect(folder / "candidate.psd")
    originals = [layer for layer in after["layers"] if layer["name"] not in NEW_EYES]
    original_exact = [metadata_without_index(layer) for layer in before["layers"]] == [metadata_without_index(layer) for layer in originals]
    registration = load(folder / "registration.json")
    expected_parts = {part["name"]: part for part in registration["parts"]}
    new_layers = [layer for layer in after["layers"] if layer["name"] in NEW_EYES]
    additions_exact = len(new_layers) == 4 and {layer["name"] for layer in new_layers} == set(NEW_EYES) and all(
        not layer["visible"] and layer["opacity"] == 255 and layer["blendMode"] == "norm"
        and layer["rgbaSha256"] == expected_parts[layer["name"]]["rgbaSha256"] for layer in new_layers)
    document_exact = all(before[key] == after[key] for key in ("canvas", "depth", "colorMode", "icc"))
    default_before = layer_composite(before, old_arrays)
    default_after = layer_composite(after, arrays)
    default_comparison = pixel_comparison(default_before, default_after)
    cached = pixel_comparison(PSDImage.open(folder / "original-39layers.psd").topil(apply_icc=False),
                              PSDImage.open(folder / "candidate.psd").topil(apply_icc=False))
    checks = render_previews(folder, after, arrays, registration["faceRect"], default_before)
    write_preview(folder)
    report = {"schemaVersion": 1, "reader": "psd-tools", "layerCount": len(after["layers"]),
              "original39LayersExact": original_exact, "additionsExact": additions_exact, "documentExact": document_exact,
              "defaultAppearance": default_comparison, "cachedAppearance": cached, "presets": checks,
              "before": before, "after": after, "jawLinked": False}
    report["ok"] = bool(original_exact and additions_exact and document_exact and len(after["layers"]) == 43
                        and default_comparison["exact"] and cached["exact"] and all(check["ok"] for check in checks))
    save(folder / "verification.json", report)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("prepare", "verify"))
    parser.add_argument("--folder", type=Path, required=True)
    args = parser.parse_args()
    (prepare if args.mode == "prepare" else verify)(args.folder)


if __name__ == "__main__":
    main()
