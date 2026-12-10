# Handoff: 開発引き継ぎ資料

> 2026-10-31 追加：**上着を体に合わせた（クリップ方式を採用し、公開版を差し替え）**。
> 「元の肩幅・ウエストのくびれ・胴のシルエットを保ち、肩を落とさず、袖や身頃を横に膨らませず、
> 布の厚みと着用に必要な最小限のゆとりだけ」を満たすため、`art-clip.mjs` のゆとりを
> **8px → 3px**（肩・袖・裾・身頃すべて。身頃は胸 x475/791 → 裾 x502/763）に詰めました。
> 前開きのすき間の埋め方も、行ごとに濃さが変わって縞に見えたため**一様な薄い陰**に変更。
> 受入基準は **5/5 PASS**（`art-fit-check.mjs`）: 袖口 −27/−13px・裾 **+6px**・体の外 **4.5%**・
> すき間 **25px²**。切り抜き後は **1280×1280** なので `part add` に `--scale` は付けず、
> 3回（袖L→袖R→身頃）で **48層**・`ok`/`originalLayersExact`/`structuralPass` true・
> `overlapsFacePixels` **0** → `publish-final` は `warnings: []`、`manifest.psd.layerCount` **48**・
> `adoptedFrom.report` は今回の `overshirt-clip/psd/step3-body/report.json`。
> 袖を ±14° 回す試しでも **Tシャツの色が出た画素 0**（肌 718px＝袖が退いたぶん前腕が見えるだけ）。
> 完成PSDの重ね絵: `.still2rig-psd/clothing/overshirt-clip/psd/step3-body/composite.png`
> （レンダは `.still2rig-psd/_tmp/diag/render-psd.mjs`）。
> 限界: 肩・脇の切れ目は 1px の階段（等倍では見えない）／袖は残る布が細く（左26px・右40px）
> 「肩から肘までの短い袖」に見える／袖の描かれた灰の陰と、前立てもとの紫の小片は絵のまま。
> 45層は画素一致（服以外は変更なし）。手順と数値は `docs/clothing-layers.md`
> 「線画を保ったまま体に合わせる（クリップ方式・採用）」「採用した結果（48層）」。
> 残りは Cubism のリグ（**トークン待ち**）。`npm test` 171件 pass・`npm run check` ok。
>
> 2026-10-31 追加：**「上着がぶかぶかに見える」を実測で説明した**（`docs/clothing-layers.md`
> 「ぶかぶかに見える理由（2026-10-31 実測）」）。完成48層を測ると、肩幅はほぼ一致（上着 487px /
> 体の肩＋腕 471px）なのに、**袖口は 107px で、その高さの腕 45px の 2.3倍**、**裾は 392px で
> 脚 240px の 1.6倍**。上着の画素の **45.8%**（行ごとの体の外側だけを数えても 31.4%）が
> 体のない所にあり、**袖だけなら 87%** です。
> 原因は (1) `--scale` で合わせたのが胴の幅だけ、(2) **丈を 0.62 倍に詰めた**ぶん幅広・丈短になり、
> いちばん広い行が腕の細い高さに来た、(3) 平らな絵では袖・裾の中の空白を「中の体」と読むが、
> 重ねると余った布に見える。直すなら `ref-underlay.png` の上に描き直すのが確実
> （受け入れ基準: 袖口 ≦ 腕+20px・裾 ≦ 脚+20px・体の外の布 ≦ 20%）。
> 計測: `.still2rig-psd/_tmp/diag/garment-fit.mjs`、画像 `.still2rig-psd/_tmp/diag/garment-fit/`
> （`garment-fit.png` / `sleeve-zoom-left.png` / `hem-zoom.png`）。**PSD・リグ・テストは変更なし**（診断のみ）。
>
> 続けて **「横だけ伸縮して体に合わせる」幾何学ワープを試作**（`.still2rig-psd/_tmp/diag/art-fit.mjs` →
> `.still2rig-psd/clothing/overshirt-fit/`）。受入基準は**全部通りました**（袖口 61/69→**18/20px**、
> 裾 152→**17px**、体の外の布 31.3→**12.2%**、すき間 559→**171px²**）が、**袖と裾のしわ・輪郭線が
> 0.65 倍に潰れて崩れる**ため不採用（`variants-sleeve.png` / `zoom-hem.png`）。圧縮を 0.78 倍に
> 弱めても同じ崩れ方をするので、原因は「絵が体より 1.6〜2.3 倍広い」こと自体で、**描き直し以外に
> 直せません**。描き直し用に **下絵**（`art-fit-guide.mjs` → `fit-guide.png`。灰=体・緑=目標・赤=今の外形）と
> **判定**（`art-fit-check.mjs`。4基準の PASS/FAIL、今の配置は5件すべて FAIL）を用意しました。
>
> さらに **「縮めずに切り抜く」クリップ方式を試作**（`.still2rig-psd/_tmp/diag/art-clip.mjs` →
> `.still2rig-psd/clothing/overshirt-clip/`）。体に沿った形で切り抜き、切り口に輪郭線を足すだけなので
> **しわ・ボタン・前開きは 1px も動かず、線画は崩れません**。**5/5 PASS**（袖口 −22/−8px・
> 裾 16px・体の外 6.3%・すき間 25px²）。前開きの縁と Tシャツの胴のあいだが空いていたぶんは、
> 縁を体の線まで伸ばして塞いだ（534px）。見た目は `clip-preview.png` / `zoom-left-sleeve.png`。
> 限界は肩と脇の切れ目の 1px 階段と、袖が短く見えること。**PSD には入れていません**（未採用）。
> **→ この項の後、ゆとりを片側3pxに詰めた版を採用して48層PSD・公開版まで反映しました（冒頭の項）。**

> 胸の枠 (545,280)–(725,470) は裾（実測 y=636）に届かず、下へ伸ばすと白シャツの前開きをまたぐため、
> 裾専用のワープデフォーマ **`DeformHem`（枠 (420,480)–(850,680)・10×3分割・親は `DeformBust`）** を
> 足す設計にしました。同じ `ParamBust` で、**裾は胸の 30%（±15px に対し ±4.5px）**だけ動きます。
> あからさまに揺らさないための上限で、18px（安全上限）でも裾は 5.4px です。
> 決めた値は `src/bustSway.mjs`（`BUST_HEM_RECT` / `BUST_HEM_LINE` / `BUST_HEM_COLUMNS` /
> `BUST_HEM_FOLLOW` / `BUST_HEM_PROFILE` / `BUST_HEM_LIMIT`、関数は `bustChestBands` / `bustHemBands` /
> `bustHemPx` / `bustWarpBands`＝胸3本＋動かない区間1本＋裾3本の**7本の帯**）。
> `webui/src/modelPreview.ts` は変更なしで裾まで動く（帯が 3本→7本になっただけ）。
> 途中で**470〜480 の帯を抜かすと服に横1本の白い筋が出る**ことが画面で分かったので、
> `bustWarpBands` は動かない区間も1本の帯として返します（テストで「帯のあいだが空かない」を検査）。
> 近似検証: `.still2rig-psd/_tmp/diag/warp-sim.mjs`（完成48層を合成し、胸と裾の枠で**列ごと**に動かす。
> 外側の列は固定＝実機と同じ）。**±15px / ±18px のどれでも裾は 4.5〜6px 動き、服が消えた列 0・
> 折り返す行 0**。裾の下はレギンスなので、裾が上がると見える量が増えるだけで穴になりません。
> 画像 `.still2rig-psd/_tmp/diag/warp-sim/`（`hem-2x-up15.png` / `hem-2x-down15.png` /
> `diff-up15.png`＝赤「服が消えた画素」・青「増えた画素」）。
> テスト: `test/bust-sway.test.mjs` を 13件に更新（裾の枠の実測条件・30% の上限・胸と裾の帯が
> 重ならない／折り返さない・640px への拡大縮小）。
> ドキュメント: `docs/hop-motion.md`「裾がどこまで付いてくるか」・`docs/rig-motion-authoring.md` 段階4・
> `docs/clothing-layers.md`「丈の扱い」・`webui/model.html` の説明文。
> 残り: Cubism で `DeformBust` の子として `DeformHem` を作る作業（**トークン待ち**）。

> 2026-10-31 追加：**上着入りの48層PSDを完成品にした**（`publish-final` の「45層固定」をやめた）。
> `part add` が残す `report.json`（`ok` / `source` / `psd` / `layerCount` /
> `checks.originalLayersExact` / `structuralQa`）を `source` の先へたどり、**口線補修のPSD
> （またはその公開コピー）から作られた服だけ**を完成PSDの候補にします。別のPSDから作った服は
> 自動では採用しません（`--psd` で明示すれば公開でき、口パーツは最新の口線補修の出力を使って
> いることを `warnings` とマニフェストに残します）。
> 実行: `npm run live2d4psd -- publish-final` → `warnings: []`。
> `assets/final/manifest.json` は `psd.layerCount` **48**・`adoptedFrom.command` `part add`・
> `adoptedFrom.part` `OverShirtBody`・`addedParts` `[OverShirtSleeveL, OverShirtSleeveR,
> OverShirtBody]`・`base.run` に口線補修の実行・`originalLayersExact` と `structuralPass` が
> true・`overlapsFacePixels` 0。公開したPSDを読み直すと **48層**・`OverShirt*` が 20/21/22 番目・
> 非表示10枚。口パーツは公開前と同一（`Mouth_Open.png` の SHA-256 `d1eb075c…`）。
> `configs/layer-contract.json` の `Topwear` と `Neck` の間に `OverShirtSleeveL/R`・
> `OverShirtBody` を追記（任意層。See-through の出力には無い名前なので通常のビルドでは作られず、
> あるときだけ前後関係の検査対象に入る）。
> テスト: `test/final-assets.test.mjs` に3件（服を足した版の採用・別PSDから作った服は不採用・
> `--psd` 指定時の口パーツ借用）、`test/contract.test.mjs` に1件（層順と任意性・ビルド順・構造QA）。
> `npm test` **167件 pass**、`npm run check` も ok（再現性あり）。
> 注意: **`part add` は必ず45層の基本PSD（口線補修の出力）に対して実行する**。公開済みの
> `assets/final/psd/character-final.psd` は48層なので、そこへ足すと同じ服が二重になる。
> 残り: Cubism で `OverShirtSleeveL/R` を肩・上腕の回転の子にする作業（**トークン待ち**）。
> 手順と実測値は `docs/clothing-layers.md`「Cubism でやること（トークンが入ったら）」。

