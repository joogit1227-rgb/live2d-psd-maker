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

// 画像変換（ファイル選択 → See-through → PSD）の要素
const openImageButton = document.querySelector("#btn-open-image");
const convertButton = document.querySelector("#btn-convert");
const cancelConvertButton = document.querySelector("#btn-cancel-convert");
const convertStatusNode = document.querySelector("#convert-status");
const convertImageNode = document.querySelector("#convert-image");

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

// ===== 画像変換（ファイル選択 → See-through → PSD）=====

let selectedImagePath = null;
let converting = false;

function setConvertStatus(text) {
  convertStatusNode.textContent = text;
}

// 変換中は全ボタンを無効化し、変換用キャンセルのみ有効にする。
function setConverting(value) {
  converting = value;
  setBusy(value);
  cancelConvertButton.disabled = !value;
  if (!value) {
    openImageButton.disabled = false;
    convertButton.disabled = !selectedImagePath;
  }
}

// ファイル選択ダイアログの戻り値から画像パスを取り出す（形式の揺れに対応）。
function extractImagePath(selected) {
  if (!selected) return null;
  if (typeof selected === "string") return selected;
  if (Array.isArray(selected)) {
    for (const item of selected) {
      const path = extractImagePath(item);
      if (path) return path;
    }
    return null;
  }
  if (typeof selected === "object" && typeof selected.path === "string") {
    return selected.path;
  }
  return null;
}

// 画像ファイルの選択（OS のファイル選択ダイアログ）。
async function openImageDialog() {
  if (converting) return;
  try {
    const selected = await invoke("plugin:dialog|open", {
      options: {
        multiple: false,
        title: "変換する画像を選択",
        filters: [
          { name: "画像ファイル", extensions: ["png", "jpg", "jpeg", "webp"] },
        ],
      },
    });
    const imagePath = extractImagePath(selected);
    if (imagePath) {
      selectedImagePath = imagePath;
      convertImageNode.textContent = `選択した画像: ${imagePath}`;
      convertButton.disabled = false;
      setConvertStatus("画像を選択しました。「変換を開始」を押してください。");
    } else {
      setConvertStatus("画像が選ばれませんでした（キャンセル）。");
    }
  } catch (error) {
    setConvertStatus("画像の選択に失敗しました");
    convertImageNode.textContent = String(error);
  }
}

// 画像 → See-through（約30分）→ PSD の変換を実行する。
async function startConversion() {
  if (!selectedImagePath || converting) return;
  setConverting(true);
  const jobId = `convert-${Date.now()}`;
  try {
    // 1. 入力の準備（検証・ジョブ作成）
    setConvertStatus("入力画像を準備中…");
    await invoke("run_cli", {
      args: ["prepare", selectedImagePath, "--name", jobId],
    });

    // 2. See-through 推論（約30分。進捗は pipeline-event でステージ表示）
    setConvertStatus("レイヤー分離を実行中（目安 30分）…");
    const runResult = await invoke("run_pipeline", {
      args: ["run", jobId, "--backend", "local", "--jsonl"],
    });
    if (runResult && runResult.cancelled) {
      setConvertStatus("キャンセルしました");
      return;
    }
    if (runResult && runResult.exitCode !== 0) {
      setConvertStatus("レイヤー分離に失敗しました");
      return;
    }

    // 3. PSD 組み立て
    setConvertStatus("PSD を作成中…");
    const finalizeResult = await invoke("run_pipeline", {
      args: ["finalize", jobId, "--jsonl"],
    });
    if (finalizeResult && finalizeResult.cancelled) {
      setConvertStatus("キャンセルしました");
      return;
    }
    if (finalizeResult && finalizeResult.exitCode !== 0) {
      setConvertStatus("PSD の作成に失敗しました");
      return;
    }

    setConvertStatus("PSD の作成が完了しました");
    resultNode.textContent = JSON.stringify(
      { jobId, result: finalizeResult.result || null },
      null,
      2,
    );
  } catch (error) {
    setConvertStatus("変換に失敗しました");
    convertImageNode.textContent = String(error);
  } finally {
    setConverting(false);
  }
}

// 実行中の変換（See-through 推論など）をキャンセルする。
async function cancelConversion() {
  try {
    await invoke("cancel_pipeline");
    setConvertStatus("キャンセルを送信しました");
  } catch (error) {
    setConvertStatus("キャンセルに失敗しました");
    convertImageNode.textContent = String(error);
  }
}

window.addEventListener("DOMContentLoaded", () => {
  document.querySelector("#btn-self-test").addEventListener("click", () => runCli(["self-test"]));
  document.querySelector("#btn-doctor").addEventListener("click", () => runCli(["doctor", "--json"]));
  document.querySelector("#btn-sample").addEventListener("click", () => runSamplePipeline());
  cancelButton.addEventListener("click", () => cancelPipeline());
  modelsDownloadButton.addEventListener("click", () => downloadModels());
  openImageButton.addEventListener("click", () => openImageDialog());
  convertButton.addEventListener("click", () => startConversion());
  cancelConvertButton.addEventListener("click", () => cancelConversion());

  // 実行中タスクのステージ遷移（JSONL イベント）を受信して表示する。
  void listen("pipeline-event", (event) => {
    const payload = event.payload;
    if (payload && payload.type === "stage") {
      const label = STAGE_LABELS[payload.stage] || "処理中…";
      setStatus(label);
      if (converting) setConvertStatus(label);
    } else if (payload && payload.type === "model") {
      setStatus(`モデルを取得中: ${payload.name}`);
    }
  });

  // 起動時に自己診断を自動実行して、Node CLI への疎通を確認する。
  runCli(["self-test"]);
  // 環境の状態（Python / 変換エンジン / モデル）を表示する。
  refreshSetup();
});

