# 通常口・微笑み口の薄い線をつなぐ

ユーザーの描き足し依頼に基づき、`Mouth_Normal` と `Mouth_Smile` の線を補修する。
画像編集ツールで作った透明な描き足し素材を使い、口以外を再生成しない。
元45レイヤーPSDは保持し、新しい45レイヤーPSDへ対象2枚の画素だけを反映する。

```powershell
npm run live2d4psd -- repair-mouth-lines SESSION --from-revision REVISION --assets-dir 透明な補修PNGのフォルダ
```

素材フォルダには `Mouth_Normal.png` と `Mouth_Smile.png` を置く。実際の生成指示は `prompts.json` に保存できる。
素材は実際の透過情報を持つ口の線だけとし、不透明な背景や空の画像は拒否する。
ツールによる描き足しは、この依頼で明示された口線の補修に限定する。

口の元の可視矩形へ合わせて派生素材を縮小し、矩形の外のRGBAは透明画素のRGBも含めて保持する。
位置・幅・高さ・レイヤー順・表示状態は変更しない。通常口を初期表示し、微笑み口は初期非表示のままとする。
色変換は行わず、新しい色は口線の描き足し範囲だけに限定する。
ぷんすか口の2px上げた配置、鼻、目、全身、予備の旧口、あご素材はそのまま保持する。

結果は `.still2rig-psd/alignments/<session-id>/mouth-line-repairs/<run-id>/` に保存する。

- `character-eye-mouth-expressions-45layers-mouth-lines-repaired.psd`：補修後の新規PSD。
- `mouth-lines-comparison.jpg`：通常口・微笑み口の補修前後。
- `contact-sheet.jpg`, `expression-preview.html`, `previews/`：12通りの表情確認。
- `paint/`, `generation-prompts.json`：透明な描き足し素材と生成指示。
- `repairs.json`：元と補修後の範囲、線の濃さ、途切れの確認結果。
- `original-45layers.psd`：元PSDのバイトコピー。
- `manifest.json`, `verification.json`：ハッシュ・保持条件・独立した再読込検証。

`ag-psd` と `psd-tools` で45レイヤーを再読込し、対象外43枚のRGBA・座標・表示状態・相対順序の一致を確認する。
対象2枚はメタデータと可視矩形が一致し、元の矩形外の変更画素数が0であることを確認する。
口線のコントラストと8近傍の連結を確認し、薄くて見えない列や途切れが残った場合は停止する。
自然さは数値検査だけで判断せず、補修前後の顔を目視する。

統合表示データは元の生チャンネルを引き継ぎ、通常口の変更に必要な不透明領域だけを更新する。
通常口以外の領域の表示変更画素数0、12表情での鼻・顔以外の保持、入力ファイルのハッシュ一致を必須とする。
検証に失敗した場合は完成名のPSDを作成しない。

テストは `npm run check`。表情プレビューは既存の `run-expression-preview-qa.mjs` で確認する。
