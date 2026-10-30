# 採用モデル: 全身版（character-fullbody-v1）

> 2026-10-30 作成。アプリ表示用の全身モデルを「これで確定」とした記録です。
> 迷ったときに「なぜこのPSDなのか」「何ができて何ができないか」をここだけで判断できます。

## ⚠ 訂正（2026-10-30 追記）: もっと良いモデルがあります

この資料を書いた直後に分かったことです。**`assets/final/psd/character-final.psd`（45層）は
顔だけのモデルではありませんでした。** 全身・腕5分割・脚4分割を持ち、さらに口パーツ5枚と
目表情パーツ4枚まで入っています。画質もこちらが上です。

| 比べた点 | 45層 `character-final.psd` | 34層 `character-fullbody-v1`（本資料） |
| --- | --- | --- |
| 全身（太もも/膝/すね/足 ×左右） | あり | あり |
| 腕（肩/上腕/肘/前腕/手 ×左右） | あり | あり |
| 肘と前腕の重なり | 45.7% | 44.7% |
| 手首（前腕と手）の重なり | 23.6% | 23.5% |
| 口 | 5種（閉じ/半開き/開き/笑み/すぼめ）→ **口パク可** | 1種 18x8 → 口パク不可 |
| 目 | 開き＋閉じ目・笑い目（左右別パーツ） | 開きのみ |
| 前髪 | きれい | **黒い筋が混入している** |
| 実機（Cubism）での確認 | 7モーション確認済み（`docs/motion3.md`） | 未 |

見た目の比較画像: `.still2rig-psd/adopted/model-compare/face-45layers-vs-34layers.png`（顔の拡大）、
`app-size-600px.png`（アプリ表示サイズで3枚並べたもの）、`wave-45layers.png`（45層でバイバイ）。
口パクの詳細は `docs/mouth-lipsync.md`。

**このため、アプリで使うモデルは45層の `character-final.psd` を第一候補にしてください。**
本資料の34層モデルは「45層で問題が出たときの予備」という位置づけに変わります。
以下は、34層モデルを選んだときの記録として残します。

## 採用したもの

| 項目 | 内容 |
| --- | --- |
| 名前 | `character-fullbody-v1` |
| PSD | `.still2rig-psd/adopted/fullbody-v1/character-fullbody-v1.psd` |
| 由来 | ジョブ `pink-sport-1`（1枚絵 630x1513 の See-through local 実行） |
| キャンバス | 1280 x 1280 |
| レイヤー数 | 34 |
| SHA-256 | `39c23c82…`（元ジョブの `output/pink-sport-1.psd` と完全一致） |
| QA | `productionReady=true` / `structuralPass=true` |
| 記録 | `.still2rig-psd/adopted/fullbody-v1/adoption.json` |

腕は **肩 / 上腕 / 肘 / 前腕 / 手** の5分割（左右）、脚は **太もも / 膝 / すね / 足** の4分割（左右）です。

## なぜ全身版を採用したか

1. 用途が「バイバイ」「ぶらぶら」＝**腕を動かすこと**なので、腕が5分割されているモデルが必要。
   バストアップ版（`bustup-b`）は顔はきれいだが**手が写っていない**ため使えない。
2. アプリでの表示が小さい（600px以下）ため、顔の粗さは実害にならない。
   顔は 195px あるので、400px 表示（顔 ≒ 60px）に対して3倍の解像度がある。
3. 顔の分離が崩れている全身版（`PSD-A`、`Face` レイヤーが額だけ）は採用しない。
   同じ全身でも本モデルは `Face` が額からあごまで正しく分離できている。

1280 正方形キャンバスでは「全身」と「使える口」は両立しない（`docs/handoff.md`）。
表情が必要な場面は 45層モデル（`assets/final/psd/character-final.psd`）と役割を分ける、という判断でしたが、
上の訂正のとおり45層モデルは全身も持っているため、この役割分担は不要になりました。

## 「バイバイ」が作れる根拠

