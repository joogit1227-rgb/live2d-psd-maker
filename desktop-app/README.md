# Still2Rig PSD デスクトップアプリ（最小疎通）

既存の CLI（Node.js）と Python（See-through / `inspect_layers.py`）を、
Tauri デスクトップアプリから子プロセスとして呼び出す最小構成。
`docs/desktop-app-roadmap.md` の **STEP 2-1（最小疎通実証）** に対応する。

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

- **自己診断** — 既存 CLI（`self-test`）が Node から呼べること
- **環境確認** — Python まで到達できること（`doctor`）
- **サンプルPSD生成** — `--from-layers` で既存の PSD 生成まで到達できること
  （GPU 推論は流さず、`scripts/generate-sample-layers.mjs` で作ったテスト用レイヤーを使う）

## Rust テスト

```bash
cd src-tauri
cargo test
```

- `node_cli_reaches_node_and_python` — Tauri コマンドの実装から Node / Python へ到達
- `node_cli_generates_psd_from_sample_layers` — Tauri → Node → 既存 CLI → Python → PSD 生成の疎通

## 構成メモ

- `src-tauri/src/lib.rs` — `run_cli` / `run_sample` コマンド。
  Node のパスは環境変数 `STILL2RIG_PSD_NODE`、プロジェクトルートは `STILL2RIG_PSD_ROOT` で上書き可能。
- 将来: `node.exe` を sidecar（`externalBin`）として同梱し、`STILL2RIG_PSD_ROOT` を配布先へ差し替える。