> 2026-10-31 追加：**上着の絵を描き直して「半袖シャツ」にした**（丈と袖丈を詰めた）。届いた絵は
> 「長い上着＋3/4袖」で、着せるとロングコートに見えていた（裾が太もも y≈854 まで来る・袖は肘の
> 下まで）。絵そのものを描き直す代わりに、届いた絵の**線と陰影はそのまま**で縦横の形だけを
> 作り直す前処理を足した:
> 1. `art-squash.mjs`（設定は `art-warp.mjs`）: 襟より上（元の絵の y≦200）は無変換で、
>    下を **0.62 倍に詰める**（＝丈つめ）。さらに胸より下を **0.82 倍まで内側へ絞る**
>    （フラットレイの裾の張りで腕が隠れるため）。
> 2. `art-sleeves.mjs` は詰めた絵 `overshirt-squash.png` を読み、縫い目の座標は
>    **元の絵のまま**書いて同じ変換を通す（設定を2か所に分けない）。
> 3. `part add` 3回（`--scale 0.47 --offset 375,186`・L→R→身頃）で
>    `.still2rig-psd/clothing/overshirt-3layer/step3-body/character-overshirtbody.psd`（**48層**）。
>    すべて `ok: true`・構造QA 6/6・`overlapsFacePixels` **0**。
> 実測: 絵の範囲 x 389〜876・**y 202〜636**（裾は太ももではなく腰）、袖口はキャンバス y≈470
> （肘 438 のすぐ下）、袖の範囲は左 x 390〜497 / y 296〜470・右 x 757〜873 / y 290〜472。
> 3層を重ねた絵と元の絵の差は **317px（0.02%）・最大 64/255・透明な隙間 0px**、アルファの総量
> 100.09%（縫い目沿いの 20px の重なりぶん）。WebUI `/model.html` は 48層・表示38枚・
> `OverShirt*` が 20/21/22 番目・描画画素 **299,604**・コンソールエラー0。
> 袖を ±14° 回す試しでは**下のTシャツが出た画素 0**（肌は 508px。袖が退いたぶん前腕が見えるのは
> 想定どおり）。
> 手順と数値は `docs/clothing-layers.md`「実データでの結果（48層）」「2c.」、
> 確認は `verify-split.mjs` / `model-check.mjs` / `preview-sleeve-move.mjs` /
> `sleeve-move-check.mjs` / `model-shot.mjs`（ステージを1280×1280のまま保存）。
> 残り: Cubism で `OverShirtSleeveL/R` を肩・上腕の回転の子にする（**トークンが要る**）／
> 48層を採用するなら `publish-final` の期待層数（45→48）と `configs/layer-contract.json` の追記。
> （この2つは冒頭の 2026-10-31 の項で対応済み。残るのは Cubism のリグだけ。）

> 2026-10-31 追加：**上着を「身頃＋左右の袖」の3層に分けて入れ直した**（48層）。1枚のままだと
> 腕を回したときに袖だけがその場に残るので、上着の絵を**袖ぐりの縫い目**で切り分けた。
> 実データ: `.still2rig-psd/clothing/overshirt-3layer/step3-body/character-overshirtbody.psd`（**48層**）。
> 層順は `Topwear → OverShirtSleeveL → OverShirtSleeveR → OverShirtBody → Neck` で、
> **身頃がいちばん手前**（切り口が身頃の裏に隠れ、前立てが袖に隠れない）。
> 3回の `part add`（`--scale 0.47 --offset 375,186`・`--after` で順に挿入）はすべて `ok: true`、
> 読み戻し検証8項目と構造QA6項目が true、`overlapsFacePixels` **0**。
> 3層を重ねた絵は1枚だった頃と見た目が同じ（差 **319px＝0.02%**・最大 64/255・
> **透明な隙間 0px**）。WebUI `/model.html` でも 48層・表示38枚・
> `OverShirt*` の3枚が 20/21/22 番目・描画画素 **352,959**（1枚版と同じ）・コンソールエラー0。
> 肩を支点に ±14° 回す試し（`preview-sleeve-move.mjs`）でも襟元から下の服は出ない
> （**肩の上＝ヨークは身頃に残し**、縫い目沿いだけ袖を身頃へ 20px 重ねてある）。
> 切り分けの手順と縫い目の座標は `docs/clothing-layers.md`「2c. 1枚の絵を『身頃＋左右の袖』に分ける」、
> 確認スクリプトは `.still2rig-psd/_tmp/diag/verify-split.mjs` と `model-check.mjs`。
> 残り: Cubism で `OverShirtSleeveL/R` を肩・上腕の回転の子にする（**トークンが要る**）／
> 48層を採用するなら `publish-final` の期待層数（45）を更新。
> （期待層数の更新と契約への追記は冒頭の 2026-10-31 の項で対応済み。）

> 2026-10-31 追加：**届いた上着の絵を実データでPSDに入れた**（46層）。`part add` に
> **`--scale` / `--offset`** を実装し、キャンバスと大きさ・位置が違う絵を面積平均で
> 1280×1280 に収めてから1層として足せるようにした（`placeArtwork`。テスト2件追加、
> `npm test` 163件・`npm run check`・`self-test` 成功）。
> 実データ: `.still2rig-psd/clothing/overshirt-final/character-overshirt.psd`（**46層**）。
> `--scale 0.47 --offset 375,186` で `artBounds` x 375〜891・y 202〜854、
> `overlapsFacePixels` **0**、読み戻し検証8項目と構造QA6項目がすべて true。
> 届いた絵は「白いシャツ＋内側に白いタートル」の1枚だったので、**前開きの内側だけ透過**させた
> `overshirt-drawn.png` を作って使用（届いたままの絵は `overshirt-original.png`）。
> 手順と数値は `docs/clothing-layers.md`「2b. 届いた絵を体に合わせる」。
> 残りは Cubism 側のリグ（`DeformBodyZBreath` / `DeformBust` 配下）と、
> 46層を採用するときの `publish-final` の期待層数（45→46）。
> この46層版は「上着1枚」の版で、**袖を分けた48層版はすぐ上の項**（そちらが本命）。

> 2026-10-31 追加：**上着の透過PNGを「用意する」手順をコマンドにした**（`part ref` / `part add`）。
> 「上着の透過PNGを用意、これはどうするんだ？」への回答。**絵を描く以外の作業（位置合わせの
> 下絵・寸法の確認・PSDへの挿入・検査）はすべてコマンドで済む**ようにした:
> 1. `npm run live2d4psd -- part ref assets/final/psd/character-final.psd --out .still2rig-psd/clothing/ref`
>    が `ref-underlay.png`（白背景の下絵＝これを一番下に置いて描く）/ `ref-guides.png`
>    （胸の揺れの枠 (545,280)–(725,470)・**袖の終わり y=359**・体の中心）/ `ref-Topwear.png`
>    （服だけ抜き出し）/ `ref.json` を書き出す。実測: 服の範囲 x 483–783・y 209–556、
>    キャンバスは 1280×1280（全層がキャンバス全面の RGBA なので、上着PNGも同じ大きさで描けば
>    位置合わせの計算が要らない）。
> 2. 下絵の上に描く（1280×1280・透過PNG・体の線より4〜8px外・前開きは中央幅34pxを透明・
>    裾を **y<470** で終えれば胸の揺れに付いてくる）。
> 3. `npm run live2d4psd -- part add ... --png FILE --name OverShirt` で `Topwear` の直後に1層足し、
>    元45層の一致・ICC・入力PSD不変・構造QA・**顔と重なった画素 `overlapsFacePixels`（0が正常）**
>    を `report.json` に記録する（`.still2rig-psd/clothing/part-<日時>/`）。
> 絵がまだ無いときは `--placeholder` で既存の服を染めて前を開けた**仮の絵**を使い、配線と検査だけ
> 先に通せる（本番の絵ではない）。実装は `src/clothingParts.mjs`（`compositePsd` /
> `estimateSleeveEndY` / `exportClothingReference` / `addClothingPart` / `derivePlaceholderArt`）、
> テストは `test/clothing-parts.test.mjs`（`npm test` はこの時点で161件、現在は9件・163件）。
> 実機確認: `part add --placeholder` で **46層・全検査 true・構造QA 全項目 true・`overlapsFacePixels` 0**。
> 手順書は `docs/clothing-layers.md`「上着のPNGの作り方（手順）」、README にも1節を追加。
> **その後、実際の絵が届いたので導入済み（上の 2026-10-31 の記録）。** 残るのはトークン後の
> リグ取り込み（`DeformBodyZBreath` 配下）と、袖を付けるなら3層分割。

> 2026-10-31 追加：**ジャンプを軽くした**（「軽くジャンプするだけでいい。ただ関節も少しは
> ジャンプしている感を出したい」への対応）。アプリ側で浮かせる高さを **頂点 70px → 40px**
> （2回目 46px → 16px）に下げ、頂点のずらしは **+72.5px → +42.5px**（560px 表示で画面 +19px）。
> 変えたのは高さだけで、**時刻と姿勢（`hop` のカーブ）はそのまま**にした。姿勢で浮く量の実測値
> （`HOP_RIG_FEET_RISE_KEYS`）がモーションの時刻に紐づいているため、姿勢を変えるなら PSD2Live での
> 測り直し（`measure-hop-ground.mjs`）が要る。沈み込みの押し下げは −18.8px で変わらない。
> **関節（膝・腕）はリグ側の作業なので、今回は手順だけ**用意した（`docs/hop-motion.md`
> 「関節でジャンプ感を出す（PSD2Live 配線待ち）」＝パラメータID・支点の実測座標・`hop` 用カーブ、
> `docs/rig-motion-authoring.md` 段階4b＝膝の回転デフォーマ）。`PSD2LIVE_MCP_TOKEN` 未設定のため
> 実機の書き込みは未実施。検証: `npm test` 145件・`preview:build`（4ページ）・`preview:qa`・
> `preview:qa:hop`（`source: real`）・`preview:qa:model`（`source: real`、45層/非表示10枚）すべて成功。
> 実測はモデルページの頂点 +43px（画面 +19px）、動きの確認の足元 40px（画面 15px）。
> 70px 設計で書き出した比較GIF・数値（`.still2rig-psd/_tmp/preview/hop-lift/`）は当時の記録で、
> 取り直しはトークンが入ってから行う。

