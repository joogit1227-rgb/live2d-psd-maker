# Phase 2：口・あごを個別に位置合わせ

Phase 3で保存済み位置合わせから新規PSDを出力する操作は、[Phase 3の仕様](expression-psd-phase3.md)を参照。

## 操作

`npm run preview` を起動し、既存画面の「口・あごの位置合わせ」リンクを開く。
専用ページは `/alignment.html`。既存のレイヤー編集・PSD生成とは別の保存データを使う。

### 先行する無加工再出力検証

全身PSDを `ag-psd` で新規ファイルに再保存し、再読込結果を照合する。
さらに既存Python環境の `psd-tools` で独立して両方を読み、レイヤーの全RGBA（透明画素のRGBも含む）、
座標・寸法・表示状態・不透明度・合成方式・順序、およびキャンバス・深度・色モード・ICC情報を照合する。
表示用合成画像やPSD内のその他すべてのメタデータの同一性を保証する検証ではない。

```powershell
npm run live2d4psd -- verify-psd 全身PSDのパス --expected-layers 34
```

結果は `.still2rig-psd/psd-roundtrip/<run-id>/` の `report.json` と `independent.json` に保存する。
`original.psd` はバイトコピー、`roundtrip.psd` は実際の再出力。元ファイルを上書きしない。
検証失敗時はCLIも終了コード1を返す。

位置合わせの新規読込でも同じ検証を最初に実行し、素材抽出・変換の前に合格を必須とする。
既存の保存データは次回保存時に検証記録を追加する。検証記録が変化した場合や元PSDと一致しない場合も停止する。
保存データ内では `validation/` に結果・再出力PSDを保管し、`bodyValidation` で原本ハッシュと結び付ける。

ICCリソースはライブラリの公開項目だけに頼らず、PSD内のリソース1039を確認する。
現行の書出ライブラリでICCが失われる素材は検証失敗として停止し、色変換で回避しない。

### 今回の5方針

- 元の全身レイヤーを固定し、追加素材の派生PNGだけに均等拡縮・回転・移動を適用する。変換値は保存する。
- あごは用途・配置未確認として `policies.chinPurpose=unconfirmed` を保存する。表示は確認用であり、自動統合の承認を意味しない。
- 左右でRGBAと座標が同一の組を `duplicateAudit` に記録する。名前、0始まりのレイヤー番号、RGBAハッシュ、座標、
  左右半面の画素数、半透明画素数を保持する。今回は修正せず、後の左右分離の対象を特定できるようにする。
- 重複は半透明部分を二重に描くことで濃さに影響し、両側の絵を持つ素材は左右独立の変形を妨げる可能性がある。
- 追加の目・眉PSDは対象外とし、あごを含むPSD統合はPhase 3まで行わない。元RGBを維持し、ICC変換は行わない。

1. プロジェクト直下の `PSD/` に、`Face` と `Mouth` を持つ全身PSDを1つ置く。
2. 同じフォルダに `mouse_open_2.psd`、`mouse-smile.psd`、`ぷんすか口.psd`、`スマイルあごパーツ.psd` を置く。
3. 「PSDフォルダから新しく読み込む」を押す。各表情PSDは表示中の単一ピクセルレイヤーを対象とする。
4. 素材ごとにドラッグ・数値入力で横移動、縦移動、均等倍率、回転を調整する。矢印キーは1px、Shift併用は0.1px。
5. 「調整値を保存」を押す。画面の再読込後も各素材の値を復元する。「保存値を再読込」は未保存変更を破棄する。

元の通常口は変更しない。あごは独立素材として初期非表示にし、笑い口には自動連動しない。
初期配置は通常口の幅・上端を使った目安であり、顔の特徴点による自動位置合わせではない。
あごの初期配置は通常口の下の仮位置。最終的な位置・大きさは顔を見て調整する。
異なるキャンバス間で元座標が共通とは仮定しない。

## 保存内容

すべて `.still2rig-psd/alignments/<session-id>/` 内に保存する。

