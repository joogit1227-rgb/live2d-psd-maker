// デスクトップアプリ UI: Rust 側のコマンド（run_cli / run_sample_pipeline / cancel_pipeline）を呼び出し、
// JSONL イベント（pipeline-event）を受信してステージ表示を行う。
// 用語は内部実装（job・manifest 等）を画面に出さない方針に合わせている。
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

// ステージ名 → 初見で分かる日本語表示
const STAGE_LABELS = {
  layer_generate: "サンプルレイヤーを作成中",
  prepare: "入力画像を準備中",
  finalize: "PSD を作成中",
  model_loading: "モデルを読み込み中",
  model_download: "モデルをダウンロード中",
  inference: "レイヤーを分離中",
  psd_assembly: "PSD を作成中",
  layer_normalize: "レイヤーを整理中",
  psd_build: "PSD を組み立て中",
  qa: "品質を確認中",
};

const statusNode = document.querySelector("#status");
const resultNode = document.querySelector("#result");
const cancelButton = document.querySelector("#btn-cancel");

// 環境の状態（初回セットアップ画面）の表示要素
const setupNodes = {
  python: document.querySelector("#setup-python"),
  engine: document.querySelector("#setup-engine"),
  layerdiff3d: document.querySelector("#setup-model-layerdiff3d"),
  marigold: document.querySelector("#setup-model-marigold"),
};
const setupSummary = document.querySelector("#setup-summary");
const modelsDownloadButton = document.querySelector("#btn-models-download");

function setStatus(text) {
  statusNode.textContent = text;
}

function render(output) {
  resultNode.textContent = [
    `終了コード: ${output.exit_code}`,
    output.stdout || "(標準出力なし)",
    output.stderr ? `--- 標準エラー ---\n${output.stderr}` : "",
  ].join("\n");
}

let busy = false;

function setBusy(value) {
  busy = value;
  for (const button of document.querySelectorAll(".actions button")) {
    button.disabled = value;
  }
  cancelButton.disabled = !value;
}

async function runCli(args) {
  setStatus("実行中…");
  setBusy(true);
  try {
    const output = await invoke("run_cli", { args });
    render(output);
    setStatus(output.exit_code === 0 ? "成功しました" : `終了コード ${output.exit_code}`);
  } catch (error) {
    setStatus("エラー");
    resultNode.textContent = String(error);
  } finally {
    setBusy(false);
  }
}

async function runSamplePipeline() {
  setStatus("サンプルPSDを生成中…");
  setBusy(true);
  try {
    const output = await invoke("run_sample_pipeline");
    resultNode.textContent = JSON.stringify(output, null, 2);
    setStatus(output.cancelled ? "キャンセルしました" : "PSD の生成に成功しました");
  } catch (error) {
    setStatus("エラー");
    resultNode.textContent = String(error);
  } finally {
    setBusy(false);
  }
}

async function cancelPipeline() {
  try {
    await invoke("cancel_pipeline");
    setStatus("キャンセルを送信しました");
  } catch (error) {
    setStatus("エラー");
    resultNode.textContent = String(error);
  }
}

// サイズを「GB」表記にする。
function formatBytes(bytes) {
  if (!bytes) return "不明";
  return `${(bytes / 1024 ** 3).toFixed(1)}GB`;
}

// doctor とモデル状態（setup_status の結果）を「環境の状態」に反映する。
function renderSetup(status) {
  const doctor = status.doctor || {};
  const checks = doctor.checks || {};
  const python = checks.python || {};
  const engine = checks.localSeeThrough || {};

  setupNodes.python.textContent = python.ok
    ? `Python: 利用できます（${python.version || "確認済み"}）`
    : "Python: 見つかりません";
  setupNodes.engine.textContent = engine.ok
    ? "変換エンジン: 準備完了"
    : "変換エンジン: 未準備（上の「環境確認」を実行してください）";

  const models = status.models || {};
  const byId = {};
  for (const model of models.models || []) byId[model.id] = model;
  const layer = byId.layerdiff3d;
  const depth = byId.marigold;
  setupNodes.layerdiff3d.textContent = layer
    ? layer.ok
      ? `レイヤー分離モデル: あります（約${formatBytes(layer.bytes)}）`
      : "レイヤー分離モデル: 未取得（ダウンロードしてください）"
    : "レイヤー分離モデル: 確認できません";
  setupNodes.marigold.textContent = depth
    ? depth.ok
      ? `深度推定モデル: あります（約${formatBytes(depth.bytes)}）`
      : "深度推定モデル: 未取得（ダウンロードしてください）"
    : "深度推定モデル: 確認できません";

  const allReady = doctor.ok === true && models.ok === true;
  setupSummary.textContent = allReady
    ? "すべて利用できる状態です。"
    : "不足がある場合は下のボタンで補えます。";
  setupSummary.classList.toggle("ok", allReady);
}

// 起動時と操作後に、環境の状態（Python / 変換エンジン / モデル）を再取得して表示する。
async function refreshSetup() {
  try {
    const status = await invoke("setup_status");
    renderSetup(status);
  } catch (error) {
    setupSummary.textContent = "環境の状態を確認できませんでした";
  }
}

// モデル（LayerDiff3D / Marigold）を不足分だけダウンロードする。
async function downloadModels() {
  setStatus("モデルをダウンロード中…");
  modelsDownloadButton.disabled = true;
  setBusy(true);
  try {
    const output = await invoke("download_models");
    resultNode.textContent = JSON.stringify(output, null, 2);
    setStatus(
      output.result && output.result.ok
        ? "モデルの準備ができました"
        : "モデルの確認をしてください",
    );
    await refreshSetup();
  } catch (error) {
    setStatus("エラー");
    resultNode.textContent = String(error);
  } finally {
    modelsDownloadButton.disabled = false;
    setBusy(false);
  }
}

window.addEventListener("DOMContentLoaded", () => {
  document.querySelector("#btn-self-test").addEventListener("click", () => runCli(["self-test"]));
  document.querySelector("#btn-doctor").addEventListener("click", () => runCli(["doctor", "--json"]));
  document.querySelector("#btn-sample").addEventListener("click", () => runSamplePipeline());
  cancelButton.addEventListener("click", () => cancelPipeline());
  modelsDownloadButton.addEventListener("click", () => downloadModels());

  // 実行中タスクのステージ遷移（JSONL イベント）を受信して表示する。
  void listen("pipeline-event", (event) => {
    const payload = event.payload;
    if (payload && payload.type === "stage") {
      setStatus(STAGE_LABELS[payload.stage] || "処理中…");
    } else if (payload && payload.type === "model") {
      setStatus(`モデルを取得中: ${payload.name}`);
    }
  });

  // 起動時に自己診断を自動実行して、Node CLI への疎通を確認する。
  runCli(["self-test"]);
  // 環境の状態（Python / 変換エンジン / モデル）を表示する。
  refreshSetup();
});