> 2026-10-31 追加：**胸の揺れは未実装（設計と近似検証だけ用意）**。「着地の瞬間におっぱいも
> 少し揺らせないか」→「振れ幅をもっと見せたい／踏み切りの瞬間にも揺らしたい」への対応。
> 45層の中に `bust` / `chest` / `breast` / 胸 の名前のレイヤーは無く、胸は服の `Topwear` 1枚
> （キャンバス (483,209)–(786,559)・メッシュ144頂点）の中にあります。
> そのため**胸の範囲 (545,280)–(725,470) の 180×190px を覆うワープデフォーマ `DeformBust`
> （親は `DeformBodyZBreath`）＋ パラメータ `ParamBust`（−15〜15、±で 15px 上下）**を足し、
> `hop` の**踏み切り 0.22 秒で −9、着地 0.46／0.90 秒で −15／−10** から2往復で収束するカーブを
> 入れる設計にしました（前案の「着地で 5px」から 3倍に拡大）。
> 枠と上限は近似シミュレーション `.still2rig-psd/_tmp/diag/bust-sway-sim.mjs` で決めました
> （45層を合成し Topwear だけを 4×4 ワープ。**上へ 15px 動かして脇の下の隙間 0px**、
> 18px まで 0px。枠を x 500–770 に広げると 12px で 52px の隙間が出るので、x=545–725 が必須）。
> 出力画像は `.still2rig-psd/_tmp/diag/bust-sway/D_tall_inner-up15.png` / `-down15.png`。
> 元の実測は `.still2rig-psd/_tmp/diag/chest-region.mjs`（`chest-region.json` と `chest-region.png`）。
> 手順は `docs/hop-motion.md`「着地と踏み切りで胸を揺らす」と
> `docs/rig-motion-authoring.md` 段階4c。`PSD2LIVE_MCP_TOKEN` 未設定のため実機の書き込みは
> 未実施で、`src/motionDefinitions.mjs` の `hop` にもまだカーブを足していません
> （パラメータが無い先に書くと `motion validate` が止まるため）。
>
> 2026-10-31 追加：**配線前に大きさを見られるようにした**。`src/bustSway.mjs` に予定値を
> 集約し（枠 `BUST_WARP_RECT`＝(545,280)–(725,470)、上限 `BUST_SWAY_LIMIT`＝18px、
> カーブ `BUST_SWAY_KEYS`、`bustSwayPx`／`bustWarpBands`）、`npm run preview` →
> `/model.html` に「胸の揺れも試す（これから入れる動きの下見）」＋強さ 0〜120% を追加した。
> シャツ（Topwear）1枚だけを横3本の帯に分けて毎フレーム描き直す簡易表示で、
> 0.22 秒（踏み切り −9px）と 0.46 秒（着地 −15px）の揺れをその場で確認できる。
> 画面はシャツの幅ぜんぶを動かす（実機は左右を固定するので脇はもっと静か）。テストは
> `test/bust-sway.test.mjs`（7件）、実機確認は `preview:qa:model` に
> 「`#bust` を入れると絵が変わり、着地で下向きの数値が出る」検査を追加した
> （2026-10-31 実行: すべて成功、着地の読み `-15px（下）`、スクリーンショット `bust.png`）。
>
> 2026-10-31 追加：**服を増やせるかを実測した（Tシャツの上に半袖シャツ）**。45層PSDに
> `OverShirt` を1枚足した46層を実際に作り、**元45層は名前・位置・表示・不透明度・RGBA
> ハッシュすべて一致**、ICC と統合表示も維持、構造QA（`src/qa.mjs`）は全項目 true、
> 「モデルの見た目」ページでもそのまま重なって描けることを確認した。分かったこと:
> ag-psd の `children` は奥→手前なので**上に着せるには `Topwear` の直後**に入れる（1つ前だと
> 服の裏に隠れる）。既存45層は触らないので、See-through のやり直し（口パーツ5枚・口線補修・
> 鼻復元の作り直し）は不要。残るのは**絵**（上着の透過PNG）と、**袖と腕**の設計
> （現行は「腕が服より背面」なので、上着を1枚足すと腕を回したとき袖が付いてこない。
> 身頃／袖L／袖R に分けて袖を肩・上腕の回転デフォーマの子にするか、袖なしにする）、
> そして**リグへの取り込み**（トークン待ち。`DeformBodyZBreath` 配下に入れれば胸の揺れ・呼吸も
> 一緒に効く）。この実測で見つかった不具合も直した: 胸の揺れの下見が `Topwear` 1枚だけを
> 動かしていたため**上に着た服が取り残されていた**ので、`src/bustSway.mjs` に
> `bustGarmentSpan()`（`Topwear` から `Neck` の手前までを1枚の服として扱う）を足し、
> 画面はその範囲をまとめて動かすように変更した（`test/bust-sway.test.mjs` は 9件に）。
> 検証スクリプト `.still2rig-psd/_tmp/diag/overshirt-sim.mjs`、記録
> `docs/clothing-layers.md`、画像 `.still2rig-psd/_tmp/diag/overshirt/preview-stage.png`。

> 2026-10-31 追加：**「モデルの見た目」ページを WebUI に追加**した（`npm run preview` → `http://127.0.0.1:5173/model.html`）。
> 完成した PSD（`assets/final/psd/*.psd`、45層）をサーバー側で読み、レイヤーを重なり順に重ねた
> 「できあがりのモデル」を1枚の絵として表示します。PSD2Live もトークンも要りません。
> ジャンプの上下のずらしは `src/hopLift.mjs` の `hopOffsetPx` / `hopOffsetDisplayPx` をそのまま使い、
> アプリと同じ計算で持ち上げます（チェックを外すと持ち上げ無し。持ち上げた位置には元の絵が薄く残るので、
> ずれ方が目で分かります。頂点 t=0.30 で +43px＝画面 +19px）。
> サーバー側は `webui/modelPreviewServer.mjs`（`/api/model-preview`。モデル名はファイル名そのもので、
> 形式を検証して置き場の外は読まない。各レイヤーは透明な余白を落とした PNG で返し、
> パース結果と PNG は更新時刻で再利用）、画面は `webui/model.html` + `webui/src/modelPreview.ts`。
> テストは `test/model-preview.test.mjs`（8件）、実機確認は `npm run preview:qa:model`（Playwright。
> 45層が重なって描かれること・持ち上げの有無で絵が変わること・再生で時間が進むこと・
> PSD が無いときの案内・狭い画面ではみ出さないこと）。
> 中身の動き（しゃがむ伸縮・髪・目と口の入れ替え）は含まないので、跳ね方そのものは
> 「動きの確認」（`hop.html`）で見ること。非表示レイヤー（45層のうち10枚）は描きません。
> `npm test` 145件・`preview:build`（`model.html` を含む4ページ）・`preview:qa`・`preview:qa:hop`・
> `preview:qa:model` はすべて成功。

> 2026-10-30 追加：**「顔・体・腕に動きを入れる手順」を、ガイドから PSD2Live の操作へ置き換えて
> 文書化した**（`docs/rig-motion-authoring.md`）。ガイドの13項目のうち **7項目はもう動作済み**
> （角度XYZ・体の回転・呼吸・髪・目の開閉・口の開閉・物理）。残りは
> 「素材はあるが配線が無い」4項目（眉・笑顔目・口の母音・鼻と頬の立体感）と、
> 「素材から作る」2項目（**腕の関節**・手の差分）。腕が剛体でまっすぐ見えるのは
> **腕を動かすパラメータが1つも無い**ためで、直し方は同文書の段階4に実測座標付きで書いた。
> 腕に出ていた白っぽい四角は、書き出しフレームと45層PSD合成の差分を取ると**絵の中には無く**、
> PSD2Live の画面表示（デフォーマの枠・ハンドルが候補。種類の確定は未実施）だった（同文書 §7）。
> 鼻は元絵の時点で 2×4px しかなく、
> 濃くするのは描き足しになるので、`鼻梁／鼻先` デフォーマを角度X/Yで動かす案にした（段階5）。
> 実機の書き込みは `PSD2LIVE_MCP_TOKEN` 未設定のため未実施。トークンが入れば段階1から順に実行できる。


> 2026-10-30 追加：**目（瞬き）と口（開閉）をリグに配線した。** PSD2Live 上で `ParamEyeLOpen`
> と `ParamMouthOpenY` に不透明度キーを書き、`hop` に瞬きと「はっ」を戻した（`talk` の口パクも
> そのまま動く）。動くパラメータは 12 → 14 個（`probe-parameter-effect.mjs`）。
> **落とし穴は「PSD 由来の非表示レイヤーは描画されない」こと**で、閉じ目・開き口は
> `layer_import_images` で表示レイヤーとして足し直した（元の非表示レイヤーは残置）。
> 瞬きは `ParamEyeLOpen` だけで動く（開き目の絵が左右どちらにも両目ぶん入っているため
> **ウインクは不可**。`ParamEyeROpen` のキーは削除済み）。口は 0.24 で閉じ口↔開き口が
> 入れ替わる2状態。確認は `.still2rig-psd/motion-preview/hop` の `t0_483.png`（目を閉じた）と
> `t0_750.png`（口を開けた）、`.still2rig-psd/_tmp/face-checks/states/` の A/B。
> 手順・限界・落とし穴は `docs/mouth-lipsync.md`「実際に配線した手順」、見え方は
> `docs/hop-motion.md`「目と口の配線」。配線済みの保存ファイルは
> `.still2rig-psd/projects/face-wired-20261030.psd2live`（128MB・Git 対象外）、
> 配線前の控えは `.still2rig-psd/projects/before-wiring-20261030.psd2live`。
> 配線は `.still2rig-psd/psd2live-portable/wire-face.mjs` で何度でも再実行できる（冪等）。
> `npm run check` 136件・`preview:build`・`preview:qa`・`preview:qa:hop`（70コマ）・
> `preview:qa:alignment` はすべて成功。

> 2026-10-30 追加：**「動きの確認」の見え方を実測し、口の動きを作り直した**。書き出した
> フレームを測ったところ、着地の瞬きは現行リグでは**見た目が変わらない**（`ParamEyeLOpen` /
> `ROpen` を 0 にして描いても目が開いたまま）ので、カーブは残してリグ配線待ちにしました。
> 口は `ParamMouthOpenY` を 0.45 にすると閉じた口1枚のメッシュが伸びて**口の線がギザギザ**に
> なるため、`hop` から口の開閉を外し、微笑み（`ParamMouthForm`）だけにしています。
> 手はリグに腕パラメータが無いので体の伸縮に乗るだけ（左右の端が ±4% 動くだけ）で、ここが
> 一番の違和感として残ります（`docs/arm-rig-evaluation.md`）。あわせてプレビューのフレームを
> **毎秒20コマ → 毎秒60コマ（70コマ）** に増やしました（速い区間の1コマの移動が 31px → 15px。
> 実機の毎フレーム補間と同じ見え方に近づく）。書き出しは
> `.still2rig-psd/psd2live-portable/render-hop-preview.mjs`、顔の拡大 A/B は
> `zoom-face-checks.mjs`。数値と再現手順は `docs/hop-motion.md` の「見え方の検証」。

