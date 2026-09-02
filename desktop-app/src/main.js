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
  inference: "レイヤーを分離中",
  psd_assembly: "PSD を作成中",
  layer_normalize: "レイヤーを整理中",
  psd_build: "PSD を組み立て中",
  qa: "品質を確認中",
};

const statusNode = document.querySelector("#status");
const resultNode = document.querySelector("#result");
const cancelButton = document.querySelector("#btn-cancel");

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

window.addEventListener("DOMContentLoaded", () => {
  document.querySelector("#btn-self-test").addEventListener("click", () => runCli(["self-test"]));
  document.querySelector("#btn-doctor").addEventListener("click", () => runCli(["doctor", "--json"]));
  document.querySelector("#btn-sample").addEventListener("click", () => runSamplePipeline());
  cancelButton.addEventListener("click", () => cancelPipeline());

  // 実行中タスクのステージ遷移（JSONL イベント）を受信して表示する。
  void listen("pipeline-event", (event) => {
    const payload = event.payload;
    if (payload && payload.type === "stage") {
      setStatus(STAGE_LABELS[payload.stage] || "処理中…");
    }
  });

  // 起動時に自己診断を自動実行して、Node CLI への疎通を確認する。
  runCli(["self-test"]);
});

