# Handoff: 開発引き継ぎ資料

新しい AI セッションがこのファイルだけで現在地を理解できるようにするための引き継ぎ資料。
（最終更新: 2026-09-02 夜）

## このプロジェクトの目的

1枚のアニメキャラクター静止画像から、Live2D Cubism へ読み込める**構造検証済み PSD**をローカルで生成するツール。
See-through によるレイヤー分離 → QA ゲート付き PSD 組み立てを、**完全ローカル**（Colab 不使用）で行う。

## 現在完成している機能

- ローカル See-through 実行（`run JOB --backend local`、RTX 5060 Ti 実機検証済み）
- 4経路の入力ソース: See-through / 既存PSD（`--from-psd`）/ 透過PNGレイヤー群（`--from-layers`）/ 手動差し替え
- Live2D 契約（既定）と Anime2.5 互換契約の2契約対応（`--contract live2d|anime25`）
- 左右分割候補生成（`split-lr --adopt|--reject`、元レイヤー保持）
- 口・閉じ目修復（`repair --expressions` / `--layer-overrides`）
- WebUI レイヤー編集（表示/非表示・順序・単独表示・必須チェック・元画像比較・PSD再生成）
- QA ゲート（`productionReady` は構造+表情登録の自動判定）

## 使用技術

- Node.js 20.19+（CLI、`src/*.mjs`、ESM）
- Python 3.12（venv、See-through 実行、Pillow）
- PyTorch 2.8.0+cu128 / CUDA 12.8（RTX 5060 Ti / 16GB VRAM）
- See-through（固定リビジョン `7f139bb25c46a0c8ac720d95ddab185fcda5451c`）
- Vite + TypeScript（`webui/`、localhost 限定）
- ag-psd（Node 側の PSD 読み書き）/ psd-tools（venv、PSD 読み込み）

## See-through の現在の実行方式

- 配置: `.still2rig-psd/see-through/`（ピン留めリビジョン）
- venv: `.still2rig-psd/see-venv/`（`--system-site-packages`、`common/assets`→`assets` ジャンクション）
- 実行: `src/local.mjs runLocalInference` が `inference/scripts/inference_psd.py` を spawnSync で実行
- モデル: LayerDiff3D（10GB）+ Marigold（3GB）。HF Hub から初回自動DL（`~/.cache/huggingface/`）
- 出力: `raw/imported/layerdiff_output/` + `run-manifest.json`（Colab ワーカー互換の契約）

## Colab / Go が現在残っているか

- **残っていない**。フェーズ2で完全削除済み（`colab/`、`src/colab.mjs`、`.codex/config.toml`、`scripts/start-colab-mcp.sh`、`import_colab_bundle.py` など）
- Go / colab-mcp-go の記述も全ドキュメントから除去済み

## WebUI の現在の状態

- `npm run preview` で `127.0.0.1` にローカル起動（Vite dev server）
- レイヤー編集パネル（`webui/src/layerEditor.ts`）+ 書き込み API（`webui/vite.config.mjs`）
- Anime2.5 モーションビュー（`rigger.js` / `anime25Renderer.ts`）も残存
  - **注意**: Anime2.5 モーションビューは Live2D 命名の PSD を表示できない。Live2D PSD はレイヤー編集で確認する
- Playwright QA: `npm run qa --workspace @still2rig-psd/webui`（全35チェック合格）

## テスト状況

- `npm test` 17/17 パス（pipeline / contract / local）
- `self-test` ok（anime* + live* の契約チェック 11 項目）
- `doctor` ok（localSeeThrough リビジョン一致）
- WebUI Playwright QA 全35チェック合格

## 重要な設計判断

- デフォルト契約は **Live2D**（`configs/layer-contract.json`）。Anime2.5（`layer-map.json`）は互換確認用
- ローカルSee-through 環境は `.still2rig-psd/` 配下（Git 管理外）
- 左右分割は確定処理ではなく「分割候補生成」（元レイヤー保持・採用/取消）
- 入力ハッシュ検証・run-manifest ハッシュ検証・PSD ラウンドトリップ検証を実施
- `buildPsd` の `edits.order` は target 名の配列（WebUI の `layers/order` API と同一規約）
- 推論は 1280px で 16GB VRAM 上限近く。必要なら `resolution` を 1024 に下げるか `groupOffload` を有効化

## 現在未実装のもの

- Tauri デスクトップアプリ化（`docs/desktop-app-roadmap.md` の STEP 2-1 以降）
- モデル管理 UI / 初回セットアップ画面
- WebUI の Live2D 対応レンダラ（layer-contract 認識の合成ビュー）
- Anime2.5 契約（`layer-map.json`）と `rigger.js` モーション系の完全削除（将来タスク）
- 推論の正確な%プログレス（現状はステージ表示の方針）

## 次に実施する STEP

**STEP 1: コード整理・必要箇所のみ日本語コメント**（`docs/desktop-app-roadmap.md` 参照）