> 2026-10-30 追加：**「動きの確認」ページを WebUI に追加**した（`npm run preview` → `http://127.0.0.1:5173/hop.html`）。
> PSD2Live で書き出した「モデルの中の動きだけ」のフレーム（`.still2rig-psd/motion-preview/hop/`、
> 70コマ / 毎秒60コマ / 1099×1152）を読み、`src/hopLift.mjs` のずらしを**毎コマ足して**再生します。
> チェックを外すとずらし無しになるので、跳ね方の違いを同じ画面で見比べられます。
> サーバー側は `webui/hopPreviewServer.mjs`（`/api/hop-preview`。セット名・画像名を検証し、
> 置き場の外は読まない）、画面は `webui/src/hopPreview.ts`。テストは `test/hop-preview.test.mjs`（5件）、
> 実機確認は `npm run preview:qa:hop`（Playwright。API一覧・置き場外の遮断・ずらし有無で絵が変わること・
> 再生で時間が進むこと・狭い画面ではみ出さないこと）。
> 絵がまだ書き出されていないときは、押せない設定を並べずに書き出し手順の案内だけを出します
> （一覧の読み込み自体に失敗したときは、同じ案内の見出しの下に理由を表示）。
> これで**ずらしの見え方は PSD2Live 無しでも確認できる**ようになりましたが、Tauri アプリ側の
> 描画面と配線は未着手のままです（`desktop-app/src/main.js` に描画処理はありません）。

> 2026-10-30 追加：**ジャンプの案A（アプリ側で上下にずらす）を実装**した。`hop` の経過秒を渡すと
> ずらし量を返す `src/hopLift.mjs`（`hopOffsetPx` / `hopOffsetDisplayPx` / `hopCameraRect`）を追加し、
> テストは `test/hop-lift.test.mjs`（8件）。**しゃがむ間に足が宙に浮く問題**（`ParamBodyLean` が体の
> 中央を縮めるため沈み込みで足元が +18px 上がる）も、姿勢で浮く量を実測して引き算することで解消した
> （ずらし量 = 浮いてほしい高さ − 姿勢で浮く量。沈み込みでは −19px と下へ押す）。浮いている間の
> 高さは放物線（重力と同じ形）にしてある。実描画での確認: ずらし量の設計差は最大 0.6px、浮きの
> 設計差は最大 1.8px、着地・沈み込みの足元は床から −1〜+4px（旧 12〜19px の浮き）、
> 頂点では 70px 浮き（2026-10-31 に 40px へ軽くした）、頭頂はフレーム上端から最小 10px。比較GIF・数値は
> `.still2rig-psd/_tmp/preview/hop-lift/`（`hop-lift.gif` / `hop-lift-side-by-side.gif` /
> `hop-lift-compare.png` / `hop-lift-metrics.json`）。詳細と再現手順は `docs/hop-motion.md`。
> アプリ（Tauri 側）にはまだ配線していないので、モデルを描く画面ができたら
> `model.y = baseY - hopOffsetDisplayPx(t, { displayHeight })` を毎フレーム適用する。
> リグに `ParamBodyMoveY` を足す案Bは将来の選択肢として `docs/hop-motion.md` に残した。

> 2026-10-30 追加：**ジャンプ（上下の動き）の可否を実測**し、`hop`（その場で弾む）を
> `src/motionDefinitions.mjs` に追加した。現行モデルには全レイヤーを平行移動する
> パラメータが無く、上に動かせるのは最大 13px（`ParamBreath`=1 で頭が13px上がる、
> `ParamBodyAngleY`=+10 で10px）だけなので、**足が浮くジャンプはモデル内では作れない**
> （脚を曲げるパラメータも無い）。`hop` は「沈む→伸び上がる」の伸縮（頭頂が
> 下57px〜上24px、足は床から離れない）で弾みを表現し、`motion build` / `motion validate`
> は pass。実測表、アプリ側で浮かせる案（推奨・リグ変更なし）、リグに `ParamBodyMoveY` を
> 足す案、比較GIFは `docs/hop-motion.md`。

> 2026-10-30 追記（前項の訂正）：`assets/final/psd/character-final.psd`（45層）は**顔だけでなく
> 全身・腕5分割・脚4分割・口パーツ5枚・目表情パーツ4枚まで入っている**ことが分かった。前髪の黒い筋と
> 口のにじみは34層版（`character-fullbody-v1`）だけに出る欠陥で、画質も45層が上。よってアプリの
> 第一候補は45層、34層版は予備に格下げする。**口パクは45層なら素材が揃っており、リグの配線
> （`ParamMouthOpenY` → 口3枚の入れ替え）だけで実現できる**（`docs/mouth-lipsync.md`）。
> 比較画像は `.still2rig-psd/adopted/model-compare/`。45層モデルは腕5分割なので、
> 腕を振る用途（バイバイ／ぶらぶら）もこの1本で足りる。

> 2026-10-30 追記：`mesh-avatar-studio` のバスト変種（口4・目3）から、**口と目のパーツを
> 差分で切り出せた**（`.still2rig-psd/adopted/parts-v2/`、1280キャンバスPNG 6枚）。
> 元レンダーと45層PSDは **1:1（拡大縮小なし、瞳の位置が dx=350, dy=0 で一致）**、
> 肌色の差分は 0 なので継ぎ目なく重なる。既存の `Mouth_Open` は同レンダーの `mouth_a` と
> 同じ絵で、新規に増えるのは `Mouth_A_Half`（丸い小開き）と `Mouth_I`（い）。
> 目は `Eye_Closed` / `Eye_Half` / `Eye_Smile` が取れ、**瞬き・ウインクのリグ修正に使える**。
> 手順と実測は `docs/mouth-lipsync.md`「口のバリエーション画像」。元画像のパスは
> 追跡ファイルには書いていない（`extract_parts.py --source <フォルダ>` で再生成）。

> 2026-10-30 追加：アプリ表示用の**全身モデルを確定**（`character-fullbody-v1`）。
> `.still2rig-psd/adopted/fullbody-v1/` に PSD（34層・sha256 `39c23c82…`、ジョブ `pink-sport-1` の
> 出力と完全一致）・QAレポート・姿勢プレビュー・`adoption.json` をまとめた。採用理由は
> 「バイバイ／ぶらぶら＝腕を動かす用途」で腕5分割が必要なこと、アプリの表示が600px以下なので
> 顔の粗さが実害にならないこと。腕パーツは隣接部が43〜50%重なっているため、肩-40°・肘-60°で
> 手が頭の横に来ても隙間が開かない（`arm-pose-check.py` で確認、600/400/250px で目視も確認）。
> 制約は、口が18x8pxで表情が作れない・目が左右未分割でウインク不可・腕は服より背面・
> 肩50°以上で袖が二重、の4点。`publish-final` は45層顔モデル専用のため使用せず、
> `assets/final/` は上書きしていない。詳細と再現手順は `docs/adopted-fullbody-model.md`。

> 2026-10-30 追加：同じ入力画像のバストアップ切り抜き（500x500・`.still2rig-psd/sources/crop-b-500x500.png`）で
> `bustup-b` を実行（22分29秒 / sha256 `bce41410…`）。口が 18x8px から **94x27px**、目・眉・まつ毛が約3倍、
> 鼻も取得できた（19層・`productionReady=true`）。一方で切り抜きのため脚レイヤーは無く、腕も DWPose の
> 候補が low-confidence / ambiguous で粗い `ArmL` / `ArmR` のみ（全身版 `pink-sport-1` は腕5分割・脚4分割
> すべて accepted）。1280 正方形キャンバスでは「全身」と「使える口」は両立しない
> （口幅 ≒ 0.1〜0.18 × キャンバス上の頭高）ため、両立には非正方形キャンバス出力の対応が必要。
> 当面は全身版と上半身版の2本立てで運用する。
> PSD をレイヤー合成して検証：`Mouth` を隠すと口元の暗い画素が 238→0 になり、口が独立レイヤーとして
> 完全に分離できている（全身版は 18x8px で線の大半が分離時に欠落）。なお `processed/layers/reconstruction.png`
> は See-through 側の参考合成で、口が点線状に見えるが PSD 本体は連続した口の線を保っている。
> 品質判断は `reconstruction.png` ではなく PSD のレイヤー合成で行うこと。

> 2026-10-30 追加：1枚絵（630x1513 RGBA）で local の通し実行を再確認（`pink-sport-1`）。
> 入力 sha256 `93943f0a…`・固定リビジョン `7f139bb2…` を照合済み、実行 1471.9 秒
> （RTX 5060 Ti / 1280px / 30 steps / group-offload なし、VRAM ピーク約 15.7GB）。
> 出力 `output/pink-sport-1.psd`（sha256 `39c23c82…`）は 34 層で `structuralPass=true` /
> `productionReady=true`。ただし頭部が 1280 キャンバス上で 165x176px のため、口レイヤーは
> 18x8px（48px）しかなく、口パターン差し替えには足りない。目（白目・虹彩・まつ毛・眉）は
> 左右分割まで残っており瞬きは成立、鼻は空で optional として除外。顔レイヤー上端に髪の色が
> 薄く乗るため、顔を大きく動かす用途では目視確認が要る。全身 1 枚では顔パーツの実効解像度が
> 足りないので、表情用途はバストアップ入力か `repair --expressions` の併用を前提にする。

> 2026-10-30 追加：See-through の venv 依存の向き先を修正。`live2d-common` / `live2d-annotators` の
> editable install が別ドライブにある複製（同一リビジョン・同一ハッシュ）を指していたため、本リポジトリの
> `.still2rig-psd/see-through` を指すように貼り直した（`pip install -e --no-deps --no-build-isolation`）。
> 依存パッケージの増減はなし、`doctor` の `localSeeThrough` はリビジョン一致のまま ok。旧設定は
> `.still2rig-psd/_venv-editable-backup/` に退避。なお推論経路（`inference_psd.py`）は `annotators` を
> 読み込まないため、body parsing / SAM2 / mmdet の各 tier は未導入のまま（不要）。

> 2026-10-30 追加：完成品を `assets/final/` へ集約する仕組みを実装（`publish-final`）。


