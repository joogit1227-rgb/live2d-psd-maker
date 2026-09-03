// WebdriverIO 設定（desktop-app E2E、STEP 3）。
// @wdio/tauri-service が tauri-driver（external）と Edge WebDriver を管理し、
// アプリを起動して制御する。アプリのバイナリは APP_BINARY 環境変数で切り替え可能
// （既定: debug ビルド。リリース版の検証は APP_BINARY で release を指定）。
const appBinaryPath =
  process.env.APP_BINARY ||
  "./src-tauri/target/debug/still2rig-psd-desktop.exe";

export const config = {
  runner: "local",
  specs: ["./e2e/**/*.spec.ts"],
  exclude: [],
  maxInstances: 1,
  capabilities: [
    {
      browserName: "tauri",
      "tauri:options": {
        application: appBinaryPath,
      },
    },
  ],
  services: [
    [
      "@wdio/tauri-service",
      {
        appBinaryPath,
        driverProvider: "embedded",
        autoInstallTauriDriver: false,
        autoDownloadEdgeDriver: true,
        captureBackendLogs: false,
        captureFrontendLogs: false,
      },
    ],
  ],
  logLevel: "error",
  framework: "mocha",
  mochaOpts: {
    ui: "bdd",
    timeout: 180000,
    ...(process.env.WDIO_GREP ? { grep: process.env.WDIO_GREP } : {}),
  },
  reporters: ["spec"],
  waitforTimeout: 30000,
};