腕のパーツは隣り合う部分が **43〜50% 重なっている**（`Shoulder` と `UpperArm` が 49.7%、
`UpperArm` と `Elbow` が 43.5%、`Elbow` と `Forearm` が 44.7%）。
そのため関節で回しても隙間が開かず、分割の継ぎ目が破綻しません。

実際にレイヤーを回転させて確かめた結果（`arm-pose-check.py`、手首の座標は 1280 キャンバス上）:

| 肩 | 肘 | 手首 | 見た目 |
| --- | --- | --- | --- |
| 0° | 0° | (844, 613) | 元の姿勢 |
| -30° | -80° | (932, 235) | 自然。肘が少し外に開く |
| **-40°** | **-60°** | **(953, 210)** | **手が頭の横。バイバイに最適** |
| -50° | -60° | (909, 171) | 上げすぎ。袖の二重線が目立つ |

角度の向きは画像の右腕（レイヤー名 `_L`）を上げるときに負の値です。

**ぶらぶら**は元の姿勢から肩を ±5〜10° 揺らすだけなので、そもそも破綻しません。

## 表示サイズでの確認

`preview-rest.png` / `preview-wave.png` を 600 / 400 / 250px で並べた結果:

- 600px … 顔は十分きれい。袖の境目がうっすら分かる程度
- 400px … 気にならない
- 250px … まったく分からない

アプリの表示が 600px 以下なら、Cubism から書き出すテクスチャは **1024px で十分**です
（アプリのサイズとメモリが軽くなります）。

## できないこと（制約）

- **表情はほとんど作れない**: `Mouth` は 18x8px しかなく、口パターンの差し替えに足りない。
- **ウインクはできない**: 目が左右分割されておらず、`EyeL` と `EyeR` が同じ画素の重複になっている。
  まばたき（両目同時）は可能。必要になったら `split-lr` で左右に分ける。
- **腕は服（`Topwear`）より背面**: 腕を体の前に回す動きは服に隠れる。体の横で振る分には問題ない。
- **肩を50°以上上げると袖が二重に見える**: 服の袖と、回転した肩パーツの袖が重なるため。
  40°以下なら実用上目立たない。
- **膝の曲がりは未検証**（今回の用途外）。

## 再現方法

```sh
# 確定版フォルダを作り直す（コピーのみ。元ファイルは変更しない）
npm run live2d4psd -- export pink-sport-1 \
  --to .still2rig-psd/adopted/fullbody-v1 \
  --psd-name character-fullbody-v1.psd

# 姿勢プレビューを作る（PSDは変更しない）
.still2rig-psd/see-venv/Scripts/python.exe \
  .still2rig-psd/adopted/fullbody-v1/arm-pose-check.py \
  --psd .still2rig-psd/adopted/fullbody-v1/character-fullbody-v1.psd \
  --side L --shoulder -40 --elbow -60 \
  --out .still2rig-psd/adopted/fullbody-v1/preview-wave.png --height 600
```

`adoption.json` に、同梱ファイルすべての SHA-256 と、上の確認結果を記録しています。

## `publish-final` を使っていない理由

`publish-final` は **45層モデル専用**（口パーツ5枚が必須）で、`assets/final/` の記録を
上書きしてしまうため、全身版は `assets/final/` へ公開していません。
全身版は `.still2rig-psd/adopted/fullbody-v1/` を確定版とし、この資料と `adoption.json` を根拠にします。

## 次にやること

1. Cubism（PSD2Live）で肩・肘のパラメータを作る（`docs/arm-rig-evaluation.md`）。
   PSD2Live の起動とトークンの手順は `docs/motion3.md` の「PSD2Live での実機確認」。
2. パラメータができたら `src/motionDefinitions.mjs` に「バイバイ」「ぶらぶら」を追加し、
   `motion build` → `motion validate` → GIF で確認する。
3. 口パクを入れる（素材は45層モデルに揃っている）。手順は `docs/mouth-lipsync.md`。
   `ParamMouthOpenY` を口3枚の入れ替えに繋ぎ直す作業です。