> 検証済みの口線補修実行（`ok:true`・45層）と `selection.json` の採用版から、`psd/character-final.psd` と
> 口パーツ5枚（Normal / HalfOpen / Open / Smile / Punsuka）をコピーし、`manifest.json` に由来パス・
> SHA-256・採用根拠を残す。元ファイルは変更しない。`Mouth_Open` は完成PSDのレイヤーから抽出する。
> `repair-mouth-lines ... --publish` で補修成功直後の自動公開も可能（既定はオフ）。`assets/final/*` は
> Git 追跡外で `manifest.json` だけを共有する。テスト5件追加、`npm run check` は122件成功。

> 2026-10-30 追加：`.motion3.json` の生成・検証・数値確認（`motion build|validate|summary|catalog`）を実装。PSD2Live 不要で動く。
> 現行モデルの20パラメータだけで7モーション（うなずき・首ふり・ウィンク・考え中・びっくり・照れる・呼吸ループ）を生成し、全件検証OK。
> 腕パラメータが無いため「バイバイ」は未作成。詳細は `docs/motion3.md`。テスト16件追加、`node --test test/motion3.test.mjs` は16/16成功。
> 腕リグのA/B評価は PSD2Live 未起動・トークン未取得のため未実施（`docs/arm-rig-evaluation.md`）。
> 2026-10-28 追加：`rig-face` で46レイヤー準備、MCP操作確認、通常目の左右分割と3表情・左右瞬き、通常口の形状補間と40コマHTMLを実装。
> 現在は通常口のユーザー確認待ち。目の縁の角張りも要目視確認。感情口・225姿勢・CMO3・Cubism保存再読込は未実施。
> 元45枚と初期合成はag-psdとpsd-toolsで一致。目の派生処理は目以外一致、目の合成差は各色1以内。
> テスト98件とself-test成功。手順・制約・再開方法は `docs/rig-face.md` を参照。
> 通常口15〜85%の上唇線切れは、半開き・全開の派生PNG内だけ上端2pxを補い、切替中も一方を完全表示する方式で修正。元PSD・作業PSDは未変更。現在の全テストは99件成功。
> 以下の「接続確認・入力退避まで」は追加実装前の記録。

> 2026-10-28 追記：PSD2Live連携は接続確認・入力退避まで実装。
> `rig-status` はMCP初期化と操作一覧の取得だけを行う。
> `rig-prepare` は元PSDの完全コピー・非表示を含む全レイヤーPNG・分類の提案を別保存する。
> リグ生成、CMO3/MOC3出力、Cubism 5.3での保存・再読込は未実装・未検証。
> 次回は `docs/psd2live-integration.md` の「次の段階」から進める。
> 入力準備と接続の模擬テストを含む `npm test` は89件成功、`self-test` も成功。

新しい AI セッションがこのファイルだけで現在地を理解できるようにするための引き継ぎ資料。
（最終更新: 2026-09-03）

## このプロジェクトの目的

1枚のアニメキャラクター静止画像から、Live2D Cubism へ読み込める**構造検証済み PSD**をローカルで生成するツール。
See-through によるレイヤー分離 → QA ゲート付き PSD 組み立てを、**完全ローカル**（Colab 不使用）で行う。

## 現在完成している機能

- ローカル See-through 実行（`run JOB --backend local`、RTX 5060 Ti 実機検証済み）
- 4経路の入力ソース: See-through / 既存PSD（`--from-psd`）/ 透過PNGレイヤー群（`--from-layers`）/ 手動差し替え
- Live2D 契約（既定）と Anime2.5 互換契約の2契約対応（`--contract live2d|anime25`）
- 左右分割候補生成（`split-lr --adopt|--reject`、元レイヤー保持）
- ポーズ分割（DWPose + connected-components、`scripts/pose_split.py`）による腕/脚/足の細分化候補生成と PSD 統合
- WebUI でのポーズ分割レビュー（品質状態表示・**ArmL/ArmR/LegL/LegR の「細分化/粗い」切替**・`pose-overrides.json` による永続化）
- WebUI での candidate プレビュー（粗い Arm/脚・UpperArm / Forearm / Hand / Thigh / LowerLeg / Foot のサムネイル・クリック拡大・effective による active 表示）
- WebUI での**関節位置編集と candidate 再生成**（肩/肘/手首/腰/膝/足首をドラッグ or 数値で調整 → `joint-edits.json` 保存 → pose_split 再実行で分割更新）
- **Rig Assistant 連携用の出力仕様**（`docs/rig-assistant-output-spec.md` + `configs/schemas/*.schema.json`。PSD / rig-manifest / pose-landmarks / joint-edits と parent・characterSide・手動修正の読み取り契約を定義）
- 口・閉じ目修復（`repair --expressions` / `--layer-overrides`。mouth.png の空レイヤーも `--expressions` で差し替え可能）
- WebUI レイヤー編集（表示/非表示・順序・単独表示・必須チェック・元画像比較・PSD再生成）
- WebUI **動きの確認**（`webui/hop.html`。PSD2Live で書き出した `hop` のフレームに、アプリ側の上下のずらし `src/hopLift.mjs` を毎コマ足して再生・比較）
- WebUI **モデルの見た目**（`webui/model.html`。完成した PSD のレイヤーを重なり順に重ねて表示し、同じ `src/hopLift.mjs` の上下のずらしをアプリと同じ計算で試せる。PSD2Live 不要）
- 完成PSDへの服の追加（`part add`。`--scale`/`--offset` で別サイズの絵も収められる）。上着は
  **体に合わせて切り抜いてから入れる**（`art-clip.mjs`。ゆとり片側3px・線画は等倍のまま）
- QA ゲート（`productionReady` は構造+表情登録の自動判定）

## 使用技術

- Node.js 20.19+（CLI、`src/*.mjs`、ESM）
- Python 3.12（venv、See-through 実行、Pillow）
- PyTorch 2.8.0+cu128 / CUDA 12.8（RTX 5060 Ti / 16GB VRAM）
- See-through（固定リビジョン `7f139bb25c46a0c8ac720d95ddab185fcda5451c`）
- Vite + TypeScript（`webui/`、localhost 限定）
- ag-psd（Node 側の PSD 読み書き）/ psd-tools（venv、PSD 読み込み）

## See-through の現在の実行方式

- 配置: `.still2rig-psd/see-through/`（ピン留めリビジョン）
- venv: `.still2rig-psd/see-venv/`（`--system-site-packages`、`common/assets`→`assets` ジャンクション）
- 実行: `src/local.mjs runLocalInference` が `inference/scripts/inference_psd.py` を spawnSync で実行
- モデル: LayerDiff3D（10GB）+ Marigold（3GB）。HF Hub から初回自動DL（`~/.cache/huggingface/`）
- 出力: `raw/imported/layerdiff_output/` + `run-manifest.json`（Colab ワーカー互換の契約）

## Colab / Go が現在残っているか

- **残っていない**。フェーズ2で完全削除済み（`colab/`、`src/colab.mjs`、`.codex/config.toml`、`scripts/start-colab-mcp.sh`、`import_colab_bundle.py` など）
- Go / colab-mcp-go の記述も全ドキュメントから除去済み

## WebUI の現在の状態

- `npm run preview` で `127.0.0.1` にローカル起動（Vite dev server）
- レイヤー編集パネル（`webui/src/layerEditor.ts`）+ 書き込み API（`webui/vite.config.mjs`）
- 動きの確認ページ（`webui/hop.html` + `webui/src/hopPreview.ts` + `webui/hopPreviewServer.mjs`）
  - `.still2rig-psd/motion-preview/<セット名>/` の `frames.json` と `rig/*.png` を読み、`/api/hop-preview` で一覧・画像を返す
  - 上下のずらしはブラウザ側で `hopOffsetPx` / `hopOffsetDisplayPx` を使って毎コマ足す（アプリと同じ計算）
  - QA: `npm run preview:qa:hop`（`webui/scripts/run-hop-preview-qa.mjs`）
- モデルの見た目ページ（`webui/model.html` + `webui/src/modelPreview.ts` + `webui/modelPreviewServer.mjs`）
  - `assets/final/psd/*.psd` を読み、`/api/model-preview`（一覧）/ `/api/model-preview/<モデル名>`（レイヤー情報）/
    `/api/model-preview/<モデル名>/layers/<番号>.png`（レイヤー画像）で返す。置き場は `LIVE2D4PSD_MODEL_PSD_ROOT` で変更可
  - レイヤーは透明な余白を落として返し、画面側で1枚のキャンバスに重ねる（毎フレーム描き直さない）。
    非表示レイヤーは描かない。持ち上げは `hopOffsetPx` / `hopOffsetDisplayPx`（アプリと同じ計算）
  - QA: `npm run preview:qa:model`（`webui/scripts/run-model-preview-qa.mjs`）
- Anime2.5 モーションビュー（`rigger.js` / `anime25Renderer.ts`）も残存
  - **注意**: Anime2.5 モーションビューは Live2D 命名の PSD を表示できない。Live2D PSD はレイヤー編集で確認する
- Playwright QA: `npm run qa --workspace @live2d4psd/webui`（全35チェック合格）

## テスト状況

- `npm test` 24/24 パス（pipeline / contract / pose-contract / local）
- `self-test` ok（anime*+ live* の契約チェック 11 項目）
- `doctor` ok（localSeeThrough リビジョン一致）
- WebUI Playwright QA 全35チェック合格

## 重要な設計判断

- デフォルト契約は **Live2D**（`configs/layer-contract.json`）。Anime2.5（`layer-map.json`）は互換確認用
- ローカルSee-through 環境は `.still2rig-psd/` 配下（Git 管理外）
- 左右分割は確定処理ではなく「分割候補生成」（元レイヤー保持・採用/取消）
- 入力ハッシュ検証・run-manifest ハッシュ検証・PSD ラウンドトリップ検証を実施
- `buildPsd` の `edits.order` は target 名の配列（WebUI の `layers/order` API と同一規約）
- 推論は 1280px で 16GB VRAM 上限近く。必要なら `resolution` を 1024 に下げるか `groupOffload` を有効化

## 現在未実装のもの

- Tauri デスクトップアプリ化（`docs/desktop-app-roadmap.md` の STEP 2-1 以降）
- モデル管理 UI / 初回セットアップ画面
- WebUI の Live2D 対応レンダラ（layer-contract 認識の合成ビュー）。
  完成 PSD を重ねる「モデルの見た目」ページは追加済みで、ジョブの途中状態を契約に沿って描く部分が未実装
- Anime2.5 契約（`layer-map.json`）と `rigger.js` モーション系の完全削除（将来タスク）
- 推論の正確な%プログレス（現状はステージ表示の方針）

## 次に実施する STEP

**STEP 1: コード整理・必要箇所のみ日本語コメント**（`docs/desktop-app-roadmap.md` 参照）

