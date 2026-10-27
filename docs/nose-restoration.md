# 参照画像から鼻だけを復元

3枚の参照画像は鼻の形・位置の見本として扱う。目・口の表情差分は変更しない。
検証済みの38レイヤーPSDへ、表示状態の `Nose` を1枚だけ追加して39レイヤー版を新規出力する。
元34レイヤー、追加口3種類、非表示の `Smile_Jaw` は画素・座標・表示状態・相対順序を保持する。

```powershell
npm run live2d4psd -- restore-nose SESSION --from-export EXPORT --references-dir 参照PNGフォルダ --plan 設定JSON
```

設定JSONと実素材はGit管理外の `.still2rig-psd/` に保管する。JSONには次を指定する。

- `references`：参照PNGのファイル名（最大3枚）、`source`：鼻の抽出元。
- `sourceNoseRect`：抽出元画像で鼻だけを含む矩形 `[left, top, right, bottom]`。
- `sourceEyeRect`, `targetEyeRect`：左右の緑の瞳を検出する範囲。瞳は座標の基準にだけ使い、変更しない。
- または `sourceEyeAnchors`, `targetEyeAnchors`：左右2点の座標を明示する。
- `referenceFaceRects`：各参照PNGの比較用の顔矩形。

左右の瞳の位置を基準に、アスペクト比を維持した拡縮・回転・移動を求める。
鼻の周囲の肌色は境界列から推定し、色の差で鼻の線を透過抽出する。元のRGB値はそのまま保持し、
抽出アルファだけを作る。変換後の派生PNGはPillowで乗算済みアルファによる補間を行う。
ICC変換、AI生成、鼻の描き足しは行わない。位置・サイズは比較画像を目視して評価する。

結果は `.still2rig-psd/alignments/<session-id>/nose-restoration/<run-id>/` に保存する。

- `character-expressions-39layers-with-nose.psd`：検証合格時の完成PSD。
- `references/`、`original-38layers.psd`：入力のバイトコピー。
- `plan.json`、`registration.json`：抽出範囲・基準点・変換行列・補間方法・可視範囲。
- `nose-source.png`、`nose-aligned.png`：抽出元の透過鼻と配置済みの透過鼻。
- `before.png`、`after.png`、`contact-sheet.jpg`：追加前後と参照3枚の比較。
- `manifest.json`、`verification.json`：入力・出力のハッシュと独立読取による検証結果。

元PSDの統合表示データを生チャンネルへ展開し、鼻が触れる不透明な顔の領域だけを更新する。
それ以外のチャンネル値は保持し、半透明輪郭を再マット化して色が変わることを避ける。
鼻が元の半透明画素へ触れる場合は停止する。失敗時は完成名のPSDを作成しない。

`ag-psd` と `psd-tools` で、次を確認する。

- 元38レイヤーのRGBA（透明画素のRGBを含む）・座標・表示状態・不透明度・合成方式・相対順序が完全一致。
- 合計39レイヤーで `Nose` が一意かつ表示状態。配置済み鼻PNGのRGBAが一致。
- 表示レイヤー合成と統合表示画像の両方で、鼻の領域外の変更画素数が0。
- 鼻の領域内では期待した重ね合わせと一致し、実際の表示にも変更がある。
- ICC・色モード・深度・キャンバスを維持し、原本と参照PNGのハッシュが一致。

既存の38レイヤーPSD出力や位置合わせ画面の動作は変更しない。
