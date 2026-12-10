# still2rig-psd 現状調査・改修方針

## 1. 調査結果の概要

調査対象はローカルの `live2d-psd-maker`。パッケージ名は `live2d4psd`、処理データの保存先は `.still2rig-psd/`。以下のソース参照は対象リポジトリのルートからの相対パスと、調査時点の作業ツリーの行番号を示す。

- 現行ツリーには、PNG・JPEG・WebP のジョブ登録、See-through による分離、外部の PSD・PNG ディレクトリからの再生成、PSD 品質検査、限定的なレイヤー・関節編集、Cubism 向けモーション出力の経路がある。［`src/job.mjs:19–82`、`src/cli.mjs:24–38,196–259`、`webui/src/layerEditor.ts:477–512,595–711`、`src/motion3.mjs:328–387`］
- 任意の部品を扱う編集用データ形式、汎用リグ、Flutter 再生は新規設計が必要。推奨は **案B**。画像処理と PSD の検証を再利用し、自由なパーツ構成とリグのデータを別に設計する。アプリでの実用性は Android の小さな描画試作で先に確かめる。
- 実行確認は Node の既存テスト46件。資料にある過去の GPU 推論、Cubism 読み込み、デスクトップ配布試験は今回の実行結果に含めない。

## 2. 現在のGit状態

- `main`、HEAD `2047905`（顔・体・腕のリグ手順を追加）。ローカルの `origin/main` 追跡参照から5コミット先行。直前にはモーション出力 `e5d4868`、腕 PSD `5769d32`、関節補完 `459378d`、表情素材 `b6ce7be` がある。リモートの現在値の取得は行っていない。
- 調査開始時点で追跡済み26ファイルに作業ツリー変更、未追跡11ファイル。変更範囲は README、開発資料、レイヤー規約、CLI・PSD・ジャンプ処理、WebUI・テストなど。未追跡の衣装処理、揺れの計算、モデルプレビュー、関連テストも現行ソースとして読んだ。既存差分の帰属や採用可否は未確認。
- 計測コマンドは `git status --short --branch`、`git log -6 --oneline`、`git -C .still2rig-psd/see-through rev-parse HEAD`。コミット、ブランチ変更、push は行っていない。

## 3. プロジェクト構成

| 領域 | 責務と依存 |
|---|---|
| `bin/`・`src/` | Node.js ESM CLI。ジョブ、子プロセス、入出力、PSD、QA、Cubism 用の出力を管理。ルートの ag-psd は 30.1.0。［`package.json:2–29`、`src/cli.mjs:1–38`］ |
| `scripts/` | Python。Pillow で透過と素材を検査・加工。関節分割は OpenCV・NumPy・ONNX Runtime。［`requirements-local.txt:1`、`scripts/inspect_layers.py:59–158`、`scripts/pose_split.py:34–68`］ |
| `webui/` | TypeScript、Vite、ブラウザ Canvas。React 等のUI基盤を使わず、ローカル HTTP の読み書きは Vite プラグイン。ブラウザ側 ag-psd 31.0.2、Playwright 1.62.1、TypeScript 7.0.2、Vite 8.2.2。［`webui/package.json:7–28`、`webui/vite.config.mjs:73–99,263–463,483–509`］ |
| `desktop-app/` | Tauri 2、Rust、JavaScript。フロントから invoke、Rust が Node CLI を実行。サンプル変換、環境確認、進捗・中断の UI 経路あり。［`desktop-app/package.json:6–24`、`desktop-app/src/main.js:68–105`、`desktop-app/src-tauri/src/lib.rs:105–180,330–413`］ |
| `configs/` | `default.json` の推論・検査規定、`layer-contract.json` の Cubism 向け項目、`models.json` のモデル・リビジョン、`live2d-parameters.json` と `schemas/` の別々の形式。［`configs/default.json:1–32`、`configs/models.json:1–17`、`src/utils.mjs:71–86`］ |
| データ | `.still2rig-psd/jobs/<id>/` に入力・中間・出力・manifest。表情合わせ、素材検証、衣装加工は別の状態ディレクトリ。採用素材は `assets/final/` に置く運用。個人素材や重みは Git の対象外。［`src/utils.mjs:10–13`、`src/job.mjs:47–82`、`src/expressionAlignment.mjs:10–11`、`src/clothingParts.mjs:24–30`、`.gitignore:1–19,35–42`］ |

**現行 PC の実測。** Windows 11 Home 26H2、Build 26300（CIM の Caption で確認。レジストリの ProductName は Windows 10 Home 表記）。Node 24.17.0、npm 11.13.0、Python 3.12.7、Rust 1.95.0。VS Code の拡張ディレクトリに `openai.chatgpt-26.1204.51411-win32-x64`。そのディレクトリの存在を確認し、IDE 内での有効化状態は未確認。RTX 5060 Ti、16,311 MiB、NVIDIA ドライバー 621.01 を `nvidia-smi` で確認。