- 機能変更なし。`src/*.mjs`・`scripts/*.py`・`webui/src/*.ts` の意味のある箇所に日本語コメントを追加
- コメント対象: 「なぜ必要か」「セキュリティ境界」「データ形式の前提」「一見不要に見える処理」「See-through互換」「ハッシュ検証」「レイヤー順の理由」
- 自明コメント（`// backendがlocalか確認` 等）は付けない
- 完了条件: `npm test` / `self-test` / `doctor` / 既存 WebUI QA が従来どおり成功

## 次に確認・変更する主要ファイル

- `src/cli.mjs`（CLI の中心）
- `src/local.mjs`（ローカルSee-through実行）
- `src/psd.mjs` / `src/qa.mjs`（PSD組み立て・QA）
- `scripts/inspect_layers.py`（レイヤー正規化）
- `webui/src/layerEditor.ts` / `webui/src/main.ts`（WebUI）
- 参考: `docs/desktop-app-roadmap.md` / `docs/live2d-local-roadmap.md`

## 実装時に守るべき制約

- `npm run live2d4psd -- ...` を使い、マニフェスト由来の工程をスクラッチスクリプトで置き換えない（`AGENTS.md`）
- ソース画像・PSD・ログ等は Git 管理外の `.still2rig-psd/` に置く
- API キー・個人画像・ローカル絶対パス・モデル重みをトラッキングファイルに載せない
- `git init` / commit / push / publish / release はユーザー明示指示時のみ
- 品質主張を超えない（`productionReady` は構造+表情登録の自動判定であり、変形品質・モーションは別契約）
- 推論は長い GPU タスク（約30分）。開始前にアナウンスし、途中停止条件（入力ハッシュ不一致・環境問題・PSD欠落）で報告
- 日本語 UI 文言は「初見で分かる平易な日本語」、内部用語（job/WebGL/parameter/manifest 等）を画面に露出しない

## 実験ノート（2026-09-02 夜・追記）

### GUI/CLI 切り分け実験（結論）

- CLI 直実行・GUI（debug exe 直接起動）は完走（nvlddmkm Event 153 なし）
- wdio/tauri-driver（テストハーネス）経由の長時間推論でのみクラッシュ（Event 153 + forrtl window-CLOSE）。原因は E2E ハーネスのセッションタイムアウトによる console/window ライフサイクル干渉と判断
- WebView2 の GPU 使用は最大 32MB（無視できる）→ WebView2 競合説は否定
- E2E（wdio）で実推論（30分 GPU）を流す設計は不向き。ロードマップ方針（--from-layers / fixture 代替）が妥当

### ポーズ分割プロトタイプ（新規・実験・git 管理外）

- 目的: See-through の handwear/legwear/footwear（1枚レイヤー）をポーズ推定の関節位置で分割し、UpperArm/Forearm/Hand・Thigh/LowerLeg/Foot の分割候補（candidate）を生成
- 実装（実験用）: .still2rig-psd/pose-prototype/segment_layers.py
  - --job-id <ID> で任意ジョブの processed/layers を入力（汎用化済み）
  - --overlap-px（既定 40px）・--conf-threshold（既定 0.5）を変更可
  - 関節は座標取得のみに使用。分割はレイヤーのアルファマスクと関節ポリラインの重ね合わせ（overlap で candidate 同士を重複）
- モデル: .still2rig-psd/models/dw-ll_ucoco_384.onnx（DWPose-l / Apache-2.0、HF yzd-v/DWPose、revision 1a7144101628d69ee7a3768d1ee3a094070dc388）
  - 133kp（COCO-WholeBody）。先頭17点が COCO body（肩・肘・手首・股・膝・足首を含む）
- 入力の注意: レイヤー座標系（1280x1280）に合わせ、processed/layers/src_img.png を関節検出に使用（input/source.png は 2046x3074 で座標が合わない）
- 結果:
  - convert-1788359564296（GUI 直接完走ジョブ）: candidate 12種生成・分割漏れ 0%（pose-debug.png + candidates/*.png）
  - local-gpu / local-equiv（別画像）: 肘・手首が low_confidence（0.32〜0.37）で分割スキップ（安全側に動作・元レイヤー保持）
- 左右規約: candidate の L/R は画像左右（従来 -l/-r と同じ）。COCO は人物視点（鏡像）のため画像左の腕/脚 = COCO r_* 関節。レイヤー重心と関節の対応を実測検証して決定（推測固定ではない）
- 既存パイプライン（See-through → inspect_layers → buildPsd → QA）は未変更

### 明日の再開ポイント（ポーズ分割の続き）

1. （候補A）configs/layer-contract.json に UpperArm/Forearm/Hand・Thigh/LowerLeg/Foot・SideHair を追加し finalize へ統合（中規模・数時間）
2. （候補B）別の新規画像（新ジョブ）で当たり外れを評価してから統合判断（評価にはその画像の See-through 実行 約30分・GPU が必要）
3. 注意: WebUI での candidate 採用は重い（数日）ので後回し推奨。まず CLI / PSD 契約で完結させる

---

## ポーズ分割 正式統合 + WebUI Phase（実装完了 2026-09-03）

### 正式パイプライン統合（feat: integrate pose-guided Live2D layer splitting）

- `scripts/pose_split.py` を正式スクリプトとして追加（実験コードを scripts/ へ移行・debug 分離）
- finalize が pose_split を実行し、rig-manifest.json / pose-landmarks.json / candidate PNG を `processed/pose/` に生成
- `src/psd.mjs` の `expandPoseContract()` で ArmL/ArmR を細分化レイヤーに置換（character-side ごとに UpperArm/Forearm/Hand が全て accepted の場合のみ）
  - 脚（Thigh/LowerLeg/Foot）は Bottomwear の後に追加（現 layer-contract に粗い脚レイヤーが無いため）
- 品質状態: accepted / low-confidence / ambiguous / unavailable
- QA の `bodyBehindFace` を contract 駆動化（粗い Arm でも細分化でも Face より後ろなら正常）
- candidate は character-side 命名（画像左 = Character Right = *_R）

### WebUI Phase（feat(webui): add pose split review and overrides）

- pose split の品質状態表示（ジョブの「レイヤー編集」内の「ポーズ分割」パネル）
- ArmL / ArmR ごとに「自動 / 細分化を使う / 元の Arm を使う」を切替
  - ambiguous / unavailable の side は「細分化を使う」を強制不可（API が refused を返し粗い Arm を維持）
- 選択は `processed/pose/pose-overrides.json` に永続化（WebUI 再読み込みでも維持）
- finalize と WebUI rebuild は `resolvePoseContract()` を共有（override → 自動判定 → 粗い fallback）
  - rebuildPsd も expandPoseContract を適用するため、再生成で細分化レイヤーが消えない
- API: `GET /api/jobs/{jobId}/pose` / `POST /api/jobs/{jobId}/pose/choice`（サーバー側検証付き）
- rig-manifest の candidate に `parent` を追加（腕: UpperArm→Forearm→Hand、脚: Thigh→LowerLeg→Foot）＝将来の Rig Assistant 用（PSD はフラットのまま）

### Candidate プレビューの制約（将来対応）

- 脚（Thigh/LowerLeg/Foot）は WebUI では表示のみ。粗い脚レイヤーが layer-contract に無いため coarse/subdivided 切替は未実装
- candidate 画像のプレビュー、関節ドラッグ編集は未実装
- PSD はフラット構造のまま（グループ化・階層は rig-manifest の parent で表現、別 Phase）
- ポリライン再フィット（DWPose 誤検出の補正）は未実装（「怪しかったら粗い Arm を残す」方針で実用）

### 検証済み（既存3ジョブ・新規 See-through なし）

- normal（convert-1788359564296）: 既定=両腕細分化 / 粗い Arm への切替・復帰 / 重複なし / productionReady=true
- armbent: accepted 側のみ切替可・ambiguous 側は subdivided 強制不可（refused）
- overlap: 両腕とも粗い Arm 維持・脚の accepted candidate は利用
- rebuild 後も PSD layerOrder / QA が正しい・override は再読み込みで維持
- 回帰: `npm test` 17 pass / `webui tsc --noEmit` exit 0 / `self-test` ok

---

## Candidate プレビュー Phase（実装完了 2026-09-03 / feat(webui): add pose candidate previews）

- WebUI の「ポーズ分割」パネルに **candidate サムネイル表示**を追加（閲覧専用）
  - 腕: 実際の粗い Arm source + UpperArm / Forearm / Hand
  - 脚: Thigh / LowerLeg / Foot
  - accepted candidate のみ画像表示、ambiguous / unavailable 等で PNG が無い部位は「候補なし」
  - サムネイル **クリックで簡易オーバーレイ拡大**
- **粗い Arm は「実際に使用している source」を表示**（`firstExistingSource` の結果）
  - `handwear-l.png` / `handwear-r.png` が存在するケースはそれを使用
  - `handwear.png` 全体に fallback しているケースはラベルを **「元 Arm 全体」** と表示（左右個別でないことを明示）
- **active 表示はサーバーが返す `effective` に基づく**（フロントで coarse/subdivided 判定を再実装しない）
  - `GET /api/jobs/{jobId}/pose` が `effective: { ArmL: {state, source}, ArmR: ... }` を返す
  - 計算は `resolvePoseContract` + `resolveArmEffective`（finalize / rebuild / preview で同一）
- **`GET /api/jobs/{jobId}/layer-image/{fileName}`** を追加
  - `.png` のみ許可、`..` / `/` / `\` 禁止、`path.resolve()` 後も `processed/layers` 配下であることを検証
  - URL 生成は `encodeURIComponent(fileName)`
- **ソース解決ロジックを共有**: `buildPsd` / `firstExistingSource` / `resolveArmEffective` が同じ `firstExistingSource` を使い、採用ソースが PSD 組み立てとプレビューでドリフトしない
- 回帰: `npm test` 17 pass / `webui tsc --noEmit` exit 0 / rebuild → productionReady=true
- 検証: gen-678f647e（全 candidate 表示）・armbent（accepted 側のみ candidate 表示 / ambiguous 側は粗い Arm）・overlap（両腕粗い Arm + 脚 candidate）・override 変更で active が切替・不正画像パスは 404

### 現状の制約（将来対応）

- 関節編集・画像編集・再推定は未実装（閲覧のみ）。脚の coarse/subdivided 切替は Phase 1 で実装済み

---

## ポーズ分割 汎化検証完了（2026-09-03）

新規画像による GPU 回帰テストはここで一旦終了（追加 See-through は当面行わない）。

### 検証済み一覧（ポーズ分割機能は「検証完了」として扱う）

| ケース | ジョブ / 素材 | 結果 |
| --- | --- | --- |
| 正常系（標準正面立ち・既存） | convert-1788359564296 | 両腕細分化・脚細分化・productionReady=true |
| 正常系（腕を曲げた） | pose-eval-armbent | accepted 側のみ細分化・ambiguous 側は粗い Arm fallback・productionReady=true |
| 正常系（腕が重なる/交差） | pose-eval-overlap | 両腕粗い Arm・脚 accepted 利用・productionReady=true |
| **別キャラクター正常系** | gen-678f647e（新規画像・conf 0.86〜1.04） | 全12 candidate accepted・本人基準 L/R 正常・粗い Arm 重複なし・productionReady=true |
| **異常系（低 confidence）** | anomaly-t2（test_image2・conf 0.30〜0.46） | 全 candidate low-confidence → 粗い Arm へ安全 fallback・subdivided 強制は API が拒否・誤分割なし |

### 異常系テスト（test_image2）で確認できたこと

- 低 confidence 入力では腕を無理に細分化せず、**粗い ArmL/ArmR へ安全に fallback**
- unsafe な Arm への subdivided 強制はサーバー側で拒否（refused）
- 脚も accepted でなければ PSD に追加しない（無理に細分化しない）
- candidate に過拡大の疑いが出る場合（Hand_R 60,982px 等）も、low-confidence なら PSD 未使用のため実害なし
- test_image3 は異常系として実行不要と判断（test_image2 で安全 fallback を確認済み・素材も同種の低 confidence）

### 残課題（ポーズ分割とは別課題）

- **`mouth.png` が空になる問題**: 低品質入力（test_image2 等）で See-through が口を分離できず `mouth.png` が可視ピクセル 0 になる。requiredLayers（Mouth）不足で productionReady=false になる。
  - ポーズ分割の fallback は正常だが、これは **See-through 側（入力画像品質）起因**。対応は See-through 品質改善 or 入力画像の事前チェック（mouth 生成可否の判定）を別途検討。
- `test_image2` / `test_image3` は低 confidence 異常系テスト素材として保持。

---

## Mouth 空レイヤー対策 + 脚の扱い改善（実装完了 2026-09-03）

### Mouth 空レイヤー対策（feat: detect empty mouth layer with actionable warning）

- See-through が mouth.png を「透明な空レイヤー」として生成するケースを検出
  - `src/qa.mjs` の `requiredLayerIssues()` が、必須レイヤー不足を **missing（ソースなし）/ empty（ソースはあるが可視ピクセル 0）** に区別し、`qa-report.json` の `requiredIssues` に記録
- WebUI: `listLayers` が empty な必須レイヤーを一覧から除外し、`requiredIssues` を返す
  - 「不足: Mouth（空レイヤー）」表示 + 警告「口レイヤーが生成されませんでした」「元画像または別画像で口パーツを用意してください」+ repair コマンド案内（`npm run live2d4psd -- repair JOB --expressions <dir>`）
- 自動生成・補完はしない。正常ジョブでは挙動不変（requiredIssues 空）

### 脚の扱い改善（feat: refine leg status display in pose panel）

- WebUI の脚セクション表示を改善
  - **Foot unavailable → 「靴なし（素足の可能性）」** と明示（footwear 空を欠落ではなく意図的状態として表示）
  - low-confidence → 「低信頼」、ambiguous → 状態ラベル付き「候補なし」
- **粗い脚 fallback の構造整理**
  - `src/psd.mjs` の `expandPoseContract` Bottomwear 分岐に、将来 layer-contract へ粗い脚 target（例: LegL/LegR = ['legwear.png']）を追加した場合の展開方法をコメント化
  - `configs/layer-contract.json` の description に脚の扱いを注記

---

## 脚の coarse/subdivided 切替（Phase 1 完了 2026-09-03）

### 実装（feat: add coarse/subdivided leg choice with LegL/LegR fallback）

- layer-contract.json に **LegL/LegR（粗い脚 fallback）** を Bottomwear の直後に追加
  - sources: `['legwear-l.png', 'legwear.png']`（Arm と同じ左右分割 → 全体フォールバック）
- `expandPoseContract` を脚対応に統一（旧 Bottomwear 分岐の脚追加ロジックを削除）
  - **Thigh + LowerLeg が accepted → 細分化へ置換**（Foot は accepted のときだけ追加）
  - accepted でない側は **LegL/LegR（粗い脚）を残す** = 粗い脚 fallback（従来は「脚なし」だった）
- `applyPoseOverrides` / `resolvePoseContract` が **LegL/LegR の coarse/subdivided** を受理
  - subdivided は Thigh+LowerLeg accepted で可（Foot は任意 = 素足ケースを許容）
  - Arm は従来どおり UpperArm/Forearm/Hand の3つ accepted が必要
- `resolveArmEffective` → **`resolveLimbEffective`** に拡張（ArmL/ArmR/LegL/LegR の effective を返す）
  - 旧名 `resolveArmEffective` は互換エイリアスとして残置
- WebUI（layerEditor.ts）: 脚セクションを表示のみ → **Arm と同様の切替 UI** に変更
  - LegL/LegR ごとに品質バッジ（太もも/すね/足）+ サムネイル + 「細分化を使う / 粗い脚を使う / 自動に戻す」
  - Foot unavailable → 「靴なし（素足の可能性）」表示を維持
- vite.config.mjs: `POST /pose/choice` が ArmL/ArmR/LegL/LegR を受理、`GET /pose` の effective が Leg を含む
- 新規テスト `test/pose-contract.test.mjs`（7 テスト）で expand / override / resolve を検証

### 挙動の変化

- 脚の細分化が accepted でないジョブ（anomaly-t2 等）は、従来「脚なし」だったのが
  **LegL/LegR（legwear.png）が PSD に入る**（粗い脚 fallback）
- 脚 accepted ジョブ（armbent / overlap / convert 等）は従来どおり Thigh/LowerLeg/Foot へ置換（PSD 構成不変）

### 検証

- `npm test` 24/24 pass / `webui tsc --noEmit` exit 0
- WebUI 実機表示: armbent（脚=自動:細分化 + 足:靴なし note）・anomaly-t2（脚=自動:粗い脚 + 細分化 disabled + 説明 note）を DOM テキストで確認

---

## 関節編集と candidate 再生成（Phase 2 完了 2026-09-03）

### 実装（feat: add joint position editing with candidate regeneration）

- 関節編集 UI（WebUI ポーズパネル内）: 左腕/右腕/左脚/右脚のグループを切り替え、元画像（src_img）+ 対象レイヤー（handwear/legwear）上で
  肩・肘・手首・腰・膝・足首（COCO l_*/r_*・全12関節）を**ドラッグまたは数値入力**で調整できる
  - 調整済みの関節はオレンジ表示 + リストに「調整済み」表記
  - 画像は processed/layers の src_img.png + handwear/legwear.png を layer-image API で取得