- 機能変更なし。`src/*.mjs`・`scripts/*.py`・`webui/src/*.ts` の意味のある箇所に日本語コメントを追加
- コメント対象: 「なぜ必要か」「セキュリティ境界」「データ形式の前提」「一見不要に見える処理」「See-through互換」「ハッシュ検証」「レイヤー順の理由」
- 自明コメント（`// backendがlocalか確認` 等）は付けない
- 完了条件: `npm test` / `self-test` / `doctor` / 既存 WebUI QA が従来どおり成功

## 次に確認・変更する主要ファイル

- `src/cli.mjs`（CLI の中心）
- `src/local.mjs`（ローカルSee-through実行）
- `src/psd.mjs` / `src/qa.mjs`（PSD組み立て・QA）
- `scripts/inspect_layers.py`（レイヤー正規化）
- `webui/src/layerEditor.ts` / `webui/src/main.ts`（WebUI）
- 参考: `docs/desktop-app-roadmap.md` / `docs/live2d-local-roadmap.md`

## 実装時に守るべき制約

- `npm run still2rig-psd -- ...` を使い、マニフェスト由来の工程をスクラッチスクリプトで置き換えない（`AGENTS.md`）
- ソース画像・PSD・ログ等は Git 管理外の `.still2rig-psd/` に置く
- API キー・個人画像・ローカル絶対パス・モデル重みをトラッキングファイルに載せない
- `git init` / commit / push / publish / release はユーザー明示指示時のみ
- 品質主張を超えない（`productionReady` は構造+表情登録の自動判定であり、変形品質・モーションは別契約）
- 推論は長い GPU タスク（約30分）。開始前にアナウンスし、途中停止条件（入力ハッシュ不一致・環境問題・PSD欠落）で報告
- 日本語 UI 文言は「初見で分かる平易な日本語」、内部用語（job/WebGL/parameter/manifest 等）を画面に露出しない

## 実験ノート（2026-09-02 夜・追記）

### GUI/CLI 切り分け実験（結論）
- CLI 直実行・GUI（debug exe 直接起動）は完走（nvlddmkm Event 153 なし）
- wdio/tauri-driver（テストハーネス）経由の長時間推論でのみクラッシュ（Event 153 + forrtl window-CLOSE）。原因は E2E ハーネスのセッションタイムアウトによる console/window ライフサイクル干渉と判断
- WebView2 の GPU 使用は最大 32MB（無視できる）→ WebView2 競合説は否定
- E2E（wdio）で実推論（30分 GPU）を流す設計は不向き。ロードマップ方針（--from-layers / fixture 代替）が妥当

### ポーズ分割プロトタイプ（新規・実験・git 管理外）
- 目的: See-through の handwear/legwear/footwear（1枚レイヤー）をポーズ推定の関節位置で分割し、UpperArm/Forearm/Hand・Thigh/LowerLeg/Foot の分割候補（candidate）を生成
- 実装（実験用）: .still2rig-psd/pose-prototype/segment_layers.py
  - --job-id <ID> で任意ジョブの processed/layers を入力（汎用化済み）
  - --overlap-px（既定 40px）・--conf-threshold（既定 0.5）を変更可
  - 関節は座標取得のみに使用。分割はレイヤーのアルファマスクと関節ポリラインの重ね合わせ（overlap で candidate 同士を重複）
- モデル: .still2rig-psd/models/dw-ll_ucoco_384.onnx（DWPose-l / Apache-2.0、HF yzd-v/DWPose、revision 1a7144101628d69ee7a3768d1ee3a094070dc388）
  - 133kp（COCO-WholeBody）。先頭17点が COCO body（肩・肘・手首・股・膝・足首を含む）
- 入力の注意: レイヤー座標系（1280x1280）に合わせ、processed/layers/src_img.png を関節検出に使用（input/source.png は 2046x3074 で座標が合わない）
- 結果:
  - convert-1788359564296（GUI 直接完走ジョブ）: candidate 12種生成・分割漏れ 0%（pose-debug.png + candidates/*.png）
  - local-gpu / local-equiv（別画像）: 肘・手首が low_confidence（0.32〜0.37）で分割スキップ（安全側に動作・元レイヤー保持）
- 左右規約: candidate の L/R は画像左右（従来 -l/-r と同じ）。COCO は人物視点（鏡像）のため画像左の腕/脚 = COCO r_* 関節。レイヤー重心と関節の対応を実測検証して決定（推測固定ではない）
- 既存パイプライン（See-through → inspect_layers → buildPsd → QA）は未変更

### 明日の再開ポイント（ポーズ分割の続き）
1. （候補A）configs/layer-contract.json に UpperArm/Forearm/Hand・Thigh/LowerLeg/Foot・SideHair を追加し finalize へ統合（中規模・数時間）
2. （候補B）別の新規画像（新ジョブ）で当たり外れを評価してから統合判断（評価にはその画像の See-through 実行 約30分・GPU が必要）
3. 注意: WebUI での candidate 採用は重い（数日）ので後回し推奨。まず CLI / PSD 契約で完結させる
---

NEXT ACTION: ポーズ分割の続き（候補A: layer-contract.json へ UpperArm/Forearm/Hand・Thigh/LowerLeg/Foot を追加して finalize 統合 / 候補B: 別画像での当たり外れ評価）