**推論環境。** 設定どおりの See-through リビジョン `7f139bb25c46a0c8ac720d95ddab185fcda5451c` と venv の Python 3.12.7 を確認。venv のパッケージ一覧は torch 2.8.0+cu128、torchvision 0.23.0+cu128、Diffusers 0.37.0、Transformers 5.0.0、Accelerate 1.13.0、Hugging Face Hub 1.7.2、Pillow 12.1.1、NumPy 2.2.6、OpenCV 4.13.0.92、ONNX Runtime 1.27.0。資料記載の Python、PyTorch、GPU に差は見つからなかった。cu128 はインストール済みビルドの情報。CUDA カーネル実行、対応ドライバーの挙動、各重みのキャッシュ完全性は未確認。［`docs/live2d-local-roadmap.md:28–35`、`src/local.mjs:18–48,100–118`］

**起動・ビルド・試験の入口。** ルートで `npm run doctor`、`npm run live2d4psd -- prepare <image>`、`run <job>`、`finalize <job>`、`npm run preview`（localhost）、`npm run preview:build`。デスクトップは `desktop-app/` で `npm run desktop:dev`／`npm run desktop:build`。Node の `npm test`／`npm run check`、WebUI の Playwright、Rust の `cargo test`、WebdriverIO の `npm run test:e2e` の入口がある。［`package.json:10–20`、`webui/package.json:7–15`、`desktop-app/package.json:7–24`、`docs/desktop-app-roadmap.md:88–92,151–163`］

今回の実行は `node --test test/bust-sway.test.mjs test/model-preview.test.mjs test/motion3.test.mjs test/pose-joint-edits.test.mjs`。46件成功、失敗・スキップ各0件。モデル用 API のフィクスチャ、揺れ計算、Cubism 向け曲線、関節編集データの試験。フルスイート、ビルド、lint、ブラウザ・デスクトップの操作、CUDA 推論、実機での再生は未実施。引き継ぎの171件成功・Cubism 一部未完は過去の記録。［`docs/handoff.md:16–20,236–250`］

## 4. 現在の処理フロー

1. `prepare` が PNG/JPEG/WebP を拡張子・シグネチャ・容量で検査し、入力を保存してジョブの manifest を作る。［`src/job.mjs:19–82`、`configs/default.json:18–30`］
2. `run` がローカル設定を解決し、See-through の Windows venv を起動。キャラクター分離・深度推定・追加抽出から作られた PSD を取り込み、実行環境・ハッシュ等の来歴を記録する。［`src/inference.mjs:1–18`、`src/local.mjs:18–66,125–215`］
3. `finalize`／`repair` は `--from-psd` または `--from-layers` により推論を迂回可能。PSD またはレイヤー画像からフルキャンバス RGBA を組み立て、透過成分の検査・掃除、座標計測、一覧画像を作る。表情やレイヤー差し替えも受け入れる。［`src/cli.mjs:196–259`、`scripts/inspect_layers.py:59–158,183–255`］
4. `buildPsd` が正規名、レイヤー順、可視性、任意／必須の扱いを適用し、PSD を生成して再読込で確認。`runQa` が構造・位置・口等の判定を記録。必要に応じて分割候補や関節位置を直し、再出力する。［`src/psd.mjs:138–216,268–425`、`src/qa.mjs:49–185`、`webui/vite.config.mjs:172–244`］
5. 表情素材、腕 PSD、Cubism 用モーションは個別の流れを持つ。モデルプレビューは PSD のレイヤーを読み出して見た目を合成し、ジャンプ上下移動と衣装の変形を試せる。［`src/expressionPsd.mjs:49–139`、`src/armPsd.mjs:55–140`、`src/motion3.mjs:312–387`、`webui/modelPreviewServer.mjs:117–202`、`webui/src/modelPreview.ts:147–246`］

## 5. 実装済み機能

### AI と前後処理

| 処理 | 現行コードの挙動と分離可否 |
|---|---|
| See-through／LayerDiff3D | ローカルワーカーに固定連携。LayerDiff3D は意味カテゴリ別の RGBA 分離元。HF は `layerdifforg/seethroughv0.0.2_layerdiff3d`、設定リビジョンの先頭 `966721b`。既存の推論アダプターを条件付きで維持できる。［`configs/models.json:6–12`、`src/local.mjs:51–66,125–215`、`.still2rig-psd/see-through/common/utils/inference_utils.py:80–183`］ |
| 深度 | Marigold（設定では `24yearsold/seethroughv0.0.1_marigold`、リビジョン先頭 `aa7a892`）。分離層への深度割当、重なり・抽出の補助に使用。深度依存の分類はベンダーのパート辞書を前提とする。［`configs/models.json:12–17`、`.still2rig-psd/see-through/inference/scripts/inference_psd.py:25–64`、`.still2rig-psd/see-through/common/utils/inference_utils.py:436–556`］ |
| セグメンテーション／背景／マスク | 推論の RGBA と意味タグ、連結成分と深度で追加分割する。ベンダー側のタグと座標を使用。任意画像を背景除去する独立した対話機能は確認できなかった。アルファに基づく成分抽出は再利用候補。［上記 `inference_utils.py:407–499`、`scripts/inspect_layers.py:99–132`］ |
| 隠れの補完 | 分離モデルが生成した可視・隠れ領域に加え、ベンダーの `cluster_inpaint_part`、腕の局所補完を利用。真の裏側の再現性や他素材への汎化は未測定。腕の補助処理は独立 CLI の入口がある。［上記 `inference_utils.py:496–501,580–614`、`src/armOverlap.mjs:9–64`］ |
| スケール／輪郭／順序 | ベンダーの正方形パディング・推論サイズ変換、復元時のクロップ。薄い成分除去は独立。固定タイトルの最終順序は PSD 規約に由来し、推論の深度順と別。白縁専用の一般処理は未確認。［上記 `inference_utils.py:80–81,154–176,548–556`、`configs/default.json:7–23`、`src/psd.mjs:331–389`］ |