- 保存 API `POST /pose/joints` → **`processed/pose/joint-edits.json`** へ差分保存（元位置へ戻すと自動で除去）
- 再生成 API `POST /pose/regenerate` → `pose_split.py --joints-file joint-edits.json` を再実行し、
  accepted candidate を processed/layers へコピーして PSD を再ビルド（最終化と同じ反映経路）
- `pose_split.py` に `--joints-file` を追加: 検出関節へ手動座標を上書きし、編集関節は confidence=1.0（手動確定）扱い
- `cli.mjs` assembleArtifacts（finalize / repair）も joint-edits.json があれば自動で `--joints-file` として渡す
  = 保存済み編集は以後の pose_split 再実行に再利用される
- `GET /pose` が `jointEdits` を返し、フロントは landmarks + jointEdits をマージして表示（保存直後でも編集位置を確認できる）

### 検証

- armbent で r_elbow を 529→500 に調整 → 保存 → 再生成:
  pose-landmarks の r_elbow が (500, 471.1) conf=1 に、rig-manifest の UpperArm_R/Forearm_R pixels が再分割されることを確認
  （検証後ジョブは復元済み・PSD ハッシュが元値 7dadbff0... と一致）
- `npm test` 24/24 pass / `webui tsc --noEmit` exit 0

### 制約

- 再生成は See-through venv（see-venv）の python で pose_split.py を実行（CPU DWPose 約2秒 + 画像処理）
- joint-edits は pose_split 再実行（regenerate / finalize / repair）でのみ分割へ反映。WebUI rebuild 単体では反映しない（更新済み rig-manifest を参照）

---

## Rig Assistant 連携用の出力仕様（Phase 3 完了 2026-09-03）

Rig Assistant 本体はこのリポジトリに実装しない。PSD Maker 側の出力を外部から安定して
読める公開仕様として整備した。

### 実装（feat: formalize Rig Assistant output spec with JSON schemas）

- **`docs/rig-assistant-output-spec.md`** を作成
  - 成果物への到達方法（`job.json` の `result` の相対パスを経由）
  - PSD レイヤー規約（粗い ArmL/LegL vs 細分化 target、layer-contract 順、Body 最前面）
  - rig-manifest（parent チェーン・quality の意味と Rig Assistant での扱い）
  - pose-landmarks（1280 座標・character-side COCO・手動修正は confidence=1.0）
  - joint-edits（差分のみ・regenerate/finalize/repair で反映）
  - 読み取り手順（外部プロジェクト側の JS 例）と互換性ノート
- **`configs/schemas/`** に JSON Schema を3点追加
  - `rig-manifest.schema.json` / `pose-landmarks.schema.json` / `joint-edits.schema.json`
  - 実ジョブの最新 pose_split 出力（parent 付き）がスキーマに適合することを確認済み
- **`job.json` の `result` に pose 成果物参照を追加**（`poseArtifactPaths`）
  - `rigManifest` / `poseLandmarks` / `jointEdits` の相対パス。Live2D 契約で pose 成功時のみ
  - finalize と repair の両方で更新（repair は pose_split を --job-id で再実行するため、
    ジョブ本体の processed/pose が最新）

### 補足・制約

- rig-manifest の `parent` は schemaVersion 1 の後期に追加。古いジョブ（armbent 等）の
  rig-manifest.json には無い場合がある。`repair` で pose_split を再実行すると最新形式になる
  （ドキュメントの互換性ノートに記載）

---

## mouth 空問題の修復導線（Phase 4 完了 2026-09-03）

See-through が mouth.png を空で生成する問題の、実用的な対処。

### 方針

