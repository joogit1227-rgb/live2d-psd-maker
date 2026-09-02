// WebdriverIO 設定（desktop-app E2E、STEP 3）。
// @wdio/tauri-service が tauri-driver（external）と Edge WebDriver を管理し、
// アプリ（target/debug/still2rig-psd-desktop.exe）を起動して制御する。
export const config = {
  runner: "local",
  specs: ["./e2e/**/*.spec.ts"],
  exclude: [],
  maxInstances: 1,
  capabilities: [
    {
      browserName: "tauri",
      "tauri:options": {
        application: "./src-tauri/target/debug/still2rig-psd-desktop.exe",
      },
    },
  ],
  services: [
    [
      "@wdio/tauri-service",
      {
        appBinaryPath: "./src-tauri/target/debug/still2rig-psd-desktop.exe",
        driverProvider: "external",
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
  },
  reporters: ["spec"],
  waitforTimeout: 30000,
};
