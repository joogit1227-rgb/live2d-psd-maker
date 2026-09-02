// 最小疎通 UI: Rust 側の run_cli / run_sample コマンドを呼び出し、結果を表示する。
// 用語は内部実装（job・manifest 等）を画面に出さない方針に合わせている。
const { invoke } = window.__TAURI__.core;

const statusNode = document.querySelector("#status");
const resultNode = document.querySelector("#result");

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

async function runCli(args) {
  setStatus("実行中…");
  try {
    const output = await invoke("run_cli", { args });
    render(output);
    setStatus(output.exit_code === 0 ? "成功しました" : `終了コード ${output.exit_code}`);
  } catch (error) {
    setStatus("エラー");
    resultNode.textContent = String(error);
  }
}

async function runSample() {
  setStatus("サンプルPSDを生成中…");
  try {
    const output = await invoke("run_sample");
    resultNode.textContent = JSON.stringify(output, null, 2);
    setStatus(output.ok ? "PSD の生成に成功しました" : "生成に失敗しました");
  } catch (error) {
    setStatus("エラー");
    resultNode.textContent = String(error);
  }
}

window.addEventListener("DOMContentLoaded", () => {
  document.querySelector("#btn-self-test").addEventListener("click", () => runCli(["self-test"]));
  document.querySelector("#btn-doctor").addEventListener("click", () => runCli(["doctor", "--json"]));
  document.querySelector("#btn-sample").addEventListener("click", () => runSample());
  // 起動時に自己診断を自動実行して、Node CLI への疎通を確認する。
  runCli(["self-test"]);
});

