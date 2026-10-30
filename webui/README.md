# Live2D4PSD built-in preview

This local WebUI is the standard preview surface for PSD files produced by
Live2D4PSD. It is a first-class project feature rather than a bundled
character demo.

On startup, the local server lists finalized files under the ignored
`.still2rig-psd/jobs/*/output/*.psd` directories and automatically opens the
newest result. The selector can switch between earlier results or refresh the
list while the server remains open.

## Run from the repository root

```bash
npm run preview
```

Open the printed local URL. A production build and automated browser QA are
also available:

```bash
npm run preview:build
npm run preview:qa
```

Node.js 20.19 or newer is required by the WebUI toolchain.

The preview is desktop-first and listens on `127.0.0.1` by default. Its narrow
layout remains readable and keeps PSD selection before the canvas, but phone
access, touch interaction, and large-PSD memory use are not officially
supported. Do not expose the generated-PSD API to a LAN without reviewing the
privacy implications.

## PSD sources

- Generated PSDs: served only from `.still2rig-psd/jobs/*/output/`
- Local file picker: read in the browser with `File.arrayBuffer()`
- Drag-and-drop: read in the browser without uploading the file

The local server returns a generated-file list without absolute paths and maps
opaque IDs back to known PSD files. It does not provide arbitrary filesystem
browsing. Symlinks in output directories are not served.

## Controls

- Generated-PSD selector and list refresh
- **Layer editor**: list every contract layer (Live2D) with its source PNG,
  show/hide checkboxes, left/right reorder buttons, a double-click solo
  highlight, required-layer missing/empty checks, original-image compare, and a
  "PSDを再生成" button that rebuilds the output PSD through the local write API.
- **Pose split panel**: shows limb candidates (Arm/Leg coarse vs subdivided)
  with quality states, lets the user choose auto/subdivided/coarse, and exposes
  joint-position editing and candidate regeneration.

The layer editor writes `processed/layer-edits.json` (visibility and order) via
the localhost-only API and rebuilds the PSD with the same `buildPsd` / `runQa`
used by the CLI. The original layer files are never deleted.

## Expected PSD structure

The layer editor reads the job's Live2D contract
(`configs/layer-contract.json`) and lists every contract layer with its source
PNG. There is no bundled 2.5D motion renderer; a Live2D-named PSD is inspected
with the layer editor and pose split panel.

This preview does not replace Live2D4PSD structural QA.

## Privacy and licensing

No character artwork or sample PSD is included. Browser QA generates synthetic
layers at runtime and stores fixtures under the ignored
`.still2rig-psd/webui-qa/` directory.

## Motion preview (hop)

`npm run preview` also serves a "動きの確認" page (`/hop.html`, linked from the
PSD preview header). It plays the frames rendered by PSD2Live for the `hop`
motion and adds the application-side vertical lift from `src/hopLift.mjs` on
every frame, so the difference between "model motion only" and "lifted" is
visible in one screen.

- Frames are read from `.still2rig-psd/motion-preview/<set>/` (`frames.json` +
  `rig/*.png`, written at 60 fps by `render-hop-preview.mjs` in the ignored portable
  folder; at 20 fps the fast parts stepped by more than 30 px per frame).
  Override the location with `LIVE2D4PSD_HOP_PREVIEW_ROOT`.
- `GET /api/hop-preview` lists sets; `GET /api/hop-preview/<set>/<file>.png`
  serves frames. Both validate the set and file names and refuse anything
  outside the set's `rig/` directory.
- The "実際のアプリと同じように持ち上げる" checkbox adds the lift; clearing it
  shows the model motion alone. When no set exists, the page hides the settings
  panel and shows only the export guidance instead of disabled controls.
- Browser QA: `npm run preview:qa:hop`. If the installed Playwright browser
  revision differs from the pinned one, run it with `HOP_PREVIEW_QA_CHROMIUM` set
  to a Chromium/Chrome executable, or point `PLAYWRIGHT_BROWSERS_PATH` at a
  directory that already contains the expected revision.

---

## 日本語

このWebUIは、Live2D4PSDで生成したLive2D命名PSDをすぐに確認するための正式な
ローカルプレビュー機能です。キャラクターを同梱するデモではありません。

リポジトリ直下で次を実行します。

```bash
npm run preview
```

起動するとGit管理外の`.still2rig-psd/jobs/*/output/*.psd`を検索し、一覧の先頭
（最新）のPSDを自動選択します。セレクトボックスで過去の生成結果へ切り替えられ、
サーバーを起動したまま一覧を更新できます。

右側の「レイヤーを編集」パネルで、Live2D契約（`configs/layer-contract.json`）の
レイヤー一覧を表示します。表示/非表示の切替、前後順の変更、単独表示（ダブル
クリック）、必須レイヤーの不足/空チェック、「PSDを再生成」による再組み立てが
できます。「ポーズ分割」パネルでは腕・脚の採用方法（自動/細分化/粗い）と関節位置
の編集、candidate再生成を行えます。

2.5Dのモーション再生機能は含みません（旧 Anime2.5 モーションビューは削除済み）。
ただしヘッダーの「動きの確認」（`/hop.html`）では、PSD2Live が書き出した `hop` のフレームを
再生し、アプリ側の上下のずらし（`src/hopLift.mjs`）を足した見え方を確認できます。
「実際のアプリと同じように持ち上げる」のチェックを外すと、ずらし無し（モデルの中の動きだけ）に
なるので、跳ね方を同じ画面で見比べられます。フレームは毎秒60コマで書き出したものを使います
（20コマでは速い区間が1コマ30px以上跳び、実機よりカクついて見えるため）。まだ書き出していない
ときは設定を並べず、書き出し手順の案内だけを表示します。

このプレビューはデスクトップブラウザ向けで、既定では`127.0.0.1`だけで待ち受けます。
狭い画面でも読み込み導線は表示されますが、スマートフォンからの接続、タッチ操作、
大容量PSDのメモリ使用量は正式対応・実機検証の対象外です。

PSD、合成QA素材、スクリーンショットはすべてGit管理外に保存されます。