See-through コードは Apache-2.0。両モデルカードは OpenRAIL++ 表記。固定リビジョンの条項と再配布の条件は公開前に確認する。［`NOTICE.md:3–11`］ [See-through](https://github.com/shitagaki-lab/see-through)・[LayerDiff3D](https://huggingface.co/layerdifforg/seethroughv0.0.2_layerdiff3d)・[Marigold](https://huggingface.co/layerdifforg/seethroughv0.0.1_marigold)

### 画像編集と PSD

- **読み込み・座標**。ジョブ原画は PNG/JPEG/WebP、交換レイヤーは PNG または PSD。切り出し PSD のレイヤーは境界座標からフルキャンバスに配置。入力 PNG の任意クロップを座標情報なしで混在させる経路は確認できなかった。推論内部の解像度と出力ドキュメント境界は別々に検証する。［`src/job.mjs:19–82`、`scripts/inspect_layers.py:59–97,183–245`、`src/psd.mjs:28–100,331–367`］
- **透過・エッジ**。RGBA のアルファを持ち回り、指定しきい値を下回る成分を除去する。衣装の配置はアルファを考慮して面積平均、表情の縮小には Pillow の Lanczos、口補修にプリマルチプライド相当の変換例。細い髪への影響と白縁の色補正は別途検証が必要。［`scripts/inspect_layers.py:99–132`、`src/clothingParts.mjs:97–190`、`scripts/align_expressions.py:108–125`、`scripts/repair_mouth_lines.py:27–35`］
- **編集・比較**。WebUI の並び・可視性、比較、再生成、腕・脚候補、関節編集。表情素材には位置・スケール調整、衣装には追加と位置・拡大縮小、CLI には左右分割。汎用回転、任意マスクのブラシ、自由な結合・削除は確認できなかった。［`webui/src/layerEditor.ts:243–255,477–512,595–711`、`src/expressionAlignment.mjs:71–94,249–299`、`src/clothingParts.mjs:159–190,336–420`、`src/cli.mjs:454–490`］
- **PSD**。ag-psd で契約に沿ったラスター子レイヤーを生成。正規名、表示順、透過と座標を検査。任意階層の完全な編集・往復を保証する経路は確認できなかった。専用ラウンドトリップ、ICC 保持とコンポジットを扱う個別機能もある。［`src/psd.mjs:331–425`、`src/psdRoundtrip.mjs:12–96`、`src/armPsd.mjs:15–43`、`src/expressionPsd.mjs:27–43`］

## 6. 未実装・未完成機能

- 任意個数のパーツを追加・削除し、位置・回転軸・親子・素材差し替えをまとめて保存するエディタ。画像シート／ZIP の一括取り込み、任意ポリゴン切り抜き、白縁の除去、一般的な重複検出。現行編集で永続化するのは主に既存契約の修正。［`webui/vite.config.mjs:116–172,263–463`］
- 汎用スケルトン、FK/IK、ウェイト付きメッシュ編集、物理、タイムライン、独自モーションの再生・ブレンド・リターゲティング。PSD2Live クライアントは外部接続、motion3 は Cubism 形式、モデルプレビューは Canvas 合成の試作。［`src/psd2liveClient.mjs:3–36,199–259`、`src/motion3.mjs:72–130`、`webui/src/modelPreview.ts:147–246`］
- 任意キャラでの Cubism インポート受け入れ、Flutter Android/iOS、動画の姿勢推定。関節を扱う既存スクリプトは一枚絵と対象素材の分割用。［`scripts/pose_split.py:329–361,418–543`、`docs/handoff.md:16–20`］

## 7. 既存コードの問題点

| 問題 | 影響と扱い |
|---|---|
| レイヤー名・優先順位・必須条件の結合 | 固定の出力規約を内部パーツ管理に使うと、衣装や腕の構成を変えるたびに QA と編集 UI に影響する。規約は互換 PSD プロファイルへ移す。［`src/psd.mjs:138–216,331–389`、`src/qa.mjs:49–185`］ |
| フルキャンバス RGBA | 配置は単純だが、多層・高解像度時の保管量とピークメモリが増える。編集形式は切り出し原寸＋明示座標、互換処理時だけ展開。［`scripts/inspect_layers.py:74–94`、`src/psd.mjs:331–367`］ |
| 暫定加工 | `Topwear`、1280基準の衣装領域、4種類の表情素材、既定34レイヤーは専用処理。移植時にサンプル化し、汎用処理に混ぜない。［`src/clothingParts.mjs:24–37,310–352`、`src/bustSway.mjs:24–64`、`src/expressionAlignment.mjs:10–11`、`src/expressionPsd.mjs:49–63`］ |
| 実行配線とバージョン | Vite の API、CLI、Tauri の実行経路を理解する必要がある。PSD を扱う依存の2バージョンで、同じ入力の読込差を回帰試験する。［`webui/vite.config.mjs:463–509`、`desktop-app/src-tauri/src/lib.rs:104–131`、`webui/package.json:20–25`、`package.json:25–29`］ |
| 採用実績・到達性が未確認の処理 | ベンダー内の `optim_depth` 呼び出しはコメント、`seg_wdepth_psd` 等は別関数。標準 `inference_psd.py` から経由する処理だけを標準採用とみなす。PSD2Live の成功は外部サービス接続と個別モデルの受け入れが必要。［`.still2rig-psd/see-through/common/utils/inference_utils.py:436–445,580–655`、`.still2rig-psd/see-through/inference/scripts/inference_psd.py:45–64`、`src/psd2liveClient.mjs:199–259`］ |
| 資料との時間差 | `docs/architecture.md:52–53` のプレビュー説明より後に、現行ツリーのモデル合成・衣装変形が追加されている。デスクトップ資料の過去の成功と、未追跡機能を含む今の動作確認を分ける。［`docs/handoff.md:236–250`、`webui/src/modelPreview.ts:121–246`］ |

## 8. 再利用可能なモジュール一覧

A は確認した用途のまま利用、B は薄い変換・分離で利用、C は大幅改修、D は新規が妥当、E は当面の新システムに含めない。D は該当する既存の近接コードを示す。

| 分類・難度 | ファイル・関数 | 責務・依存 | 既存への影響と想定問題 |
|---|---|---|---|
| A・低 | `src/psd.mjs:28,446–478` `readPngRgba`／`encodePngRgba`／`writePngRgba` | PNG の入出力、Node バッファ・圧縮処理 | 対応 PNG の範囲でそのまま利用。外部 PNG の色型・ビット深度・ICC は入口で正規化し、互換確認後に使う。 |
| A・低 | `src/motion3.mjs:72,149,205,328` `buildMotion`／`sampleCurve`／`validateMotion`／`writeMotionFiles` | Cubism モーション出力、モデルのパラメータ表 | 既存形式の出力を維持。独自リグの曲線との相互変換は別アダプター。 |
| B・低 | `scripts/inspect_layers.py:99–158` `clean_alpha`／`geometry` | ノイズ除去・境界計測、Pillow | しきい値を素材別にし、初回はプレビューと取り消しを用意。現行 QA の既定値は互換プロファイルに持つ。 |
| B・中 | `src/clothingParts.mjs:82,159` `compositePsd`／`placeArtwork` | アルファ合成、スケール・位置、Node RGBA | 純粋処理を抽出。PSD の描画モード、回転、プロファイル変換の範囲を契約化。衣装 CLI の既存動作を回帰確認。 |
| B・中 | `src/psdRoundtrip.mjs:12,51` `psdIccInfo`／`verifyPsdRoundtrip`、`src/armPsd.mjs:36` `preserveIcc` | PSD 再読込と ICC の検証、ag-psd | 固定レイヤー数を受け入れ条件から分離。元 PSD のプロファイルを持ち回る処理と sRGB 変換の要否を区別。 |
| B・低 | `src/poseJoints.mjs:22,45,62` `normalizeJointEdits`／`diffJointEdits`／`applyJointEdits` | 既存の12関節候補の検証・編集 | 旧ジョブの補正として再利用。任意骨格の関節 ID との対応は変換側。 |
| B・中 | `src/local.mjs:51,125` `inferenceCommand`／`runLocalInference` | 固定 See-through の実行、子プロセス・venv・重み | 任意で使えるデスクトップ入力アダプター。GPU/重み要件があり、モバイルに組み込む影響が大きい。 |
| C・中〜高 | `src/psd.mjs:138,268,331` `expandPoseContract`／`resolvePoseContract`／`buildPsd`、`src/qa.mjs:49` `runQa` | 固定レイヤー規約と腕脚候補を適用し PSD を生成・検証 | ピクセル書出しと規約適用を分ける。現 CLI、順序、透明度を合成フィクスチャで固定。 |
| C・高 | `webui/vite.config.mjs:138,172,263` `listLayers`／`rebuildPsd`／`layersEditorMiddleware`、`webui/src/layerEditor.ts:145` `initLayerEditor` | 既存ジョブに結合した編集と保存 | 旧UIを保持し、比較・編集の操作を新UIの参考にする。共通フォーマットを直接書くよう改修すると API と画面が同時に変わる。 |
| C・中 | `scripts/pose_split.py:125,151,285,329` `build_arm_parts`／`build_leg_parts`／`split_footwear`、`src/expressionAlignment.mjs:71,170` `resolveTransform`／`createAlignment` | 一枚絵の関節マスクと既存表情の位置合わせ、ONNX/OpenCV/Pillow | 特定の画像・カテゴリを前提。姿勢の推論・座標正規化は抽出候補。衣装と表情の特殊処理はサンプルのまま保全。 |
| D・高 | `webui/src/modelPreview.ts:147,198` `drawLayerSway`／`draw`、`src/bustSway.mjs:125,204` `bustSwayPx`／`bustWarpBands` | 固定 Canvas デモ、衣装の帯変形 | 比較用試作を維持し、独自リグ・メッシュ・モバイル再生は新規。デモの制約をデータ仕様に固定しない。 |
| E・当面保留 | `src/psd2liveClient.mjs:3,199` `Psd2LiveClient`／`inspectPsd2Live`、`src/rigPreparation.mjs:29` `prepareRigInput` | Cubism の補助経路、特定 PSD の事前準備・外部接続 | 該当作業用に残す。自前リグの必須条件に入れると外部接続・モデル構造への依存が増える。 |

## 9. Nano Banana 3への対応方法

Google の公式仕様には `gemini-nano-banana-3` のネイティブ RGBA PNG と、API で一度に3〜6枚のフルキャンバス PNG へ分解する機能がある。最初は補完された背景、後続は前景要素。キャラクターの目・髪・手足が必要な粒度で分かれるか、手動 UI の提供範囲、元と同じ画素・色を保てるかはサンプル未確認。初期はダウンロードした素材の手動取り込みを採用し、API はフェーズに含めない。 [Google モデル仕様](https://aistudio.google.com/docs/models/gemini-nano-banana-3)・[Google 画像生成仕様](https://aistudio.google.com/docs/image-generation#layer-decomposition)

| 入力 | 初期の扱い |
|---|---|
| 元のキャラ画像／透過原画 | 原画をそのまま保存。透過版は別の参照素材。幅・高さ、ICC、アルファ範囲を記録。 |
| 個別透過 PNG | 複数選択で一括追加、単体で追加・差し替え。同寸は同じ座標の候補、クロップ素材はアンカー指定。 |
| パーツシート | アルファと連結成分で矩形候補。重なっている素材には手動ポリゴン・マスクを適用し、各部品を再配置する。 |
| PSD | プレビューで階層、名前、透過、位置を提示して採用。特殊レイヤーや効果は対応範囲を表示し、原ファイルを保全。 |
| ZIP | 展開前に件数・展開サイズ・同名・形式を確認。相対パス外への展開を防ぎ、PNG と同じ取り込みルートを通す。現行の最短検証は展開済み素材を `--from-layers` に渡す。［`src/cli.mjs:196–221`］ |

| 起こり得る問題 | 補正と受け入れ |
|---|---|
| 解像度差、位置ずれ | 原画座標で対応点を2点指定し、平行移動・等倍スケール・回転の候補を出す。原画オーバーレイで残差を見て手で追い込む。縦横別の変形は記録。 |
| 形・色の変化 | 輪郭差と色差を可視化。原画の可視ピクセルが使える場合は原画マスクを採用し、色合わせと補完領域を個別に調整。調整前素材・変換値を保持。 |
| 髪が一体、腕脚不足 | 任意のパーツ表に警告。髪の毛束を手動マスクで分割し、腕・脚は関節候補と左右比較から追加。既存の左右分割は孤立した領域の候補に限定。 |
| 関節補完不足 | 最大予定角度で隙間を確認。重ね代を足し、原画ピクセルと補完ピクセルの由来を追跡。肘・膝を曲げた比較画像で採用判定。 |
| 白縁、誤った透明度 | アルファ実測と明・暗背景の試写。縁の色除染を局所適用し、細い線の欠落を見比べる。背景が完全不透明なら切り抜き工程へ戻す。 |
| 重複、未生成 | マスクの重なりと前後順を確認。意図した関節の重ねを保持し、二重線や誤採用を手で除外。必須／任意をキャラや出力プロファイルで設定し、足りない場合は空欄を残す。 |

## 10. Live2D用PSD生成の残課題

1. 出力仕様を RGB・8 bit/channel・sRGB に固定し、レイヤー名、グループ、重なり順、非表示、アルファ、座標、彩色を合成フィクスチャと代表素材の両方で検証。線画と塗りをどこで統合するかをプロファイルで定義。 [Cubism PSD作成上の注意点](https://docs.live2d.com/cubism-editor-manual/precautions-for-psd-data/)・[Cubism PSDインポート](https://docs.live2d.com/en/cubism-editor-manual/psd-import/)
2. 現行の規約出力から画像レイヤー書き出しを切り出し、任意 ID・座標・グループの出力アダプターを作る。既存 `buildPsd`・`runQa` は互換プロファイルとして固定。切り出し画像が元キャンバスと再合成できるかピクセル単位で判定する。［`src/psd.mjs:331–425`、`src/qa.mjs:49–185`］
3. 実際の Cubism Editor で新規インポート、修正した PSD の再インポート、レイヤーと見え方の照合を行う。最低限、既存の採用素材と異なる髪・腕・衣装を持つ素材を1件ずつ使う。ag-psd のラウンドトリップ通過と Cubism 受け入れを別に記録する。［`src/psdRoundtrip.mjs:51–96`］
4. PSD の再編集は原本→プロジェクト→エクスポートの単方向を基本とし、既存 PSD からの再取り込みは変更候補を提示。元のグループ、ICC、合成画像、特殊レイヤーの扱いを検証結果に明記する。

## 11. 独自リギングへの対応方法

### 共通データ形式

`character.json` に `schemaVersion`、不変の `characterId`、原画のパス・キャンバス寸法・色空間、パーツ一覧を置く。各パーツは不変 ID、任意名、画像相対パス、カテゴリ、原画左上を原点とする座標・幅高さ、画像内の回転軸、Z 順、親パーツ ID、初期表示と透明度、キャラクター基準の左右と対になる ID、生成・編集来歴を持つ。パーツとボーンの親子は別管理。カテゴリ例は顔・左右耳／眉／白目／瞳／上下まぶた・口差分・頬、前髪の左／中央／右、横髪、後ろ髪、アホ毛、独立毛束、首・胸・腹・腰・衣装・装飾、左右の上腕・前腕・手と手差分、太もも・すね・足先。任意の部品追加・削除と欠落を許容する。

- `source/` 原画と取り込み素材、`parts/` 切り出し RGBA、`rig/` 骨・メッシュ・ウェイト・物理、`expressions/` は状態差分、`motions/` は秒単位のキーフレーム。回転の単位、Z 同順位、ピボット、アルファ形式、画像の座標と UV を仕様で明記。ID 参照・循環・寸法・走査範囲・未知の必須版を保存／ロードで検証する。
- 編集用の原本から、Live2D PSD、透過 PNG＋パーツ JSON、骨・メッシュ・動作 JSON を生成。スマホは選択した画像・アトラス、メッシュ、モーション、バージョン付き manifest を同梱した読み取り専用パッケージ。ブラウザと Flutter は同じ座標・曲線の小さなゴールデンデータを共有し、テクスチャを展開する描画層だけを分ける。
- 既存の `run-manifest`、`layer-edits`、`rig-manifest`、`pose-landmarks` は入力アダプターで移行。元の名前と座標、左右、可視性、来歴を写し、曖昧な対応を確認リストに出す。ファイル移動を伴う一括移行は避け、読込互換と版ごとの変換で扱う。［`src/job.mjs:47–82`、`webui/vite.config.mjs:116–129`、`configs/schemas/rig-manifest.schema.json:1–30`］

### 機能の積み上げ

- **基礎**。骨と親子、静止ポーズ、ピボット、移動・回転・拡縮、FK を実装。次に2骨 IK、曲がる向き、角度制限、足と手の目標。重なり順は状態・キーフレームで変更できるようにする。
- **変形**。手動修正可能な三角形メッシュ、UV、正規化ウェイトで肩・肘・膝を曲げる。顔角度は小範囲の形状差分から始め、髪・衣装の変形と表情も同じ制御値で編集。物理は重力・バネ・減衰・慣性を少数の揺れ骨へ固定刻みで適用し、画面復帰やシークで状態をリセット可能にする。
- **表情と時間**。まばたき、視線、口開閉、口形・表情差分、音量によるリップシンクから開始。呼吸、待機、手振りを秒単位のキーフレームにし、ループ継ぎ目、補間、短いブレンド、状態切り替えを試験。タイムラインでレイヤー順、表情、骨、イベントを編集する。

| 動作 | 正面の素材とその補完で試せる範囲 | 追加の絵が必要になる範囲 |
|---|---|---|
| 手を振る・うなずく・喜ぶ | 正面の腕回転、頭の小傾き、表情差分。手の開閉は手差分で表現。 | 手の甲と掌の反転、深いうなずき、顔の側面。 |
| 歩く・走る・ジャンプ | 正面その場歩行・軽いラン、跳躍と着地、脚の小さな交差。 | 横移動の自然な歩行／走行、長いストライドや強い奥行き。横・斜め素材と足裏、隠れた脚の描き足し。 |
| スクワット・ストレッチ・体操・ダンス | 正面の浅い曲げ、左右の伸び、腕上げ、平面内の振り付け。 | 深い屈伸、ひねり、ターン、前後移動、背面。斜め・側面・背面と衣装の重なり差分が必要。 |

### 動画からのモーション

独立したデスクトップの生成工程として設計する。動画の読込→時刻情報付きフレーム抽出→対象人物を追跡して DWPose 等で座標・信頼度→欠落・左右誤りの処理→信頼度を考慮した平滑化→ローカル角度とルート移動の算出→キャラの静止姿勢・骨長・角度制限に変換→骨に反映→中立のモーション JSON に保存→手動補正。足接地、足滑り、ループ、遮蔽を QA 項目にし、連続フレームの低信頼区間は補正候補として残す。人物動画は同意を得た素材でローカル処理する。

既存の `pose_split.py` は一枚絵の関節推定と分割。DWPose の姿勢推定 I/O の参考になるが、動画追跡・時刻・リターゲティングは別工程。コードと使用する ONNX 重みの配布元を個別に確認する。今回モデルの導入や動画処理は行っていない。［`scripts/pose_split.py:34–68,329–361,418–543`、`src/poseJoints.mjs:10–75`］ [DWPose 上流](https://github.com/IDEA-Research/DWPose)

## 12. Flutterへの組み込み方法

「げんきになろう」の Android 先行、iOS 後続を前提とする。以下の負荷は構成からの見積もり。アプリ本体・実機・ビルドサイズの計測は未実施。

| 方式 | 実装難度・保守 | 描画・メモリ・容量・電力の見立て | Android／iOS・オフライン・制御 | 商用／費用 |
|---|---|---|---|---|
| Cubism SDK | 高。Native のプラグインと描画ブリッジ、モデル制作・更新が必要 | 専用の変形描画。テクスチャとネイティブ SDK が容量要因、常時更新で電力増 | Native 接続は両OSで個別に検証。バンドルでオフライン、表情・パラメータ・動作を動的に制御 | Core は独自条項。SDK 公開条件と費用は利用区分・事業規模を照合、Editor 契約も確認。 [Cubism Core](https://docs.live2d.com/en/cubism-sdk-manual/cubism-core/)・[出版許諾](https://www.live2d.com/sdk/license/) |
| Flutter Canvas のパーツ合成 | 低〜中。Dart で FK とスプライト描画 | 追加ランタイム容量を抑えやすい。テクスチャ容量と重ね描きが主因。停止時の更新を止めやすい | 両OS・オフライン。骨・表情差し替え・動作を制御。メッシュの変形は次段階 | 自前実装部分に外部リグ利用料なし。アセット権利は個別。 [Flutter Canvas](https://api.flutter.dev/flutter/dart-ui/Canvas-class.html) |
| Flutter メッシュ | 中〜高。座標、UV、テクスチャ化、骨ウェイト、バッファを保守 | `Vertices.raw` と `drawVertices` が利用可。CPU の頂点更新、アトラス、描画コールを計測 | 両OS・オフライン。任意変形と動的表情・モーション。バックエンド差を検証 | Flutterの機能を使用。別途メッシュ SDK の費用なし。 [drawVertices](https://api.flutter.dev/flutter/dart-ui/Canvas/drawVertices.html)・[Vertices](https://api.flutter.dev/flutter/dart-ui/Vertices-class.html) |
| WebView＋JS | 中。ブラウザの描画をポートしやすい。JS ブリッジとOS差の保守 | WebView のプロセスとテクスチャでメモリが増えやすい。合成・通信・停止時電力を測る | Android System WebView／iOS WKWebView。全素材を同梱すればオフライン。状態指示はJS、毎フレームの橋渡しは避ける | プラグインの条項と同梱 JS の条項を確認。 [webview_flutter](https://pub.dev/packages/webview_flutter) |
| Rive／Spine | 中。既存ランタイムの機能を活用、素材の再制作・変換と版固定が必要 | 専用エンジンの描画、容量と電力は素材とフレーム頻度次第。 | Flutter の両OSで動作候補。ローカル素材でオフライン、表情・動作は採用形式の状態制御 | Rive ランタイムは MIT、編集・書き出しプランは別条件。Spine は統合・配布条件と Editor 購入区分を確認。 [Rive runtimes](https://rive.app/use-cases)・[Rive料金](https://rive.app/pricing)・[Spine規約](https://esotericsoftware.com/spine-runtimes-license)・[Spine公式ランタイム](https://github.com/esotericsoftware/spine-runtimes) |
| 事前レンダリング | 低。動画や画像をバンドル。端末での合成なし | 動画はデコード支援を期待、負荷を実測。クリップ数で容量増。画像列の展開・保持量に注意 | 両OS・オフライン。クリップ切替まで容易。任意の表情・骨制御は素材セットが必要。透過動画はOS・コーデック検証 | 追加リグランタイム費用なし。エンコード条件、素材・コーデックの配布条件を確認。 [Flutter video_player](https://pub.dev/packages/video_player) |

最初は Canvas で原画と数部品を表示し、FK、表情差し替え、待機と手振り、画面非表示時停止。三角形メッシュを一部品に追加してから方式を選定。Android の対象機種でリリース相当ビルドを測り、30 fps時のフレーム時間 P95 を33.3 ms以内の初期目安とし、ピークメモリ、アプリ追加容量、温度・電力の差を静止表示と比較。機内モード、復帰、短時間の繰り返し切替を確認する。iOS は同じパッケージ・試験を後続で適用。アトラスは使用時に読み込み、画面から外れたら更新を止める。健康管理データとキャラクター素材の処理は独立させる。

## 13. 改修と新規開発の比較

| 観点 | A 既存を改修 | B 機能を抽出して新規 | C 完全新規 |
|---|---|---|---|
| 初期調査 | 高。CLI、Vite、Tauri、Python、古いデータと差分を横断 | 中〜高。抽出箇所、依存、既存フィクスチャの確定が必要 | 中。既存の詳細理解は後回しにできるが、PSDの実例は別途調査 |
| 設計／実装 | 初期の取り込みは小さい。汎用化時に既存規約と衝突 | 共通形式と境界の設計が必要。画像入出力・検証を流用 | 形式は自由。PSDと画像処理の再実装が大きい |
| デバッグ／既存影響 | 高。既存ジョブ、WebUI、PSD、Desktop に回帰の範囲が広がる | 中。抽出処理と旧ジョブ移行をテストで限定 | 開発中の既存影響は小。PSDの互換問題は新側で発見・修正 |
| モデル依存 | GPU 前提の経路を外部入力から分ける改修が必要 | 手動とローカルAIを同じ契約の入力アダプターにできる | 低く設計可能。既存推論の連携は後で工数発生 |
| 拡張・保守 | 固定パーツ仕様と新仕様の両立にコスト | 画像編集・PSD・リグで変更範囲が明確。パッケージの版管理が必要 | 初期は単純。画像出力と旧環境の二重保守が発生しやすい |
| Live2D／Flutter | 現在のPSDは継続しやすい。Flutter 用に別契約が必要 | PSDの検証を保ち、同じ内部形式から Flutter に出力 | Flutter最小試作は速い。Cubism向け出力の確証まで長い |
| 商用利用 | AI重み・外部接続の利用条件を既存配布から切り出す | 抽出コード・依存・モデルの範囲を明示できる | 条項を選びやすい。採用するSDK・素材の確認は残る |
| AIコーディング | 影響範囲が広く、資料と現行コードの照合に時間 | 変換仕様とフィクスチャを渡せば小さな単位で検証可能 | 実装着手は容易。仕様の漏れ・既存の失敗の再発を受入試験で防ぐ |

## 14. 推奨する開発方針と根拠

**案B。** 既存の CLI と確立済みの PSD 経路を参照実装として保全し、読み取り・透過・位置合わせ・ラウンドトリップを抽出候補とする。独自フォーマットで任意パーツを扱い、既存契約は PSD プロファイルとして適用。モーション曲線や姿勢補正は用途の合う範囲で再利用する。先に、異なる2キャラの PSD 受け入れと小さな Android 試作を条件にして、再利用の手戻りとスマホの描画リスクを見積もる。

対象が当面「既存キャラのPSD品質改善と外部素材の交換」に限定されるなら、案Aの小さな入力改修が最短。Flutterの結果から汎用パーツやPSDの優先度が下がり、別ランタイムの制作要件で満たせる場合は案Cも再評価する。いずれも既存コードを読む・移すコストと、Cubism 受け入れの手作業を見積もりに含める。

## 15. 開発フェーズ案

| フェーズ | 作業 | 完了条件 |
|---|---|---|
| 0 データと最小試作 | 方式決定後、既存と異なる2素材を準備。（a） 旧 PSD 経路の回帰と Cubism 読み込み、（b） Flutter の数パーツと1メッシュを試作 | 旧出力の基準値、Android のフレーム・メモリ・容量の測定値、暫定スキーマを記録 |
| 1 パーツ管理 | 原画、PNG、ID、整列、親子・順序、追加削除、保存再読込 | 旧データ入力と新規保存が再現し、各操作を取り消せる |
| 2 外部入力と補正 | 手動 PNG/PSD 一括、シート／ZIP、マスク、輪郭、欠落管理、任意のローカルAI連携 | 2キャラの補正を作業時間・欠落・差分で比較し、候補の採否を再現 |
| 3 Cubism PSD | 汎用出力と互換プロファイル。RGB/8 bit/sRGB、位置・透明度・階層検証 | 2素材の初回・再インポートを確認。PSD構造と Editor の記録が揃う |
| 4 骨と操作 | FK、2骨IK、ピボット、制限、動的重なり | 2種類の体格で手振り・浅い屈伸の姿勢を再現 |
| 5 メッシュと物理 | ウェイト、関節補完、髪・服、二次動作 | 関節の隙間と破綻を代表ポーズで点検し、性能目標を再確認 |
| 6 表情とタイムライン | まばたき、視線、口、待機、ループ・遷移、保存 | タイムラインの保存再読込、ループ継ぎ目、表情と体の同時再生を確認 |
| 7 Flutter 組み込み | Android 先行、同梱オフライン再生、画面状態、次に iOS | 対象実機の電力・フレーム・メモリ・容量・復帰を測定 |
| 8 モーション生成 | 動画抽出は独立ツール。信頼度と補正、複数キャラへ転用 | 同一動作を2体格に適用し、足滑り・接地・遮蔽を確認 |

## 16. リスク・未確認事項

- 現ツリーにパッケージ・ソースが存在すること、合成テストが通ること、個人キャラの最終品質は別の証拠。特に衣装・モデルプレビューの未追跡差分、昔の EXE と現在ツリーの同一性、Cubism の最終モデルは未確認。
- Nano Banana 3 の実際の手動出力の利用可否・提供範囲、生成物と元素材の権利、重みの固定版の条項、各ランタイムのアプリへの配布条件を採用前に確認する。
- スマホのパフォーマンスはテクスチャ数・同時表示数・画面更新と端末に依存。既存の健康管理アプリへのビルド統合、iOS の配布・挙動、通信なしの利用は未実測。
- 任意素材に対する絵の補完が最大の変動要因。モーションの本数だけで見積もらず、斜め・側面・手差分の作画時間、再編集、足接地の補正込みで算出する。
- 初期入力はファイル形式の違い、巨大画像、ZIP、外部素材の使用条件を扱う。画像の一時展開と GPU ワーカーはスマホから切り離し、パッケージに個人素材やモデル重みが混入しないか検証する。

## 17. 次回着手すべき作業

1. 開発方式と初回受け入れを決める。推奨は案Bで、「外部素材を整列して Cubism に読み込む」「同じキャラを Android でオフライン表示し、手を振らせる」を最初の条件とする。
2. 使用許可のある既存素材と異構成の素材を1体ずつ選び、原画・RGBA PNG・PSD の対応を採取。Nano Banana 3 の手動出力を1セット得て、アルファ、部品数、キャンバス寸法、位置ずれ、補正時間を記録する。
3. 形式の試験データを決める。全体原画、上腕・前腕・手、顔または表情差分、パーツIDと座標、1本のモーションを用意し、既存 CLI の PSD と、新しい形式を使った Flutter 試作の到達時間を比較する。
4. 上記の結果を確認して、抽出するソースと手順、Cubism と Flutter の受け入れ基準を確定する。今回の作業は調査報告の作成まで。
