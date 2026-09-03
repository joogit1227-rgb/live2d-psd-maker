// embedded driver での単発 invoke 確認。
// @wdio/tauri-service embedded では invoke を伴う操作の後に WebDriver セッションが
// 止まる未解決報告があるため、軽量で副作用のない cancel_pipeline を1回だけ呼び、
// その後に DOM 操作 / script 実行ができることを確認する。
import { $, browser, expect } from "@wdio/globals";

describe("invoke check (embedded, single invoke)", () => {
  it("cancel_pipeline を1回 invoke した後も DOM 操作ができる", async () => {
    // 1) Tauri invoke を1回だけ実行（実行中のパイプラインがなければ何もしない）
    //    __TAURI__ は withGlobalTauri で注入される。無い場合は明確に失敗させる。
    const result = (await browser.execute(() => {
      if (!window.__TAURI__) {
        throw new Error("window.__TAURI__ is not available");
      }
      return window.__TAURI__.core.invoke("cancel_pipeline");
    })) as unknown;
    console.log("[invoke] cancel_pipeline -> " + JSON.stringify(result));
    expect(result).toEqual(null); // Rust の Ok(()) は null として返る

    // 2) invoke 後も script 実行（document.title 取得）ができる
    const title = await browser.getTitle();
    console.log("[invoke] title after invoke=" + title);
    expect(title.length).toBeGreaterThan(0);

    // 3) invoke 後も DOM 操作（#status の取得）ができる
    const statusText = await $("#status").getText();
    console.log("[invoke] #status text=" + statusText);
    expect(statusText.length).toBeGreaterThan(0);
  });
});
