# 目と口を独立したレイヤーで切り替える

ノーマル口の見本指定と、ぷんすか口を少し上げる調整は、[見本に合わせた口の調整](mouth-reference-adjustment.md)を参照。

承認済みの鼻付き39レイヤーPSDを基準とし、眠り目・笑い目を左右2枚ずつ追加する。
元の目・眉・耳の重複は修正せず、既存39レイヤーのRGBA・座標・表示状態・相対順序を保持する。
完成PSDは43レイヤー。追加の目4枚は初期非表示とし、通常の目・通常口で開く。

| 分類 | 選べる状態 | 使用レイヤー |
| --- | --- | --- |
| 目 | 通常 | `EyeWhiteL/R`, `EyeL/R`, `EyelashL/R` の6枚 |
| 目 | 眠り目 | `Eye_Sleep_L/R` の2枚 |
| 目 | 笑い目 | `Eye_Smile_L/R` の2枚 |
| 口 | 通常 | `Mouth` |
| 口 | 開き | `Mouth_Open` |
| 口 | 微笑み | `Mouth_Smile` |
| 口 | ぷんすか | `Mouth_Angry` |

目3種類×口4種類を別々に選べる12通りの表示設定を保存する。
`Nose` は常に表示し、`Smile_Jaw` は独立した非表示素材のままとする。自動連動しない。
追加目の L/R は人物視点（L=画面右、R=画面左）。

## 生成

```powershell
npm run live2d4psd -- expression-variants SESSION --from-nose NOSE_RUN --references-dir 参照PNGフォルダ --plan 設定JSON
```

設定JSONの `parts` には上記追加目4名称、参照PNG名 `source`、切出し矩形 `rect`、均等拡縮・回転・移動を表す
変換行列 `matrix=[a,b,c,d,e,f]` を指定する。変形で縦横比が変わる行列は拒否する。
実素材の座標や参照画像はGit管理外の `.still2rig-psd/` に置く。

既存のPillow・NumPyを使い、参照PNGの目の線と陰影を透過抽出する。
元のRGBは保持し、周辺の肌・ピンクの髪は抽出アルファから除外する。
変換するのは追加目の派生PNGだけ。ICC変換やAIによる目の生成は行わない。
実素材では髪の共通部分を基準に位置合わせを調べ、保存した変換を使った比較画像を目視する。

## 成果物

`.still2rig-psd/alignments/<session-id>/expression-sets/<run-id>/` に保存する。

- `character-eye-mouth-expressions-43layers.psd`：初期表示を保持したマスターPSD。
- `expression-preview.html`：目・口の独立選択と顔拡大・全身の切替。ローカルファイルとして開ける。
- `contact-sheet.jpg`：12通りの表情一覧。
- `previews/`：出力PSDを再読込して生成した12通りの全身・顔PNG。
- `expression-presets.json`：各表情で表示・非表示にするレイヤー名。
- `レイヤー切替手順.txt`：PSD上での具体的な切替操作。
- `registration.json`：参照素材・切出し範囲・変換・可視範囲・RGBAハッシュ。
- `manifest.json`, `verification.json`：入力・出力ハッシュと再読込検証結果。
- `original-39layers.psd`, `references/`：入力のバイトコピー。

既存の39レイヤー版や過去の出力を上書きしない。失敗時は完成名のPSDを作成しない。

## PSDで切り替えるとき

眠り目・笑い目では、元の白目・瞳・まつげ6枚をまとめて非表示にしてから、選んだ追加目2枚だけを表示する。
追加目を単純に重ねると、元の開いた目と二重になる。
口は4枚から常に1枚だけを表示する。目と口の選択に連動はない。

元の左右目レイヤーは両側の絵を含む重複素材のため、通常目1枚を隠すだけでは片目を閉じる操作にならない。
今回の表示設定は両目の切替を対象とし、ウインクやCubismの連続したまばたき・口パクのリギングは含まない。

## 検証

- `ag-psd` と `psd-tools` で43レイヤーを再読込する。
- 元39レイヤーのRGBA（透明画素のRGBを含む）、座標・寸法、表示状態、不透明度、合成方式、相対順序が一致する。
- 新規4レイヤーのRGBAは配置済みPNGと一致し、すべて初期非表示。
- 初期表示のレイヤー再合成・統合表示画像の両方で変更画素数0。
- 12通りすべてで目の二重選択を防ぎ、口は1枚、鼻は元のまま、顔以外の変更画素数0。
- 元PSDと参照PNGのハッシュ、ICC・色モード・深度・キャンバスが一致する。

```powershell
npm run check
node webui/scripts/run-expression-preview-qa.mjs 生成したexpression-preview.html
```
