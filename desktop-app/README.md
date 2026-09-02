# Still2Rig PSD デスクトップアプリ

既存の CLI（Node.js）と Python（See-through / `inspect_layers.py`）を、
Tauri デスクトップアプリから子プロセスとして呼び出す構成。
`docs/desktop-app-roadmap.md` の **STEP 2-1（最小疎通実証）** 〜 **STEP 5（配布）** に対応する。

## 配布（Windows / NVIDIA GPU 版）

リリースビルドは `npm run desktop:build`（`tauri build`）で生成する。
インストーラーは `src-tauri/target/release/bundle/` に出力される:

- `still2rig-psd-desktop_0.1.0_x64-setup.exe`（NSIS）
- `still2rig-psd-desktop_0.1.0_x64_en-US.msi`（MSI）

インストーラーには、アプリ本体・**Node.js（同梱）**・変換処理の JS ソース
（`bin` / `src` / `configs` / `scripts`）が含まれる。

**モデル（LayerDiff3D + Marigold で約13GB）は含まれない。**

導線:
1. インストーラー（.exe または .msi）を実行してアプリを起動
2. 「環境の状態」で Python / 変換エンジン / モデルを確認
3. See-through 実行環境（Python + モデル）を用意し、「モデルをダウンロード」で取得

> 注意: v0.x では Python（torch / CUDA）と See-through の実行環境は利用者が用意する
> （モデルの自動DL・リビジョン検証はアプリ側で対応）。

## 前提

- Rust（`stable-x86_64-pc-windows-msvc`）+ MSVC Build Tools 2022
- Node.js 20.19+
- 変換処理を動かすには Python 3.12 と See-through venv（`.still2rig-psd/see-venv`）

## 起動（開発）

```bash
npm install
npm run desktop:dev
```

## 画面で確認できること

- **画像を読み込んで変換** — 「画像を選ぶ」で PNG / JPEG / WebP を選択し、「変換を開始」で
  See-through（レイヤー分離）→ PSD 生成まで実行する。変換中は進捗表示とキャンセルに対応
  （※ 推論は目安 30分・GPU。初回は「環境の状態」でモデルのDLを確認）。
- **自己診断** — 既存 CLI（`self-test`）が Node から呼べること
- **環境確認** — Python まで到達できること（`doctor`）
- **サンプルPSD生成** — ステージ表示（「レイヤーを整理中」「PSD を組み立て中」等）と
  キャンセルを確認できる。GPU 推論は流さず、テスト用レイヤーで PSD 生成まで実行する。

## 通信契約（JSONL）

長時間タスク（finalize / repair / run）の進行状況は、既存 CLI の `--jsonl` フラグで
stdout に JSON Lines として出力される。

- `{"type":"stage","stage":"layer_normalize"}` — ステージ遷移
- `{"type":"result","jobId":"...","psd":"..."}` — 完了

Rust 側（`run_pipeline`）が1行ずつ読み、`pipeline-event` として UI へ送る。
実行中はキャンセル可能（`cancel_pipeline`）。受信ログは `.still2rig-psd/desktop-logs/` に保存される。

## モデルと環境の状態（STEP 4）

起動時に「環境の状態」セクションで、Python / 変換エンジン（See-through）/ モデル
（LayerDiff3D・Marigold）の状態を確認できる。不足があれば
「モデルをダウンロード」ボタンで不足分だけ取得する（DL 済みなら差分なしで完了）。

- モデル定義: `configs/models.json`（repoId・期待リビジョン。実機検証済みリビジョンをピン留め）
- 状態確認 / DL: `scripts/model_status.py`（see-venv の python。huggingface_hub の
  `scan_cache_dir` / `snapshot_download` を使用）
- CLI: `node ../bin/still2rig-psd.mjs models status` / `models download`

## Rust テスト

```bash
cd src-tauri
cargo test
```

- `node_cli_reaches_node_and_python` — Node / Python への到達
- `node_cli_generates_psd_from_sample_layers` — 既存 PSD 生成の疎通
- `node_cli_emits_jsonl_events_for_finalize` — `--jsonl` が stage / result を出力
- `pipeline_sink_collects_jsonl_events` — 実行制御（EventSink）がイベントを収集

## E2E テスト（WebdriverIO + tauri-driver）

デスクトップアプリを実際に起動して UI を操作する E2E テスト（STEP 3）。

```bash
npm run test:e2e
```

前提:
- `tauri-driver` が PATH にインストール済み（`cargo install tauri-driver`）
- アプリの debug バイナリが最新であること（`cd src-tauri && cargo build`）

検証シナリオ（`e2e/desktop.spec.ts`）:
- 起動時の自己診断が自動実行され成功する
- サンプルPSD生成がステージ表示を経て成功する
- キャンセルボタンが初期状態で無効、環境確認が実行できる
- エラー系（不明なジョブのエラーがフロントへ返る）

## 構成メモ

- `src-tauri/src/lib.rs` — `run_cli` / `run_pipeline` / `cancel_pipeline` / `run_sample_pipeline` コマンド。
  Node のパスは環境変数 `STILL2RIG_PSD_NODE`、プロジェクトルートは `STILL2RIG_PSD_ROOT` で上書き可能。
- `scripts/run-sample-pipeline.mjs` — サンプルPSD生成を JSONL 付きで実行する Node スクリプト。
- 将来: `node.exe` を sidecar（`externalBin`）として同梱し、`STILL2RIG_PSD_ROOT` を配布先へ差し替える。


