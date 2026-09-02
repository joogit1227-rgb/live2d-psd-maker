// デスクトップアプリの E2E テスト（WebdriverIO + tauri-driver）。
// 対象: target/debug/still2rig-psd-desktop.exe（wdio.conf.ts で指定）
// シナリオ: 起動時の自己診断 / サンプルPSD生成（ステージ表示付き）
import { $, browser, expect } from "@wdio/globals";

// withGlobalTauri で注入される window.__TAURI__ の最小限の型宣言（テストから invoke を直接呼ぶため）。
declare global {
  interface Window {
    __TAURI__?: {
      core: {
        invoke: (
          command: string,
          args?: Record<string, unknown>,
        ) => Promise<unknown>;
      };
    };
  }
}

describe("Still2Rig PSD デスクトップアプリ（E2E）", () => {
  it("起動時に自己診断が自動実行され、成功を表示する", async () => {
    const status = await $("#status");
    await status.waitForExist({ timeout: 20000 });

    await browser.waitUntil(
      async () => {
        const text = await status.getText();
        return text === "成功しました" || text === "エラー";
      },
      {
        timeout: 60000,
        timeoutMsg: `自己診断が完了しない（status=${await status.getText()}）`,
      },
    );

    expect(await status.getText()).toBe("成功しました");
    const result = await $("#result");
    const text = await result.getText();
    expect(text).toContain("終了コード: 0");
    expect(text).toContain('"ok": true');
  });

  it("サンプルPSD生成を実行すると、ステージ表示を経て成功する", async () => {
    // 前のテストで自己診断が終わり、ボタンが有効になっているはず。
    const sampleButton = await $("#btn-sample");
    await sampleButton.waitForEnabled({ timeout: 30000 });
    await sampleButton.click();

    const status = await $("#status");
    // 処理中はステージ表示（日本語）または処理中メッセージになる。
    await browser.waitUntil(
      async () => {
        const text = await status.getText();
        return (
          text === "PSD の生成に成功しました" ||
          text === "キャンセルしました" ||
          text === "エラー"
        );
      },
      {
        timeout: 120000,
        timeoutMsg: `サンプルPSD生成が完了しない（status=${await status.getText()}）`,
      },
    );

    expect(await status.getText()).toBe("PSD の生成に成功しました");
    const result = await $("#result");
    const text = await result.getText();
    expect(text).toContain("desktop-sample");
    expect(text).toContain('"ok": true');

    // 実行完了後、キャンセルボタンは無効に戻る。
    const cancelButton = await $("#btn-cancel");
    expect(await cancelButton.isEnabled()).toBe(false);
  });

  it("キャンセルボタンは初期状態で無効、自己診断ボタンで環境確認を実行できる", async () => {
    const cancelButton = await $("#btn-cancel");
    await cancelButton.waitForExist({ timeout: 15000 });
    expect(await cancelButton.isEnabled()).toBe(false);

    const doctorButton = await $("#btn-doctor");
    await doctorButton.waitForEnabled({ timeout: 15000 });
    await doctorButton.click();

    const status = await $("#status");
    await browser.waitUntil(
      async () => {
        const text = await status.getText();
        return text === "成功しました" || text === "エラー";
      },
      { timeout: 60000, timeoutMsg: "環境確認が完了しない" },
    );
    expect(await status.getText()).toBe("成功しました");
    const result = await $("#result");
    const text = await result.getText();
    expect(text).toContain('"ok": true');
  });

  it("エラー系: Rust 側のエラー（不明なジョブ）がフロントへ返る", async () => {
    // run_cli は「CLI プロセス」を実行して CliOutput（exit_code / stdout / stderr）を返す。
    // 不明なジョブでは exit_code=1 で、stderr に "Unknown job" が含まれるはず。
    const output = (await browser.executeAsync((done) => {
      window.__TAURI__?.core
        .invoke("run_cli", { args: ["finalize", "missing-job-e2e"] })
        .then((result: unknown) =>
          done(result as { exit_code: number; stdout: string; stderr: string }),
        )
        .catch((error: unknown) => done({ invokeError: String(error) }));
    })) as { exit_code?: number; stdout?: string; stderr?: string; invokeError?: string };
    const text = JSON.stringify(output).toLowerCase();
    expect(text).toContain("unknown job");
    if (output.invokeError === undefined) {
      expect(output.exit_code).not.toBe(0);
    }
  });

  it("環境の状態: Python / 変換エンジン / モデルの状態が表示される", async () => {
    const python = await $("#setup-python");
    await python.waitForExist({ timeout: 20000 });
    await browser.waitUntil(
      async () => {
        const text = await python.getText();
        return text.includes("利用できます") || text.includes("見つかりません");
      },
      { timeout: 60000, timeoutMsg: "環境の状態が更新されない" },
    );
    expect(await python.getText()).toContain("利用できます");

    const engine = await $("#setup-engine");
    expect(await engine.getText()).toContain("変換エンジン");

    const layer = await $("#setup-model-layerdiff3d");
    expect(await layer.getText()).toContain("レイヤー分離モデル");

    const summary = await $("#setup-summary");
    expect(await summary.getText()).toContain("すべて利用できる状態です");
  });
});
