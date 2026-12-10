# Live2D 用 PSD ローカル化ロードマップ

1枚のキャラクター静止画から Live2D Cubism 用 PSD を作るための、ローカル完結型前処理ツールへ
Live2D4PSD を改修するロードマップ。本ファイルは「現在の実装を正」として、実コードと Git 状態から確認した内容を記録する。

> 注: デスクトップアプリ化（Tauri）は別ロードマップ `docs/desktop-app-roadmap.md` で管理する。

## 目的

- 静止画 1 枚 → See-through でレイヤー分離 → 構造検証済み Live2D Cubism 用 PSD をローカルで生成する
- Colab / Colab MCP / Go は一切使わない（完全ローカル化）
- 入力ソースを抽象化し、See-through に依存しない経路も用意する

## フェーズ完了状況（すべて完了）

| フェーズ | 内容 | 状態 |
|---|---|---|
| 0 | Colab実行経路の分離（削除なし・非破壊） | ✅ 完了 |
| 1 | ローカルSee-through実装と等価性の実測 | ✅ 完了 |
| 2 | Colab 完全削除（Go 含む） | ✅ 完了 |
| 3 | 入力ソースの抽象化 | ✅ 完了 |
| 4 | Live2D契約への移行と細分化 | ✅ 完了 |
| 5 | WebUI の Live2D レイヤー編集中心への移行 | ✅ 完了 |
| 6 | 仕上げ・検証・Anime2.5 契約の移行 | ✅ 完了 |

## 実装済みの仕様

### 1. ローカル See-through 実行
- See-through 本体を固定リビジョン `7f139bb25c46a0c8ac720d95ddab185fcda5451c` で `.still2rig-psd/see-through/` に配置
- 実行環境: `.still2rig-psd/see-venv/`（Python 3.12.7 / torch 2.8.0+cu128 / CUDA 12.8、`--system-site-packages`）
- `configs/default.json` の `seeThrough` に実行パラメータを定義（resolution 1280 / depthResolution 768 / steps 30 / seed 42 / tblr_split）
- モデル: LayerDiff3D（約10GB）+ Marigold（約3GB）。HF Hub から初回自動DL（`~/.cache/huggingface/`）
- 実機検証: RTX 5060 Ti（16GB VRAM）で body/head 両パス + PSD 生成を確認

### 2. CLI フロー
```
prepare IMAGE [--name JOB]  → 入力検証・ジョブ作成・入力ハッシュ記録
run JOB [--backend local]  → ローカルSee-through推論 → raw/imported/ + run-manifest.json
finalize JOB [--from-psd FILE | --from-layers DIR] [--contract anime25|live2d] [--expressions DIR] [--layer-overrides DIR]
repair JOB (同オプション)   → 表情・レイヤー修復（既存結果を再利用）
split-lr JOB --layer NAME.png [--adopt|--reject]  → 左右分割候補生成（元レイヤー保持）
status [JOB] / self-test / doctor
```

### 3. 入力ソースの抽象化（4経路）
- ローカルSee-through（既定）
- 既存PSD（`--from-psd FILE`、psd-tools でフルキャンバス RGBA へラスタライズ）
- 透過PNGレイヤー群（`--from-layers DIR`）
- 手動追加/差し替え（`--layer-overrides` / `--expressions`）
- すべて「正規化レイヤー集合」（`processed/layers/` + `layers.json`）を経由

### 4. レイヤー契約
- デフォルト契約: `configs/layer-contract.json`（Live2D 命名）
  - `BackHair` / `Bottomwear` / `ArmL`/`ArmR` / `Topwear` / `Neck` / `EarL`/`EarR` / `Face` / `EyeWhiteL`/`R` / `EyeL`/`R` / `EyelashL`/`R` / `EyebrowL`/`R` / `Nose` / `Mouth` / `FrontHair` / `Headwear`
  - `sources` 配列で LR 分割候補（`-l`/`-r`）を優先、無ければ単一レイヤー
- Anime2.5 互換契約: `configs/layer-map.json`（`--contract anime25`、表情レイヤー `mouth_open`/`eye_close` が必須）
- `buildPsd` / `runQa` / `self-test` は契約駆動

### 5. 品質チェック（QA）
- `src/qa.mjs runQa` が構造 QA（必須レイヤー・前後関係・可視性）と expression 検査を実行
- `productionReady` は「PSD 構造 + 表情登録」の自動チェック結果であり、変形品質は対象外
- Anime2.5 契約は `armsBehindTopwear` 等、Live2D 契約は `bodyBehindFace` / `facePartsInFront` 等

### 6. WebUI（`npm run preview`）
- Vite + TypeScript（`webui/`）。`127.0.0.1` 限定のローカルプレビュー
- レイヤー編集: 一覧・表示/非表示・順序変更・単独表示・必須チェック・元画像比較・PSD再生成
- 書き込み API（`webui/vite.config.mjs`）: `GET/POST /api/jobs/...`（layers / visibility / order / rebuild / source）
- Anime2.5 モーションビュー（`rigger.js` / `anime25Renderer.ts`）も残存（Live2D 命名 PSD はレイヤー編集で確認）
- 動きの確認（`webui/hop.html` + `webui/hopPreviewServer.mjs`）: PSD2Live で書き出した `hop` のフレームに、アプリ側の上下のずらし（`src/hopLift.mjs`）を毎コマ足して再生
- モデルの見た目（`webui/model.html` + `webui/modelPreviewServer.mjs`）: 完成 PSD（`assets/final/psd/*.psd`）のレイヤーを重ねて表示し、同じ上下のずらしをアプリと同じ計算で試せる（PSD2Live 不要）

### 7. 重要な設計判断
- Colab / Go は完全削除（フェーズ2）
- ローカルSee-through 環境は `.still2rig-psd/` 配下（Git 管理外）
- 左右分割は「分割候補生成」（元レイヤー保持・確認/採用/取消）
- 入力ハッシュ検証・run-manifest ハッシュ検証・PSD ラウンドトリップ検証
- デフォルト契約は Live2D（フェーズ6 で変更）

## 現在のテスト状況（2026-09-02 確認）
- `npm test` 17/17 パス（pipeline / contract / local / import）
- `self-test` ok（anime* + live* の契約チェック 11 項目）
- `doctor` ok（localSeeThrough リビジョン一致）
- WebUI Playwright QA 全35チェック合格（`npm run qa --workspace @live2d4psd/webui`）

## 現在の Git 状態
- HEAD: `4b30298`（Phase 0 までコミット済み）
- フェーズ1〜6 の変更は未コミット（ワーキングツリーに全変更あり）
