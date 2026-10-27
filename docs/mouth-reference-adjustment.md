# 見本のノーマル口と、鼻に少し近いぷんすか口

通常口・微笑み口の線を描き足す補修は、[口の線の補修](mouth-line-repair.md)を参照。

ユーザー指定の `mouse_normal.png` を通常口、`mouse_punsuka_2.png` をぷんすか口の見本として使う。
元43レイヤーPSDは上書きせず、新しい2レイヤーを追加した45レイヤー版を出力する。

- `Mouth_Normal`：見本1の閉じた通常口。初期表示する。
- `Mouth_Punsuka`：見本2に合わせたぷんすか口。保存した手動値だけ上へ移動し、初期非表示とする。
- 元の `Mouth` と `Mouth_Angry` は画素・座標を変えず、非表示の予備素材として保持する。
- 鼻・目・全身、開いた口・微笑み・あごパッチは変更しない。旧 `Mouth` の表示状態だけを表示から非表示へ切り替える。

```powershell
npm run live2d4psd -- revise-mouths SESSION --from-set SET --references-dir 参照PNGフォルダ --plan 設定JSON
```

設定JSONの `parts` には、新規レイヤー名、参照PNG `source`、切出し矩形 `rect` を指定する。
左右の瞳を基準とする `sourceEyeRect` / `targetEyeRect`、または明示した `sourceEyeAnchors` / `targetEyeAnchors` で
アスペクト比を保つ変換を求め、`adjustment.dx/dy` を全身PSDのピクセル単位で加算する。
手動移動量は±10px以内とし、無効な値・空の口・顔の外へ出た口は拒否する。
見本2に合わせた配置から2px上げる場合は `adjustment.dy=-2`。

目・口の12通りの切替は継続する。通常口は `Mouth_Normal`、ぷんすか口は `Mouth_Punsuka` を選び、
予備の `Mouth` と `Mouth_Angry` はすべての切替で非表示にする。`Nose` は表示、`Smile_Jaw` は独立した非表示のまま。

結果は `.still2rig-psd/alignments/<session-id>/mouth-adjustments/<run-id>/` に保存する。

- `character-eye-mouth-expressions-45layers.psd`：検証合格後の新規PSD。
- `mouth-comparison.jpg`：旧口と新ノーマル口、見本2のぷんすか口の0・1・2px上を並べた比較。
- `contact-sheet.jpg`, `expression-preview.html`, `previews/`：12通りの表情確認。
- `registration.json`：瞳の基準点、元の変換行列、手動移動値、最終行列、可視範囲。
- `original-43layers.psd`, `references/`：原本のバイトコピー。
- `manifest.json`, `verification.json`：ハッシュ・保持条件・独立した再読込検証。

参照画像の肌色は透過アルファから除去し、元RGBは維持する。派生素材だけを変換し、ICC変換やAI生成は行わない。
統合表示画像は元の生チャンネルを引き継ぎ、変更が必要な不透明の口領域だけを更新する。

元43レイヤーのRGBA・座標・不透明度・合成・相対順序を照合し、表示変更は旧 `Mouth` のみ許可する。
元の口と新しい通常口が占める領域の外では、レイヤー合成・統合表示の両方で変更画素数0を必須とする。
12通りで鼻と顔以外の画素を保持し、口が1枚だけ選択されることも確認する。

テストは `npm run check`。ブラウザ確認は
`node webui/scripts/run-expression-preview-qa.mjs 生成したexpression-preview.html`。
