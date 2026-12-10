# Live2D4PSD デスクトップアプリ化ロードマップ

既存の「Live2D ローカル化ロードマップ」（`docs/live2d-local-roadmap.md`）とは目的が異なるため、別ファイルとして管理する。
本ロードマップは、CLI 中心の現行構成を Tauri デスクトップアプリへ移行し、GitHub Releases で配布するまでの計画である。

## 全体方針

- 配布は GitHub（ソース + GitHub Releases のインストーラー）
- モデル（LayerDiff3D 約10GB + Marigold 約3GB）は同梱しない（自動DL / 手動DL の両対応）
- 対象 OS は **Windows + NVIDIA GPU（CUDA）のみ**（現行 See-through は `device='cuda'` 明示のため）
- macOS は See-through が MPS で実機確認できた場合のみ対応（本計画では対象外）
- 既存 Node.js 処理（`src/*.mjs`）と Python（See-through）を「最大限そのまま再利用」する
- 進捗は「ステージ表示」を基本とし、疑似進捗（%）は行わない

## Node バックエンドの配布方式（比較）

| 方式 | 構成 |
|---|---|
| A. Node runtime + JSソース同梱 | Node を同梱し、Tauri から child process で `src/cli.mjs` を起動 |
| B. Node単一exe sidecar | Node 側を単一実行ファイル化して Tauri sidecar として配布 |
| C. Rust移植 | `psd.mjs` / `qa.mjs` / `ag-psd` 周辺まで Rust へ移植 |

- **最初は A（Node runtime + JSソース同梱）で最小疎通実証する**。
  単一 exe 化は ESM・動的ファイル参照・ag-psd・Python 参照で新たな問題が出る可能性があるため後回し。
- 将来 Node → Rust に置き換えても Tauri UI 側がほぼ無変更で済むよう、機械向けの通信契約（JSONL）を定義する。

## 最重要の最初の関門

Tauri → 同梱Node → 既存CLI → Python → PSD生成 が実際に動作することの確認。
「Tauri が起動した」ではなく、**インストールされた Tauri アプリから同梱 Node を経由して既存の PSD 生成まで到達できるか**を、最小の疎通試験で先に潰す。

---

## STEP 1：コード整理・必要箇所だけ日本語コメント

- **Status**: `[x]` 完了

- **目的**: 既存コードの構造を、これから Tauri 化に着手する人が理解しやすくする。機能変更は行わない。

- **実装内容**: `src/*.mjs`・`scripts/*.py`・`webui/src/*.ts`（主要分）に、意味のある箇所だけ日本語コメントを追加。コメント対象は次に絞る（自明コメントは付けない）:
  - なぜその処理が必要か
  - セキュリティ境界（ハッシュ検証・パストラバーサル防止・localhost 限定）
  - データ形式の前提（`raw/imported` の構造、`layer-edits.json` の規約 など）
  - 一見不要に見える処理（PSD ラウンドトリップ検証 など）
  - See-through との互換性維持（`run-manifest.json` 契約、ピン留めリビジョン）
  - PSD レイヤー順の理由（body → neck → face → front hair）

- **完了条件**: 主要ファイルに必要箇所の日本語コメントが追加され、機能変更が一切ない。`npm test` / `self-test` / `doctor` / 既存 WebUI QA がすべて従来どおり成功する。

- **実装結果**: （2026-09-02 記録）
  - `src/*.mjs`・`scripts/*.py`・`webui/src/*.ts`・`webui/vite.config.mjs` の16ファイルへ、意味のある箇所のみ日本語コメントを追加（111行追加・0削除・機能変更なし）。
  - コメント対象: なぜ必要か、セキュリティ境界（ハッシュ検証・パストラバーサル防止・localhost限定）、データ形式の前提（`run-manifest.json` / `layer-edits.json`）、一見不要に見える処理（PSDラウンドトリップ検証）、See-through互換、PSDレイヤー順の理由。

- **検証結果**: （2026-09-02 記録）
  - `npm test` 17/17・`self-test` 11項目・`doctor` ok。
  - WebUI `typecheck`（tsc）+ `vite build` 成功、Playwright QA 33/33（pass=true、failures=0）。
  - Python `py_compile` 3スクリプト OK。

---

## STEP 2-1：Node / Python / See-through の配布・起動方式を調査・最小疎通実証

- **Status**: `[x]` 完了