- **口の自動補完は実装しない**（品質を保証できないため）
  - See-through が口を分離できないケースでは mouth.png / mouth_close.png が揃って無く、
    補完に使える安全な材料が無い。顔（face.png）からの機械的な切り出しは唇・輪郭・陰影の
    取り違えリスクが高く、「開閉できる口パーツ」としては使えない。
  - See-through 側の改善は別リポジトリ（ピン留め外部）のスコープ。このリポジトリでは
    **既存 repair を利用した手動修復導線を完成**させた。

### 実装（fix: allow mouth.png replacement via repair --expressions）

- **`scripts/inspect_layers.py` の `EXPRESSION_FILES` に `mouth.png` を追加**
  - 従来 `--expressions` で差し替えられたのは mouth_open / mouth_close / eye_close のみで、
    **肝心の mouth.png（live2d Mouth・anime25 mouth_close の基本レイヤー）が対象外**だった。
  - これにより `repair JOB --expressions <dir>` で、dir に置いた mouth.png を差し替えられる
    （mouth_open / mouth_close / eye_close も同ディレクトリで一括差し替え可）。
  - anime25 で mouth.png を `--layer-overrides` に置いた場合も、`--expressions` を使うよう
    inspect_layers が誘導する。
- **WebUI の口 empty 警告を明確化**（`layerEditor.ts`）
  - 「口の絵は自動では補完しません（品質を保証できないため）」を明記
  - repair コマンドと、置くべきファイル（mouth.png 必須 + mouth_open / mouth_close /
    eye_close は任意）を具体的に案内

### 検証

- anomaly-t2（mouth.png 可視ピクセル 0）の processed/layers に対して、
  口パーツを置いた `--expressions` で inspect_layers.py を実行
  - report の `expressionFiles: ["mouth.png"]`、出力 mouth.png の可視ピクセル 0 → 4800 を確認
- `npm test` 24/24 pass / `webui tsc --noEmit` exit 0

---

NEXT ACTION: 2026-10-30 時点（PSD2Live 実機確認まで完了）。

### 実機確認の結果（2026-10-30）

PSD2Live ポータブル v3.6.7 へ MCP で接続し、45層PSDの取り込み → モーション7本の登録 →
moc3 / model3.json 出力 → 描画確認まで通した。手順・ハンドル仕様・実測値は
`docs/motion3.md` の「PSD2Live での実機確認」にまとめた。

- 出力: `.still2rig-psd/cubism/20261030-035248z/`（`moc3` / `model3.json` / テクスチャ5枚 /
  `physics3.json` / `cdi3.json` / `cmo3` / `can3` / モーション7本）
- 数値検証: 登録した7クリップは元の `.motion3.json` と最大差 3e-5 で一致（`verify-motions.mjs`）
- 見た目: ポーズ比較シート5枚と、Cubism ランタイムのモーション描画7枚
  （`.still2rig-psd/psd2live-audits/review-20261030-035417z/`）、GIF 7本
  （`.still2rig-psd/motions/verify/preview/20261030-035248z/`）
- 判明した品質問題（`probe-parameter-effect.mjs` のハッシュ比較で確定）:
  - `ParamEyeLOpen` / `ParamEyeROpen` は閉じ目メッシュにキーがあるが、`Eye_Sleep_L/R` が
    非表示で開き目も不透明のままなので、瞬き・ウィンクが実機で見えない
    → **2026-10-30 に `ParamEyeLOpen` で解決**（`docs/mouth-lipsync.md`）
  - `ParamBrowLY` / `ParamBrowRY` は consumer が空で眉が動かない（未着手）
  - `ParamEyeBallX/Y` / `ParamEyeBallForm` も描画に反映されない（未着手）
  - 首・体・口・呼吸・髪は意図どおり動く（口は 2026-10-30 に閉じ↔開きの入れ替えも追加）

NEXT ACTION:
（各段階の操作ID・実測座標・検証方法は `docs/rig-motion-authoring.md` にまとめた）
1. ~~目のリグ修正~~ **完了（2026-10-30）**: `ParamEyeLOpen` で開き目 6枚（EyeWhite/Eye/Eyelash ×左右）と
   閉じ目（`Eye_Closed.png` を取り込んだレイヤー）が入れ替わる。`probe-parameter-effect.mjs` で
   「変化あり」、`hop` のフレーム `t0_483.png` で目が閉じることを確認。**ただし片目ずつ（ウインク）は
   不可**（開き目の絵が左右どちらにも両目ぶん入っている）。ウインクが必要なら `docs/rig-face.md` の
   46層PSD（左右分割の目）で PSD から作り直す。手順は `docs/mouth-lipsync.md`「実際に配線した手順」。
2. 眉のリグ修正: `ParamBrowLY/RY` に EyebrowL/R のメッシュ（またはワープ）を結び、
   同じプローブで「変化あり」にする。**目・口の配線で分かった手順（非表示レイヤーは描画されない →
   見えるレイヤーとして取り込む → 不透明度キーで入れ替える）がそのまま使える。**
   動かす量の目安と、左右別にできない制約は `docs/rig-motion-authoring.md` 段階1。
3. 腕リグのA/B評価（`docs/arm-rig-evaluation.md`）: PSD2Live の起動とトークンの手順は
   `docs/motion3.md` の「PSD2Live での実機確認」に記載。案A（既存45層）と案B（腕3分割）を
   同じ判定基準で比較する。45層モデルは既に腕5分割（`Shoulder/UpperArm/Elbow/Forearm/Hand` ×左右、
   隣接部の重なり43〜46%）なので、案Aはそのまま評価できる。34層の `character-fullbody-v1`
   （`.still2rig-psd/adopted/fullbody-v1/`、`docs/adopted-fullbody-model.md`）は予備。
   **PSD2Live 側で回転デフォーマと腕パラメータを作る具体手順（中心座標の実測値付き）は
   `docs/rig-motion-authoring.md` 段階4。**
4. ~~口パク~~ **完了（2026-10-30）**: `ParamMouthOpenY` が 0.24 を境に閉じ口↔開き口を入れ替える。
   `talk` の口パクと `hop` の「はっ」が動く。開き口は `assets/final/mouth/Mouth_Open.png` を
   表示レイヤーとして取り込んだもの（非表示レイヤーは描画されないため）。
   **段階を増やしたい場合は `.still2rig-psd/adopted/parts-v2/character-final-parts.psd`（51層）に
   `Mouth_A_Half`（丸い小開き）と `Mouth_I`（い）が非表示レイヤーとして入っている**ので、
   同じ方法で取り込めば3段階にできる（現状は2状態）。
5. 腕パラメータができたら `src/motionDefinitions.mjs` に「バイバイ」を追加し、
   `motion build` → `motion validate` → `import-motions.mjs` → GIF で確認する。
6. ジャンプ: 案A（アプリ側で上下にずらす）は実装済み（`src/hopLift.mjs`、`docs/hop-motion.md`）。
   2026-10-31 に**軽いジャンプ**へ調整した（頂点の浮き 70 → 40px、ずらし +72.5 → +42.5px。
   時刻と姿勢は不変）。
   WebUI には**確認用の描画面**を2つ追加済み（`webui/hop.html`＝動きの確認、
   `webui/model.html`＝完成 PSD を重ねたモデルの見た目。どちらも `npm run preview` から開く）。
   フレームは毎秒60コマで書き出した70コマを使う
   （`.still2rig-psd/psd2live-portable/render-hop-preview.mjs`）。残っているのは**アプリ側への配線だけ**で、
   モデルを描く画面で毎フレーム `model.y = baseY - hopOffsetDisplayPx(t, { displayHeight })` を適用する。
   Tauri アプリ（`desktop-app/`）にはまだモデルを描く画面自体が無いので、配線はその画面の実装後になる
   （`webui/src/modelPreview.ts` の「レイヤーを1枚に重ねる → その絵をずらして描く」手順がそのまま流用できる）。
   モデル内で完結させたい場合のみ、リグに `ParamBodyMoveY` を足す案Bへ進む。
   `hop` モーション自体は追加済みで、そのまま使える。
   **関節（膝・腕）を動かすのは未実施**（リグに腕・脚を回すパラメータが1つも無い）。トークンが
   入ったら `docs/hop-motion.md`「関節でジャンプ感を出す」の設計どおりに `ParamArmLA/RA`・
   `ParamKneeL/R` を作り（`docs/rig-motion-authoring.md` 段階4／4b）、`hop` に4本のカーブを足す。
   その前に `measure-hop-ground.mjs` で `HOP_RIG_FEET_RISE_KEYS` を測り直すこと（膝を曲げると
   沈み込みで足元が浮く量が変わる）。同じタイミングで **段階4c（胸の揺れ・`ParamBust` −15〜15＋
   `DeformBust` (545,280)–(725,470)＋`DeformHem` (420,480)–(850,680)）** も入れられる。
   胸は ±15px（画面 約6.6px）まで、裾はその 30%（±4.5px）、
   踏み切り 0.22 秒と着地 0.46 秒の両方で振る設計（近似で脇の下の隙間 0px・裾の穴 0）。
   枠の作り方と裾の重みは `docs/hop-motion.md`「作るもの」「裾がどこまで付いてくるか」。
   膝と違い足元の高さは変わらないので、こちらは測り直し不要。
7. ~~服を増やす~~ **絵が届いたので完了（2026-10-31）**: Tシャツの上に半袖シャツ、は
   `.still2rig-psd/clothing/overshirt-3layer/step3-body/character-overshirtbody.psd`（**48層**）として
   実データで完成した。層順は `Topwear → OverShirtSleeveL → OverShirtSleeveR → OverShirtBody → Neck`。
   `part add --scale 0.47 --offset 375,186` を3回、`overlapsFacePixels` 0・検証8項目と構造QA6項目が
   すべて true。3層を重ねた絵は1枚だった頃と見た目が同じ（差 0.02%・透明な隙間 0px）。
   （袖を分ける前の1枚版 `overshirt-final/character-overshirt.psd`＝46層も残してある）。
   **残りは2つ**:
   - Cubism で `OverShirtSleeveL/R` を肩・上腕の回転の子に、`OverShirtBody` を
     `DeformBodyZBreath` / `DeformBust` の配下に入れる（**トークンが要る**）。
     支点は `docs/rig-motion-authoring.md` 段階4/4b の `ParamArmLA/RA` の回転中心を使う。
   - 48層を採用するなら `src/finalAssets.mjs` の期待層数（45）を更新して `publish-final` を回す。
   手順・数字・45層前提の箇所は `docs/clothing-layers.md`（切り分けは「2c.」）。
8. それ以外の残タスクは 任意: 口 empty の完全自動化、Tauri デスクトップアプリ化、
   Anime2.5 契約の完全削除。
完了判定は `npm test` と `self-test` を通すこと。新規画像による GPU 回帰テストは当面行わない。