| パス | 内容 |
| --- | --- |
| `originals/` | 全身・口・あごの原本PSDのバイトコピー |
| `assets/` | 元のRGBAとレイヤー寸法を保持したPNG |
| `validation/` | 全身PSDの無加工再出力、一致検証結果、左右重複の監査記録 |
| `reference.png` | 全身PSDの表示レイヤーを元順序で合成した比較用画像 |
| `under-mouth.png`, `normal-mouth.png`, `over-mouth.png` | 口の置換時に既存レイヤーの前後関係を維持する画像 |
| `alignment.json` | 現在の初期変換、手動調整、解決済み変換行列、入力ハッシュ、参照先履歴 |
| `revisions/<revision>/alignment.json` | 保存時点の設定スナップショット |
| `revisions/<revision>/aligned/` | 全身と同じキャンバスに配置した4素材の透過PNG |
| `revisions/<revision>/preview/` | 通常口・開いた口・笑い口・ぷんすか口の全身比較PNG |
| `revisions/<revision>/contact-sheet.jpg` | 原本、4種類の口、あご単体の顔比較 |
| `revisions/<revision>/manifest.json` | レンダリング方式、可視範囲、キャンバス外切れ・全透明の判定 |

`initialTransform` は全身キャンバス上の中心位置・均等倍率・時計回り角度。
`adjustment` は初期配置への加算移動 `dx/dy`、乗算倍率 `scale`、加算角度 `rotation`。
`resolved.matrix = [a,b,c,d,e,f]` は元PSDのドキュメント座標から全身座標への変換：
`X=a*x+c*y+e`, `Y=b*x+d*y+f`。元PNGの左上座標は `sourceRect` に保持する。

保存は新しい履歴を最後まで生成してから現在設定を切り替える。途中失敗時も直前の保存値を保持する。
複数画面からの古いリビジョンの保存は拒否し、原本コピー・素材・基準画像のハッシュが変わった場合も中止する。
失敗時の未完成履歴フォルダは現在設定から参照されない。

## CLI

```powershell
npm run live2d4psd -- align-expressions init --source-dir PSD
npm run live2d4psd -- align-expressions show SESSION
npm run live2d4psd -- align-expressions set SESSION --part open --dx 1.5 --dy -2 --scale 1.1 --rotation 3
npm run live2d4psd -- align-expressions set SESSION --part chin --dy 2 --chin-enabled true
```

CLIの `scale=1` は画面の100%。`set` の指定値は手動調整値の置換であり、繰り返し加算ではない。
省略した項目・他の素材は直前の保存値を引き継ぐ。

## 制約と検証

- 新しい依存は追加しない。既存の `ag-psd` とローカルPython環境のPillowを使用する。
- 入力はRGB・8bitの通常ピクセルレイヤー。グループ、マスク、効果、クリッピング、通常以外の合成などは拒否する。
- 原本PSD・抽出PNGを変換で上書きしない。整数移動はRGBAを直接コピーし、それ以外は乗算済みアルファで再サンプリングする。
- 色のチャンネル値をそのまま使い、ICC変換・sRGBへの自動変換は行わない。
- 全身の基準画像は表示レイヤーの再合成であり、PSDの統合済みプレビュー画像やCubism表示との完全一致は保証しない。
- PSD出力、既存の表情自動採用、腕処理、既存PSD生成パイプラインの変更は含まない。
- 画面のライブ描画と保存画像はそれぞれブラウザとPillowで再サンプリングするため、輪郭の補間に微差があり得る。

```powershell
npm run check
npm run preview:build
npm run preview:qa
npm run preview:qa:alignment
```

追加の自動テストでは、元PSD・RGBA一致、元座標の異なる素材、独立保存・再読込、回転方向、前髪の遮蔽順、
透過輪郭、キャンバス外判定、古い保存の拒否、描画失敗時の前回値保持を確認する。
画面QAは合成テスト素材を専用フォルダに生成し、実素材や既存保存データを書き換えない。