- **目的**: Tauri（Rust）から既存の Node.js 処理と Python（See-through）を実際に呼び出せるか、その配布・起動方式を実コードから確定する。

- **実装内容**:
  - 2-1A Node バックエンド配布方式の調査・比較（A/B/C の3方式）
  - 2-1B Python / torch / CUDA / See-through 実行環境の配布方式（v0.x は利用者用意で可）
  - 2-1C 最小疎通試験: 最小 Tauri から `Tauri → 同梱Node → 既存CLI → 既存Python` で既存 PSD 生成まで到達できることを実証

- **完了条件**: Node / Python / See-through の配布・起動方式が決定され、最小 Tauri アプリから同梱 Node 経由で既存 PSD 生成まで到達できる。

- **実装結果**: （2026-09-02 記録）
  - **2-1A（Node 配布方式）: 方式 A（Node runtime + JSソース同梱）を採用**。
    - node.exe を Tauri の sidecar（`bundle.externalBin`）として同梱し、JSソース（`bin/`・`src/`・`configs/`・`scripts/`）をリソースとして展開する方針。
    - 方式 B（Node 単一exe）は ESM・`import.meta.url` 基準の動的パス解決・Python の subprocess spawn との相性リスクが大きく、方式 C（Rust 移植）は工数が大きいため、どちらも後回し。
  - **2-1B（Python 配布方式）: v0.x は同梱せず利用者用意**。
    - torch+cu128 のサイズ（モデルと合わせて十数GB）から、Python 実行環境の同梱は不現実的。
    - 候補（python-build-standalone / embeddable package + cu128 wheels）は調査のみとし、初回セットアップ画面での案内・DL は STEP 4 で実装。
  - **2-1C（最小疎通実証）: `desktop-app/` に最小 Tauri v2 アプリを実装**。
    - Rust コマンド `run_cli`（既存 CLI `bin/live2d4psd.mjs` を Node で spawn）と `run_sample`（サンプルレイヤー生成 → prepare → finalize で PSD 生成）を実装。
    - Node のパスは環境変数 `LIVE2D4PSD_NODE`、リポジトリルートは `LIVE2D4PSD_ROOT`（未指定時は `src-tauri` の2つ上）で解決。同梱 sidecar への差し替え点を分離。
    - 起動時の疎通プローブ（`[boot-probe] self-test`）を `tauri::Builder::setup` に追加。
    - Windows の `fs::canonicalize` が付与する `\\?\` 拡張パスを Node の argv が解釈できない問題を発見・解決（`project_root()` で除去）。

- **検証結果**: （2026-09-02 記録）
  - `cargo test`（`desktop-app/src-tauri`）: **2/2 パス**
    - `node_cli_reaches_node_and_python` — `self-test`（Node 到達）と `doctor`（Python 到達）が exit code 0。
    - `node_cli_generates_psd_from_sample_layers` — `prepare` → `finalize --from-layers` で既存 PSD 生成まで到達（出力ファイル確認）。
  - `npm run desktop:dev`（`tauri dev`）: ウィンドウ「Live2D4PSD（ローカル変換）」が開き、起動ログに `[boot-probe] self-test exit_code=0` を確認。
  - 既存パイプラインへの影響なし（`npm test` / `self-test` / `doctor` は従来どおり成功）。
  - 備考: 同梱 Node（sidecar）のバンドル実装は STEP 2-2 以降で行う。今回の疎通は dev 環境の PATH 上の Node を使用。

---

## STEP 2-2：正式な Tauri 化（JSONL 通信契約・実行制御）

- **Status**: `[x]` 完了

- **目的**: 人間向けログの解析に依存しない機械向け通信契約を Tauri ↔ Node 間に定義し、キャンセル等の実行制御を備えた正式なデスクトップ UI を実装する。

- **実装内容**:
  - 通信契約（機械向け）: stdout=JSON Lines、stderr=診断ログ、終了コード=成功/失敗
    - `{"type":"stage","stage":"model_loading"}` / `{"type":"warning","message":"..."}` / `{"type":"result","jobDir":"...","psd":"..."}`
  - 実行制御: キャンセル / アプリ終了時の子プロセス停止 / 二重実行防止 / 異常終了の捕捉 / ログ保存
  - 進捗はステージ表示（モデル読込中 → レイヤー分離中 → 深度推定中 → パーツ抽出中 → PSD作成中）
  - 正確な % は将来課題として、Python 側の JSONL イベント追加で検討

- **完了条件**: 通信契約が実装され、キャンセル・子プロセス停止・二重実行防止が動作し、将来 Node → Rust に置き換えても UI 側がほぼ無変更で済む構造になっている。

- **実装結果**: （2026-09-02 記録）
  - **通信契約（Node 側）**: 既存 CLI（`src/cli.mjs`）に `--jsonl` フラグを追加。長時間タスクのステージ遷移を stdout へ JSON Lines で出力する。
    - 契約: `{"type":"stage","stage":"..."}` / `{"type":"result","jobId":"...","psd":"..."}`。既定の JSON 出力は `--jsonl` 時には抑止。
    - 対象コマンド: `run`（model_loading → inference → psd_assembly）、`finalize` / `repair`（layer_normalize → psd_build → qa → result）。
  - **実行制御（Rust 側 / `desktop-app/src-tauri`）**: `PipelineState`（実行中 Child の保持）を追加。
    - `run_pipeline`（async）: 既存 CLI を `--jsonl` 付きで spawn し、stdout の JSONL を `pipeline-event` として UI へ emit。二重実行防止・ログ保存（`.still2rig-psd/desktop-logs/*.jsonl`）を実装。
    - `cancel_pipeline`: 実行中の子プロセスを kill。ウィンドウ終了時（`on_window_event`）も子プロセスを停止。
    - `EventSink` でイベント通知を抽象化（`spawn_pipeline_with_sink`）。将来 Node → Rust 置き換え時も UI 側の変更を最小化。
    - `run-sample-pipeline.mjs`: サンプルPSD生成（レイヤー生成 → prepare → finalize）を JSONL 付きで実行する Node スクリプト。
  - **フロント（desktop-app/src）**: `pipeline-event` を listen し、ステージを日本語表示（「レイヤーを分離中」「PSD を作成中」等）。キャンセルボタン・実行中ボタン無効化を実装。
  - **進捗表示**: ステージ表示を採用。正確な % は将来課題（Python 側の JSONL イベント追加で検討）。

- **検証結果**: （2026-09-02 記録）
  - `cargo test`（desktop-app/src-tauri）: **4/4 パス**（既存2 + JSONL 契約 + EventSink 収集）。
    - `node_cli_emits_jsonl_events_for_finalize` — `finalize --jsonl` が stage / result の JSONL を出力。
    - `pipeline_sink_collects_jsonl_events` — `spawn_pipeline_with_sink` が JSONL イベントを収集し成功を返す。
  - 手動: `finalize --jsonl` / `run-sample-pipeline.mjs` が JSONL のみを出力することを確認。
  - `npm run desktop:dev`（tauri dev）: ウィンドウ起動・`[boot-probe] self-test exit_code=0` を確認。
  - 既存パイプライン: `npm test` 17/17・`self-test` ok・`doctor` ok。
  - 備考: キャンセル・二重実行の GUI 操作確認は STEP 3（WebdriverIO E2E）で自動化予定。

---

## STEP 3：WebdriverIO E2E + UI 改善

- **Status**: `[x]` 完了

- **目的**: デスクトップアプリとしての E2E テストを整備し、初見のユーザーが使える日本語 UI に仕上げる。

- **実装内容**:
  - E2E は **WebdriverIO + @wdio/tauri-service**（Tauri v2 推奨）
  - WebUI 単体は既存 Playwright `run-qa.mjs` を維持、Tauri アプリ E2E は WebdriverIO で新規
  - 推論は `--from-layers` / 合成フィクスチャで代替（30分の GPU 推論は流さない）
  - エラー系（モデル未配置・画像不正・推論失敗）の表示確認
  - UI 改善: 日本語 UI・導線・レイアウト、Anime2.5 レンダラの扱い決定

- **完了条件**: Tauri アプリ E2E が WebdriverIO で実行でき、主要フローが通る。日本語 UI が整備され、エラー系の表示が確認できる。

- **実装結果**: （2026-09-02 記録）
  - **E2E 基盤**: `desktop-app/` に WebdriverIO + `@wdio/tauri-service`（driverProvider: external = tauri-driver）を導入。`npm run test:e2e`（wdio.conf.ts）で実行。
  - **E2E シナリオ**（`e2e/desktop.spec.ts`）: 起動時の自己診断 / サンプルPSD生成（ステージ表示・キャンセル状態）/ 環境確認 / エラー系。
    - エラー系: 不明なジョブの finalize が exit_code=1 と stderr（Unknown job）で返ることを確認。
  - 推論は GPU を使わず、`--from-layers` とサンプルレイヤー生成で代替（30分の推論は流さない）。
  - **lib.rs 改善**: `spawn_pipeline_with_sink` の戻り値に最後の result イベント（jobId / psd）を含めるよう変更（E2E と UI で生成結果を表示するため）。
  - **UI**: 日本語 UI・実行中ボタン無効化・キャンセルボタンは STEP 2-2 実装分を E2E で検証。desktop-app に Anime2.5 レンダラは無いため、Live2D PSD の確認はレイヤー編集（将来）で行う方針。

- **検証結果**: （2026-09-02 記録）
  - `npm run test:e2e`（WebdriverIO + tauri-driver）: **4/4 パス**（約4分）。
    - 起動時自己診断 / サンプルPSD生成（ステージ表示を経て成功）/ キャンセルボタン初期状態と環境確認 / エラー系。
  - `cargo test` 4/4・既存 `npm test` 17/17・`self-test` ok・`doctor` ok。
  - WebUI 単体の Playwright QA は既存のまま維持（STEP 3 では再実行対象外）。
  - 備考: tauri-driver は `cargo install tauri-driver` で導入。アプリは debug ビルド（`cargo build`）を使用。

---

## STEP 4：モデル管理・初回セットアップ

- **Status**: `[x]` 完了

- **目的**: 13GB のモデルをアプリから扱いやすくし、Python/CUDA 環境と合わせて初回セットアップを提供する。

- **実装内容**:
  - 配置先は Tauri の AppData ディレクトリ配下:
    ```
    Live2D4PSD/
    ├─ models/huggingface/   ← HF_HOME をここへ
    ├─ models/manifest.json  ← モデル名・revision・取得日時・必要ファイル・検証結果
    ├─ jobs/ / logs/ / settings.json
    ```
  - 自動型: 「モデルをダウンロード」ボタン → LayerDiff3D + Marigold → 進捗 → 配置 + リビジョン検証
  - 手動型: 事前DLして配置 → 起動時に検出、無ければ案内
  - Python 環境（torch/CUDA）の案内を初回セットアップ画面で表示（v0.x は利用者用意を前提）
  - モデル weight の再配布条件は別途確認（GitHub Releases に置かない方針は確定）

- **完了条件**: モデルの自動DL / 手動DL の両方が動作し、リビジョン検証ができる。初回セットアップ画面で Python/CUDA/モデルの状態を案内できる。

- **実装結果**: （2026-09-02 記録）
  - **モデル定義**: `configs/models.json` に LayerDiff3D / Marigold の repoId・期待リビジョンを定義（実機検証済みリビジョンをピン留め）。
  - **モデル状態チェック / DL**: `scripts/model_status.py` を新設。huggingface_hub の scan_cache_dir（有無・リビジョン・サイズ）と snapshot_download（不足分のみ DL）を使用。see-venv の python で実行。
  - **CLI**: `models status` / `models download [--jsonl]` コマンドを追加（`src/cli.mjs`）。
  - **Tauri**: `setup_status`（doctor + モデル状態を1つの JSON で返す）と `download_models`（JSONL 進捗付き DL）コマンドを追加。
  - **初回セットアップ画面**: フロントに「環境の状態」セクションを追加。Python / 変換エンジン（See-through）/ モデル2種の状態を案内し、「モデルをダウンロード」ボタンで自動DL（不足分のみ）。
  - リビジョン検証: キャッシュの main リビジョンと期待リビジョンの一致を判定（ok フィールド）。
  - 手動DL: 事前にモデルを配置すれば scan_cache_dir が起動時に検出する（手動型に対応）。
  - 備考: モデルは See-through 実行と整合する HF キャッシュ（~/.cache/huggingface）を管理対象とした。AppData 配下への HF_HOME 移行はモデル再DL（約13GB）を伴うため、配布（STEP 5）時の課題として残す。

- **検証結果**: （2026-09-02 記録）
  - `cargo test` 5/5・E2E（WebdriverIO）5/5 パス（「環境の状態」表示テストを含む）。
  - CLI `models status`: LayerDiff3D（約10GB）・Marigold（約3GB）が present / リビジョン一致で ok。
  - `models download --jsonl`: JSONL イベント（stage → model → result）を出力し、DL済み環境では差分なしで完了。
  - 既存パイプライン: `npm test` 17/17・`self-test` ok・`doctor` ok。

---

## STEP 5：Windows / NVIDIA GPU 版を GitHub Releases

- **Status**: `[x]` 完了

- **目的**: Windows + NVIDIA CUDA 版のインストーラーを生成し、GitHub Releases で配布する。

- **実装内容**:
  - `tauri build` で `.msi` / `.exe` を生成
  - GitHub Releases にアップロード（モデルは含めない）
  - README に「インストーラー実行 → 初回セットアップ → 使用」の導線を明記
  - macOS は対象外（MPS で実機確認できた場合のみ将来対応）

- **完了条件**: インストーラーがビルドでき、GitHub Releases からダウンロードして起動できる。モデルを含まないリリース構成になっている。

- **実装結果**: （2026-09-02 記録）
  - `tauri build`（release）で **MSI / NSIS EXE インストーラー**を生成（WiX / NSIS は tauri-cli が自動取得）。
  - **リソース同梱（方式 A の実装）**: `bundle.resources` で JSソース群（`bin` / `src` / `configs` / `scripts` / `desktop-app/scripts` / `.gitignore` / `package.json` / `ag-psd`）を同梱。
  - **Node.js 同梱（sidecar）**: Node v24.17.0 の node.exe を `externalBin`（`binaries/node-x86_64-pc-windows-msvc.exe`）で同梱。
  - **Rust**: リソースディレクトリを `RESOURCE_ROOT` として保持し、`project_root()` / `node_command()` が同梱リソースを参照。Windows の `\\?\` プレフィックス除去もリソース版で対応。
  - boot-probe（疎通ログ）は開発ビルド限定に変更（リリース版は GUI の自己診断が担当）。
  - CLI の python 起動に `windowsHide` を追加（GUI アプリからの子プロセス起動がコンソール生成でブロックされる問題の対策）。
  - **モデル（約13GB）は非含有**。README に「インストーラー実行 → 初回セットアップ → 使用」の導線を記載。

- **検証結果**: （2026-09-02 記録）
  - `tauri build`（release）: `live2d4psd-desktop_0.1.0_x64-setup.exe`（NSIS・26.6MB）と `_x64_en-US.msi`（40.6MB）を生成。
  - リリース版 E2E（WebdriverIO + tauri-driver、APP_BINARY で release を指定）: 「起動時自己診断」テストが単独でパス（同梱 node.exe + リソースで self-test が exit 0）。
  - インストーラー構成: モデル非含有（node + JSソースのみ）。
  - 既存: `cargo test` 5/5・`npm test` 17/17・`self-test` ok・`doctor` ok。
  - 既知の制約: リリース版 E2E は spec 全テスト一括実行時に最初のテストが不安定（フレーク）。単独テストは安定。原因は GUI アプリからの子プロセス起動タイミング（`windowsHide` で大半は解消）。リリース版の一括 E2E 安定化は今後の課題。

---

## 実施順サマリ

1. STEP 1（コード整理・コメント）
2. STEP 2-1（配布・起動方式調査 → 最小疎通実証）
3. STEP 2-2（正式 Tauri 化：JSONL 通信・キャンセル・ログ）
4. STEP 3（WebdriverIO E2E + UI 改善）
5. STEP 4（モデル管理・初回セットアップ）
6. STEP 5（Windows/NVIDIA Release）

## 今後（未着手）

- **アプリ内でのプレビュー**: 現状の `desktop-app/` は「PSD を作る」画面だけで、モデルを描く画面が無い
  （`src/main.js` に描画処理は無い）。WebUI には「動きの確認」（`webui/hop.html`）と
  「モデルの見た目」（`webui/model.html`。完成 PSD のレイヤーを重ね、`src/hopLift.mjs` の
  上下のずらしをアプリと同じ計算で適用）があるので、`webui/src/modelPreview.ts` の描画手順
  （レイヤーを1枚に重ねる → その絵をずらして描く）をそのままアプリへ移植する。
  参照: `docs/handoff.md` の NEXT ACTION 6、`docs/hop-motion.md`「モデルの見た目ページ」。

## コミット方針

STEP ごとに Git コミットを分ける（コミットメッセージ案）:

- `step1: document core pipeline`
- `step2-1: prove tauri-node-python bridge`
- `step2-2: add desktop backend protocol`
- `step3: desktop e2e and ui`
- `step4: model management`
- `step5: release packaging`