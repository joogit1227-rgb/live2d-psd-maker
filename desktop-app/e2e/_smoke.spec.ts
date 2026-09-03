// embedded driver 疎通用 smoke check。
// URL が about:blank ではないこと / title / 主要 DOM の存在だけを確認する。
// invoke は一切実行しない（@wdio/tauri-service embedded では invoke 後にセッションが
// 止まる未解決報告があるため、DOM 単体での疎通を先に固める）。
import { $, browser, expect } from "@wdio/globals";

describe("smoke check (embedded, no invoke)", () => {
  it("URL が about:blank ではなく、title と主要 DOM が取得できる", async () => {
    const url = await browser.getUrl();
    console.log("[smoke] url=" + url);
    expect(url).not.toBe("about:blank");
    expect(url).toMatch(/^(tauri|http)/);

    const title = await browser.getTitle();
    console.log("[smoke] title=" + title);
    expect(title.length).toBeGreaterThan(0);

    for (const sel of ["#status", "#btn-sample", "#btn-cancel"]) {
      const exists = await $(sel).isExisting();
      console.log(`[smoke] ${sel} exists=` + exists);
      expect(exists).toBe(true);
    }
  });
});
