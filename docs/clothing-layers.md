# 服を増やす（Tシャツの上に半袖シャツを着せる）

> 2026-10-31 作成。「服とか増やせる？Tシャツの上から着るような半袖シャツ」への回答。
> 実際に **48層のPSDを作って（上着は身頃＋左右の袖の3層）、構造QAと「モデルの見た目」ページで
> 確かめた**記録です。着丈は腰・袖は半袖に詰めてあります（「2b2.」）。
> 数値と画像の置き場も書いてあるので、この1枚で「できること／できないこと」が分かります。

## 結論

| 質問 | 答え |
| --- | --- |
| 層を増やすこと自体はできるか | **できる**。既存45層を1バイトも変えずに `OverShirt` を足せた（PSD2Live もトークンも不要） |
| 上から着た見た目になるか | **なる**。`Topwear` の直後（手前）に入れれば上に重なる。確認画像あり |
| いま足りないもの | **なし**。届いた上着の絵を **体に合わせて切り抜き**（`art-clip.mjs`・ゆとりは片側3px）、`part add` 3回で **48層のPSD（`overshirt-clip/psd/step3-body`）まで通した**。着丈は腰・袖は半袖。**その48層が `publish-final` の完成品になっている**（「クリップ方式・採用」「48層を完成品にする」）。残るのは Cubism 側で服の層をデフォーマに入れる作業（「足すときの手順」） |
| リグ（Cubism）に反映できるか | **トークン待ち**。読み込み直して服のデフォーマに入れる作業が要る（`DeformBodyZBreath` 配下） |
| そのまま足すと壊れるところ | **袖**。現行の層順は「腕が服より背面」なので、上着の袖が腕に付いてこない（下の「袖と腕」） |

## 実測した内容

スクリプト: `.still2rig-psd/_tmp/diag/overshirt-sim.mjs`（使い捨て。PSDは書き換えず、別名で書き出す）

1. `assets/final/psd/character-final.psd`（当時45層。2026-10-31 以降の公開版は上着の3層を足した48層）を読む。
2. `Topwear` の画素を白っぽく染め、中央を縦に開けて（前開き）`OverShirt` として
   **`Topwear` の直後**に挿入 → 書き出し。
3. 読み戻して検証 → 構造QA → プレビューで表示と胸の揺れの併用を確認。

結果（`.still2rig-psd/_tmp/diag/overshirt/report.json`）:

| 検査 | 結果 |
| --- | --- |
| 46層になっている | true |
| 元45層が名前・位置・表示・不透明度・RGBAハッシュすべて一致 | true |
| 追加層が1枚だけ・`Topwear` の直後 | true |
| 追加層の画素が指定どおり | true |
| ICCプロファイル維持 | true |
| 統合表示（キャッシュ）維持 | true |
| 構造QA（`src/qa.mjs`）: 必須層・重複名・可視画素・`bodyBehindFace`・`facePartsInFront`・`frontHairInFront` | すべて true |

画像: `preview-stage.png`（46層の重ね）、`preview-bust046.png`（胸の揺れ 0.46 秒と併用）。
**未知のレイヤー名が増えても構造QAは落ちません**（検査は契約に載っている名前だけを見る）。

揺れの範囲も画素で確認しました（`.still2rig-psd/_tmp/diag/overshirt-edges.mjs`）。
2枚の差分は**キャンバス y 283〜469 の行だけ**に現れ、枠の下端 470 より下は 0px です。
つまり上着とTシャツは同じ帯で一緒に動き、裾（枠の外）は動いていませんでした
（当時の設計どおり。裾を動かす形は 2026-10-31 に `DeformHem` として作り直しています。下の「丈の扱い」）。

### 分かったこと（実装に反映済み）

- ag-psd の `children` は **奥→手前**。上に着せるなら `Topwear` の**直後**（index +1）。
  1つ前に挿れると服の裏に隠れる（最初にそう作って確認した）。
- 胸の揺れの下見は、最初は `Topwear` 1枚だけを動かしていたため、
  **上に着た服が取り残された**（`preview-bust046.png` の初回版）。
  `src/bustSway.mjs` の `bustGarmentSpan()` を足し、
  **`Topwear` から `Neck` の手前までを1枚の服として一緒に動かす**ように直した。
  テストは `test/bust-sway.test.mjs`（13件。裾の枠と 30% の上限も検査）。
- リグ側も同じ考え方でよい: 追加した服の層を、`Topwear` と同じ
  `DeformBust` / `DeformBodyZBreath` の配下に入れれば、胸の揺れも呼吸も一緒に効く。
- 層を足す作業は `npm run live2d4psd -- part ref` / `part add` になった（`src/clothingParts.mjs`、
  テストは `test/clothing-parts.test.mjs` の9件）。書き出し→描く→検査がコマンドで完結する。
  `part add --scale` / `--offset` は、届いた絵の大きさ・位置が体と合わないときに使う（下の「届いた絵を体に合わせる」）。

## 袖と腕（ここが本題）

現在の層順（奥→手前）は次のとおりで、**腕は服より背面**です（`docs/quality-gates.md`）。

```
… Thigh/膝/すね/足 → UpperArm_* / Forearm_* / Hand_* → Topwear → Neck → Face → …
```

そのため上着を「1枚の絵」で足すと、**袖が腕の手前に来ます**。静止画では問題ありませんが、
`hop` やバイバイで腕を回すと、腕だけが動いて上着の袖がその場に残り、
腕が袖から抜けたように見えます。選べるのは次のどれかです。

| 案 | やること | 破綻 | 手間 |
| --- | --- | --- | --- |
| **袖なし**（ベスト・肩掛け・ポンチョ） | 身頃1枚を足すだけ | 腕の分割に触らないので出ない | 小 |
| **半袖を袖付きで** | `OverShirtBody` / `OverShirtSleeveL` / `OverShirtSleeveR` の3層に分け、袖を肩・上腕の回転デフォーマの子にする | 袖が腕に付いてくる（段階4/4b と同じ支点の実測値を使う） | 中 |
| 腕の手前に服を回す | 腕の層順を変える／腕を前後に分割する | 服と腕の前後が場面で入れ替わる。`configs/layer-contract.json` の拡張が要る | 大 |

「半袖シャツを上から」を素直にやるなら **3層に分ける案**です。袖の支点は
`docs/hop-motion.md`「関節でジャンプ感を出す」と `docs/rig-motion-authoring.md` 段階4/4b の
実測値（`ParamArmLA/RA` の回転中心）をそのまま使えます。

### 実データでの結果（2026-10-31・48層）

届いた上着の絵を上の3層に分けて、実際にPSDへ入れました。**そのまま入れると丈が長すぎた**
（裾がキャンバス y≈854＝太もも、袖は肘の下まで）ので、先に絵を詰めてから切り分けています
（「2b2. 丈・袖丈が合わないとき」）。

```
… Hand_R → Topwear → OverShirtSleeveL → OverShirtSleeveR → OverShirtBody → Neck → …
                     （袖）              （袖）              （身頃＝手前）
```

出力: `.still2rig-psd/clothing/overshirt-3layer/step3-body/character-overshirtbody.psd`（**48層**）

- 見た目は **半袖シャツ**。絵の範囲は x 389〜876・**y 202〜636**（裾は腰）、袖口は y≈470 で
  肘（`Forearm` の上端 y=438）のすぐ下です。袖の範囲は左 x 390〜497 / y 296〜470・
  右 x 757〜873 / y 290〜472。
- **身頃がいちばん手前**です。実際の服も、袖口（そでぐち）ではなく **袖ぐりの縫い目** が
  身頃側の上に来ます。身頃を手前にすると、切り口が身頃の裏に隠れて継ぎ目が見えず、
  腕を前に出しても前立て（ボタンの列）が袖に隠れません。
- 3層を重ねた絵は、詰めたあとの1枚の絵と**見た目が同じ**（差は切り口の1pxだけ。
  **317px＝0.02%**、最大 64/255、**透明な隙間 0px**、アルファの総量 100.09%）。
  数字は `.still2rig-psd/_tmp/diag/verify-split.mjs`。
- 肩を支点に ±14° 回しても、襟元から下の服（Tシャツ）が出ません
  （`preview-sleeve-move.mjs` で絵を作り、`sleeve-move-check.mjs` で色を数えると
  **Tシャツ色 0px**・肌 508px＝袖が退いたぶん前腕が見えるのは想定どおり）。
  肩の上（ヨーク）は身頃に残し、縫い目沿いだけ袖を身頃側へ 20px 重ねてあるためです。
- WebUI `/model.html` では 48層・表示38枚・`OverShirt*` が 20/21/22 番目・
  描画画素 **299,604**・コンソールエラー0。
- 袖を腕に付けるリグ（Cubism）はまだです。トークンが要ります（下の「Cubism でやること」）。

### ぶかぶかに見える理由（2026-10-31 実測）

「上着が大きすぎる」のではなく、**服の中に入るはずの体の断面が細い**ためです。
完成48層を測ると（`.still2rig-psd/_tmp/diag/garment-fit.mjs`）:

| 測った所 | 上着 | 体 | 差 |
| --- | --- | --- | --- |
| 肩幅 | x 389〜875（487px） | 肩＋腕 x 398〜868（471px） | ほぼ一致（±16px） |
| 袖口（いちばん広い行 y≈440） | 左 107px / 右 116px | その高さの腕 45〜46px | **2.3倍** |
| 裾（y=600） | x 432〜823（392px） | 脚 x 511〜754（240px） | **左右 79/69px 外** |
| 前開きから見えるTシャツ | 145px | 体の胴 301px | — |

- 上着の画素 108,538 のうち **45.8%**（行ごとの体の左右の外側だけを数えても **31.4%**）が
  **体のない所＝背景の上**。袖だけなら **87%** です。
- 原因は3つ。
  1. `--scale` で合わせたのは**胴の幅**だけで、**袖・脇・裾は体の断面と合わせていない**。
  2. **丈を 0.62 倍に詰めた**（「2b2.」）ので、袖は 3/4袖 → 半袖と短くなったのに**幅はそのまま**
     （＝幅広・丈短）。いちばん広い行が、腕がいちばん細い高さに来ています。
  3. 平らな絵では袖・裾の中の空白を「中の体」と読むが、重ねると本当に細い腕・脚があるので
     **余った布**として見える（白一色なので、余った布の陰影が全部しわに見える）。
- 等倍で見ると、襟ぐり（x 571〜605・最大 35px）・前開きの合わせ目（最大 13px）・
  裾のすき間（最大 45px）に**背景が抜けている**所もある（4帯合計 約 2,000px²）。
  ここは Cubism で変形すると開きやすいので、直すなら絵側で埋めるのが確実です。

確認画像: `.still2rig-psd/_tmp/diag/garment-fit/`
（`garment-fit.png`＝左が「体に上着を35%で重ねた図」・右が「体の外にある布を赤く塗った図」、
`sleeve-zoom-left.png`＝袖まわり3倍、`hem-zoom.png`＝裾2倍）。

直し方（コスト順）:

| 案 | やること | 効き方 / 限界 |
| --- | --- | --- |
| **描き直す**（推奨） | `ref-underlay.png` の上に上着を描く | 袖・裾が体の線に沿う。受け入れ基準は「袖口 ≦ 腕+20px・裾 ≦ 脚+20px・体の外の布 ≦ 20%」（`garment-fit.mjs` で測る） |
| 今の絵を絞る | `art-warp.mjs` の横絞りを袖の高さまで強める | **試作して不採用**（次の節）。数字は通るが、しわと輪郭線が潰れて絵が崩れる |
| 今の絵を切り抜く | `art-clip.mjs` で体の線に沿って切り抜き、切り口に輪郭線を足す | **採用**（「線画を保ったまま体に合わせる」）。線画は等倍で残り、**5/5 PASS**（体の外 4.5%・すき間 25px²）。ゆとりは片側3pxだけ。肩の切り口は 1px の階段で、袖は短く見える。48層PSDと公開版に反映済み |
| Cubism で沿わせる | 袖を腕に沿わせる変形を入れる | 静止状態がすでに浮いているので根本は変わらない |

### 幾何学ワープで合わせた結果（試作・**不採用**）

「描き直さずに、横だけ伸縮して体に合わせる」を実際に作って測りました
（`.still2rig-psd/_tmp/diag/art-fit.mjs`、出力 `.still2rig-psd/clothing/overshirt-fit/`）。

| 受入基準 | いまの配置 | 幾何学ワープ |
| --- | --- | --- |
| 袖口 ≦ 腕+20px | 61 / 69px ✗ | **18 / 20px ✓** |
| 裾 ≦ 脚+20px | 152px ✗ | **17px ✓** |
| 体の外にある布 ≦ 20% | 31.3% ✗ | **12.2% ✓** |
| 上着と体のすき間 | 559px² ✗ | **171px² ✓** |

**数字は全部通りますが、絵が崩れるので採用しませんでした。**

- 袖は腕の中心へ寄せて 107→70px に縮むため、**しわ・輪郭線が 0.65 倍に潰れて**
  波打ち、袖が「もじゃもじゃした帯」になります（`variants-sleeve.png` の2〜4枚目）。
  圧縮を弱めても（0.78 倍）同じ崩れ方をするので、強さの問題ではありません。
- 裾も 392→261px に縮むぶん、裾の輪郭線が**白いスジ**になって太ももに乗ります
  （`zoom-hem.png` 左）。
- 原因は「絵が体より 1.6〜2.3 倍広い」こと自体です。広い絵を縮める＝描かれた
  しわと線を縮めることなので、**線画は必ず壊れます**。きれいに合わせるには
  **体の線に沿って描き直す**しかありません（下の「描き直すときの道具」）。

### パーカー＋スパッツを合わせた結果（2026-10-31・試作／PSD未投入）

届いた**パーカー（フード付き・袖あり）とスパッツ**を、体を描き直さずに合わせました。
スパッツは**素足の上に履くもの**として扱い、**ウエスト → 股下 → 足首**まで脚に沿わせています。
`.still2rig-psd/_tmp/diag/art-fit-outfit.mjs` が本体、`check-outfit.mjs` が数値検証、
基準点は `.still2rig-psd/_tmp/diag/outfit-params.json`。出力は
`.still2rig-psd/clothing/outfit-fit/`（`HoodieBody` / `HoodieSleeveL` / `HoodieSleeveR` /
`Spats.png`・`preview.png`（全身）・`zoom-legs.png`・`zoom-shin.png`・`report.json`・`check.txt`）。

- **縦は3つの基準点で合わせます**: 肩（絵 y270 ↔ 体 y335）・裾（絵 1252 ↔ 体 548）・
  袖口（絵 1252 ↔ 体の手首 628）。身頃と袖で縦の縮尺が違う（身頃 4.61／袖 3.35）のは、
  そのためです。
- **袖・身頃・スパッツは別々に切り出して別レイヤー**にします（`part add` で着せる形と同じ）。
- 袖の内側は、**脇の下のすき間が 16px 以下の行だけ布で埋めます**。それより広い行は
  腕と胴が離れている行なので、埋めずに背景を見せます（脇の下の三角形）。
- **スパッツの縦は2区間**です: 股下より上（絵 y32〜672 → 体 y500〜630）と、
  股下より下の脚（絵 y672〜1118 → 体 y630〜足首 1145）。絵は腰まわりが縦に長く、
  脚は体の脚とほぼ同じ長さなので、**脚の部分はほぼ等倍（縦 0.87）**で入ります。
- **脚は左右別々に合わせます**: 1行ごとに「絵の左脚 → 体の左脚、絵の右脚 → 体の右脚」を
  対応づけるので、布が脚の形（太もも → ふくらはぎ → 足首）に沿って細くなります。
  y=760 より下では、スパッツは脚1本ごとに**必ず +6px**（左右 3px ずつゆとり）の幅になります
  （`check.txt` の「スパッツの幅 vs 脚の幅」の表）。両脚が繋がっている行（y≦630）と、
  脚の間が 8px 未満の行（y=760 ごろまで）は1枚の布にまとめ、
  **脚の間が 8px 以上開いた行は布で塞ぎません**（塞いでいる行は 0 行）。

| 受入基準（上の表と同じ） | この合わせ方 | 判定 |
| --- | --- | --- |
| 袖口 ≦ 腕+20px | 46px / 腕 40px ＝ **+6px** | ✓ |
| 裾 ≦ 脚+20px | 170px / 腰 217px ＝ **−47px** | ✓ |
| スパッツの裾 ≦ 脚+20px | 148px / 足首 142px ＝ **+6px** | ✓ |
| 体の外にある布 ≦ 20% | **6.2%**（y335〜1145） | ✓ |

体を覆えていない画素（服の穴）は、**腕 0.7%・胴 0.4%・スパッツの脚 0.0%**（`check.txt`）。
脚の内訳は太もも 0.1%・ひざ 0.0%・すね〜足首 0.0%、体の外に出た布は脚の部分で 6.7% です。
横方向の切れ目（= 服が途切れている行）は、脇の下の三角形が出る行だけです。
外形が1行で 6px 以上飛ぶのは **y=236 の1行だけ**で、これは絵のフードの上端が
平らなためです（絵 y26→32 で 4本の房から 327..895 の1本に変わる、絵自身の段差）。

**限界（数値で分かっていること）**

- 絵の脚は**体の脚より横に太く描かれています**（絵の脚1本は太もも側 526px・足首側 279px、
  体の脚は太もも 121px・すね 50px）。脚を体の幅に合わせるので、**しわは横に詰まります**
  （横 4〜8倍）。明るさのばらつきは絵 25.4 → 出力 36.7 でつぶれてはいません
  （`.still2rig-psd/_tmp/diag/probe-shading.mjs`）が、細い線は縦縞になりやすいです。
- 腰まわり（y500〜630）は絵の腰が縦に長いぶん、**縦に約5倍詰まります**。
  ジャージの裾（y548）より上は服の下なので見えません。
- フードは絵のままです。頭の層が手前に来るので見えませんが、首の高さ（y=285）では
  **フード 290px に対して顔 56px**（差 234px）あります。
  横を向かせたときは布が見えます。
- 袖と身頃で縦の縮尺が違うため、**脇の下で絵の陰の位置がわずかにずれます**
  （同じ体の行でも、袖は絵の上のほう、身頃は下のほうを読む）。

**重ね順**は「素足の上にスパッツ、その上にジャージ」です。スパッツは脚の層のすぐ手前
（`Foot_*` の後ろ・`Topwear` の手前）に置きます。この4枚は**まだ PSD に入れていません**。
入れるときは `part add` を4回、重ね順を `--after` で指定します
（`OverShirtSleeveL` / `OverShirtSleeveR` / `OverShirtBody` は `--after Topwear`、
スパッツは `--name Bottomwear --after Foot_R`）。見た目の最終確認は `npm run preview` で行います。

### 線画を保ったまま体に合わせる（クリップ方式・**採用**）

縮めるのではなく、**体に沿った形で切り抜いて、切り口に輪郭線を足す**方式です
（`.still2rig-psd/_tmp/diag/art-clip.mjs`、出力 `.still2rig-psd/clothing/overshirt-clip/`）。
内側（しわ・ボタン・前開き・襟）は **1px も動かない**ので、線画は等倍のまま残ります。
**2026-10-31 にこの方式を採用**し、`part add` 3回 → `publish-final` まで通しました（下の「採用した結果」）。

| 受入基準 | いまの配置 | 幾何学ワープ | クリップ（採用） |
| --- | --- | --- | --- |
| 袖口 ≦ 腕+20px | 61 / 69px ✗ | 18 / 20px ✓ | **−27 / −13px ✓** |
| 裾 ≦ 脚+20px | 152px ✗ | 17px ✓ | **+6px ✓** |
| 体の外にある布 ≦ 20% | 31.3% ✗ | 12.2% ✓ | **4.5% ✓** |
| 上着と体のすき間 ≦ 300px² | 559px² ✗ | 171px² ✓ | **25px² ✓** |

やっていること（`art-clip.mjs`）:

1. **切る位置**（行ごと、すべて「布の厚み＋最小限のゆとり」= **3px**）: 肩は「Tシャツ＋腕の外側 +3px」、
   脇は x475→502 / 791→763（y320〜360 で肩の線からなじませる）、袖はその行の腕 ±3px、裾は脚 +3px。
   目標より**外へは広げない**（縮める方向にだけ効かせる）。肩を落とさず、袖・身頃を横に膨らませないための値です。
2. **切り口に線を描く**: 切り取った側のいちばん外の画素を、絵から採った輪郭色
   （`rgb(76,76,88)`）で塗り、内側 4px をぼかす。元の輪郭の上を通っただけの行には描かない
   （描くと布の無いところに線が浮く）。
3. **前開きのすき間を塞ぐ**: 上着の前開きが Tシャツの胴より外まで開いているため、
   脇と胴のあいだの何も無いところ（最大 13px）が前開きから見える。絵を動かさず、
   前開きの縁を体の線まで伸ばして閉じる（今回 534px）。伸ばした所は**一様な薄い陰**
   （体の線に接する 2px だけ濃い）で塗る。行ごとに濃さを変えると縞に見えたためです。
4. **細切れを落とす**: 切り抜いたあとに残った 6px 未満の島は、線だけが浮くので消す。

見た目は `clip-preview.png`（全身）・`zoom-left-sleeve.png`（袖まわり）・`zoom-placket-l.png`
（前開き）・`.still2rig-psd/clothing/overshirt-clip/psd/step3-body/composite.png`（**完成48層を重ねた絵**）・
`fit-compare.png`（**変更前｜変更後**を横に並べたもの。`compare-sheet.mjs`）。
**残る限界**:

- 肩と脇の切れ目は機械的な 1px の階段で、4〜5倍に拡大すると分かります（等倍では見えません）。
- 袖は残る布が細い（いちばん広い行で 左 26px / 右 40px。腕は 53px）ため、**肩から肘までの短い袖**に見えます。
  袖の内側は身頃が手前にあるので、腕の見える所は覆えています。
- 袖の描かれた陰（灰）が上腕でそのまま残ります。絵の陰なので消していません。
- 前開きの内側に、絵にもともと描かれている紫の小片（前立ての陰）が Tシャツの上に出ます。
- 手描きの柔らかさは無いので、最終的には絵の判断です。

### 採用した結果（48層・2026-10-31）

```
npm run live2d4psd -- part add <45層の基本PSD> --png .../OverShirtSleeveL.png --name OverShirtSleeveL --after Topwear --out .still2rig-psd/clothing/overshirt-clip/psd/step1-sleeve-l
npm run live2d4psd -- part add .../step1-sleeve-l/character-overshirtsleevel.psd --png .../OverShirtSleeveR.png --name OverShirtSleeveR --after OverShirtSleeveL --out .../psd/step2-sleeve-r
npm run live2d4psd -- part add .../step2-sleeve-r/character-overshirtsleever.psd --png .../OverShirtBody.png --name OverShirtBody --after OverShirtSleeveR --out .../psd/step3-body
npm run live2d4psd -- publish-final
```

- 切り抜き後のPNGは**すでに1280×1280**なので `--scale` / `--offset` は付けません（`transform: null`）。
- 3回とも `ok: true`・`originalLayersExact: true`・`structuralPass: true`・`overlapsFacePixels` **0**、48層。
- `publish-final` は `warnings: []`。`assets/final/manifest.json` は `psd.layerCount` **48**・
  `adoptedFrom.report` が今回の `step3-body/report.json`・`addedParts` が3層・`base` が口線補修の45層。
- 袖を ±14° 回す試し（`preview-sleeve-move.mjs` → `sleeve-move-check.mjs`）でも
  **Tシャツの色が出た画素 0**（肌 718px は袖が退いたぶん前腕が見えるだけ）。
- 完成PSDを重ねた絵が `.still2rig-psd/clothing/overshirt-clip/psd/step3-body/composite.png`
  （レンダは `.still2rig-psd/_tmp/diag/render-psd.mjs`）。

### 描き直すときの道具（下絵と判定）

```
node .still2rig-psd/_tmp/diag/art-fit-guide.mjs     # 下絵（体 + 目標の線）
node .still2rig-psd/_tmp/diag/art-clip.mjs          # 切り抜き方式で合わせる（描き直さない試作）
node .still2rig-psd/_tmp/diag/art-fit-check.mjs     # 受入基準の判定（PNG 3枚を渡して測る）
```

- `fit-guide.png`（1280×1280）: **灰=体**（この上に描く）、**緑=目標の線**
  （身頃の脇は x 478→505 / 788→760、袖はその行の腕 ±8px）、**赤=いまの上着の外形**。
  赤より内側・緑に沿って描けば、ぶかぶかに見えません。
- 描いたら `art-squash.mjs` → `art-sleeves.mjs` → `part add` のあいだで
  `art-fit-check.mjs SLEEVE_L.png SLEEVE_R.png BODY.png` を実行すると、
  4つの基準の PASS/FAIL が出ます（全部 PASS なら 0 で終了）。

### Cubism でやること（トークンが入ったら）

PSD 側は48層で揃っています。残りは Cubism（PSD2Live 経由）で服の層をデフォーマに入れる作業だけです。

1. 完成PSD（`assets/final/psd/character-final.psd`・48層）を読み込み直す。
2. `OverShirtBody`（身頃）を `Topwear` と同じデフォーマの配下へ入れる。
   胸の揺れも呼吸も `Topwear` と一緒に効く（`src/bustSway.mjs` の `bustGarmentSpan()` と同じ考え方）。
   裾も動かすなら、`DeformBust` の子として `DeformHem`（枠 (420,480)–(850,680)）を作り、
   **服の層は `DeformHem` の配下**へ入れる（親の `DeformBust` の胸ワープも一緒に効く。`docs/hop-motion.md`）。
3. `OverShirtSleeveL` / `OverShirtSleeveR` を、腕の回転デフォーマ（`ParamArmLA` / `ParamArmRA`）の子へ入れる。
   支点は段階4/4b の実測値（肩 **左 (520,293) / 右 (760,293)**）。
4. 肩を ±14° 回して、襟元から下のTシャツが出ないことを確認する。
   手元の画素検査（`preview-sleeve-move.mjs` → `sleeve-move-check.mjs`）では
   **Tシャツ色 0px**・肌 508px（袖が退いたぶん前腕が見えるのは想定どおり）。
   Cubism でも同じ見え方なら合格です。

丈の扱いは 2026-10-31 に作り直しました。胸の枠は **(545,280)–(725,470)** のまま
（横に広げると脇の下に隙間が出るので、x は 545–725 が上限）ですが、**裾用にもう1つ
ワープデフォーマ `DeformHem`** を足し、裾（実測 y=636）を胸の **30%** だけ動かしています
（胸 15px に対し裾 4.5px。画面 560px 表示で約 2px）。枠は **(420,480)–(850,680)**、
横10分割・縦3分割で、外側の列と上下の行は固定です（`src/bustSway.mjs` の
`BUST_HEM_RECT` / `BUST_HEM_PROFILE` / `BUST_HEM_FOLLOW`）。

- 枠の上端 480 は**袖の終わり（469/471）より下**に置いています。上へ広げると袖まで動きます。
- 枠の下端 680 は**裾（636）より下**（＝服が無い所）。ここで動きを 0 に戻すので、
  裾より下に「揺れの境目」が出ません。
- 左右 420 / 850 は白シャツの端（実測 432〜823）の外側。端の列を固定しても服に触れず、
  裾の角はなだらかに動きます。
- 近似シミュレーション（`.still2rig-psd/_tmp/diag/warp-sim.mjs`、完成48層を合成して
  列ごとに動かす）では、±15px・±18px のどれでも**裾が 4.5〜6px 動き、服が消えた列 0**。
  「裾は胸と同じだけ動かすと、服全体が上下に伸び縮みして見える」ため、あえて 30% にしています。
- 裾の下にはレギンスがあるので、裾が上がると下から見える量が増えるだけ（穴にはなりません）。

### 48層を完成品にする（2026-10-31・対応済み）

`publish-final` は「口線補修の45層PSD」と「その上に服を足したPSD」を見分けて、
**服を足したほうを完成品に選びます**（`src/finalAssets.mjs`）。

- 見分け方: `part add` が残す `report.json`（`ok` / `source` / `psd` / `layerCount` /
  `checks.originalLayersExact` / `structuralQa`）を `source` の先へたどり、
  **口線補修のPSD（またはその公開コピー `assets/final/psd/character-final.psd`）に着くもの**
  だけを採用します。別のPSDから作った服は自動では採用しません（`--psd` で明示すれば公開できます）。
- 期待する層数は `report.json` の `layerCount`（今回は48）。45固定ではありません。
- 口パーツ（5枚）は口線補修の出力のまま。服は口より後ろ（背面側）に足すので、口の画素は変わりません。
- 実行と結果: `npm run live2d4psd -- publish-final` → `warnings: []`。
  `assets/final/manifest.json` は `psd.layerCount` **48**・`adoptedFrom.command` `part add`・
  `addedParts` `[OverShirtSleeveL, OverShirtSleeveR, OverShirtBody]`・`base.run` に口線補修の実行。
  `Mouth_Open.png` の SHA-256 は公開前と同一（`d1eb075c…`）。
- `configs/layer-contract.json` の `Topwear` と `Neck` の間に `OverShirtSleeveL` / `OverShirtSleeveR` /
  `OverShirtBody` を追記（任意層）。See-through の出力には無い名前なので **通常のビルドでは作られず**、
  絵があるときだけ `Topwear` の手前・`Neck` の後ろに入り、構造QAの `bodyBehindFace` の対象にもなります。
- 注意: **`part add` は必ず45層の基本PSDに対して実行する**。公開済みの
  `assets/final/psd/character-final.psd` は48層なので、そこへ足すと同じ服が二重になります。

## 上着のPNGの作り方（手順）

絵は「描く」しかありませんが、**位置合わせと検査はコマンドで済む**ようにしてあります。
下の3ステップで、描いた絵が正しい位置・大きさかを機械的に確かめられます。

### 1. 下絵とガイドを書き出す

```
npm run live2d4psd -- part ref assets/final/psd/character-final.psd --out .still2rig-psd/clothing/ref
```

| ファイル | 中身 | 使い方 |
| --- | --- | --- |
| `ref-underlay.png` | 完成キャラを白背景に重ねた絵（1280×1280） | **これを一番下の層に置いて、その上に描く** |
| `ref-guides.png` | 下絵＋位置のガイド線 | ガイドを見ながら描く（書き出しには使わない） |
| `ref-canvas.png` | 背景透過の合成 | 透過の見え方を確かめる |
| `ref-Topwear.png` | 服だけを抜き出した絵 | 服の形を流用する／染め替えるときの元 |
| `ref.json` | 座標・ガイドの色・服の範囲・袖の終わり | 数値の確認（下の表と同じ値） |

ガイドの色（`ref.json` の `guides.colors` と同じ）:

- **オレンジ** = 胸の揺れの枠 `(545,280)–(725,470)`。この枠の外は揺れに付いてこない
- **青** = いまのTシャツの袖が終わる高さ（実測 **y=359**。袖丈を決めるときの目安）
- **灰** = キャンバス外周と体の中心（x≈634。胸の枠の中心は x=635）

### 2. 描く（絵の条件）

| 条件 | 値 | 理由 |
| --- | --- | --- |
| キャンバス | **1280×1280**（PSD と同じ。トリミングしない） | 全層がキャンバス全面の RGBA。切り取ると位置がずれる。**届いた絵が別サイズなら `--scale` / `--offset` で合わせられる**（下の節） |
| 形式 | 8bit RGBA の PNG（背景は透明） | 透過を保つため |
| 描くもの | 上着の部分だけ（体・顔・髪は描かない） | 下の服と体はそのまま残す |
| 太らせ方 | 体の線より **4〜8px 外側** | いまの服の幅は x 483〜783（実測） |
| 丈（裾） | 揺れに付いてほしければ **y=470 より上**で終える。今回は絵を詰めて**腰（y=636）**で終え、裾は揺らさない（「2b2.」） | 枠の外は動かさない設計（下の「丈」） |
| 前開き | 中央 x=640 付近を **幅34px 透明**にする（または身頃を左右に分ける） | 下のTシャツを見せる |
| 袖 | 半袖なら青い線（y≈359）あたりまで。**袖を付けるなら3層に分ける**（「袖と腕」） | 腕が服より背面のため |

ファイル名（`part add` の `--name` に渡す名前）:

- 袖なし（ベスト・肩掛け）: `OverShirt`（1枚）
- 袖付き: `OverShirtSleeveL` / `OverShirtSleeveR` / `OverShirtBody`（3枚）。
  奥から **左袖 → 右袖 → 身頃** の順に入れる（身頃を最後＝いちばん手前。理由は「袖と腕」）。
  2回目以降は `--after` で直前に入れた層を指定する:

```
npm run live2d4psd -- part add BASE.psd --png OverShirtSleeveL.png --name OverShirtSleeveL --after Topwear
npm run live2d4psd -- part add OUT1.psd --png OverShirtSleeveR.png --name OverShirtSleeveR --after OverShirtSleeveL
npm run live2d4psd -- part add OUT2.psd --png OverShirtBody.png    --name OverShirtBody    --after OverShirtSleeveR
```

（`BASE.psd` は `assets/final/psd/character-final.psd`、`OUT1` / `OUT2` は直前の出力
`character-<名前>.psd`。3枚を1枚ずつ検査できるので、どこで崩れたかが分かります）

### 2b. 届いた絵を体に合わせる（`--scale` / `--offset`）

外から届く絵（他ツールで描いたもの・生成したもの）は、たいてい **1280×1280 でも、
体の位置とも合っていません**。とくに服だけを平らに描いた絵（フラットレイ）は、
袖が左右に張っていて、そのまま重ねると肩がずれて袖が体の外に浮きます。
そこで `part add` に **拡大率（`--scale`）と位置（`--offset X,Y`）** を足してあります。

```
npm run live2d4psd -- part add assets/final/psd/character-final.psd \
  --png .still2rig-psd/clothing/art/overshirt-drawn.png --name OverShirt \
  --scale 0.47 --offset 375,186
```

`--scale` は拡大率（1 = 元の大きさ）、`--offset` は **キャンバス左上から見た絵の左上の位置**です。
指定した絵はその場で 1280×1280 に収められ、**PSD にはキャンバス全面の層として入ります**
（`part add` の出力フォルダの `OverShirt.png` が、収めたあとの絵です）。

決め方の目安（実測値つき）:

| 手順 | 見る値 | この絵の場合 |
| --- | --- | --- |
| 1. 倍率を決める | 体の胴の幅（`ref.json` の `layerBounds` = x 483〜783、約300px）と、絵の胴の幅を比べる | 絵の胴が約640px → **0.47**（640 × 0.47 ≒ 300） |
| 2. 横位置を決める | 体の中心 x≈634 に、絵の中心（襟の中央）を合わせる | 絵の中心 548 → **375**（634 − 548 × 0.47） |
| 3. 縦位置を決める | 絵の襟の上端を、あごのすぐ下（`Face` の下端 y=201）に置く | 襟の上端 36 → **186**（201 − 36 × 0.47、襟は y=203 から） |
| 4. 確かめる | `report.json` の `transform` / `artBounds` / `overlapsFacePixels` | `artBounds` x 375〜891・y 202〜854、`overlapsFacePixels` **0** |

コツと限界:

- **`overlapsFacePixels` が 0 になるまで上に詰める**のが基本。0 でないと顔に服がかかります
  （0 以外でも止めはしません。判断は見た目で）。
- 拡大率を上げると丈も伸びます。この絵は素のままだと **裾が y≈854**（太もも）まで来て
  上着というより長いシャツになるので、**先に絵を詰めてから**入れています（「2b2.」）。
- 縮小は**面積平均**（`placeArtwork`）。1px の輪郭線が消えにくく、透明部分が黒ずみません。
  拡大は同じ画素が広がるだけなので、ぼかしは入りません（必要なら元の大きさで描き直す）。
- 絵の**中に別の服が描かれている**ことがあります。今回の絵は「白いシャツ＋内側に白いタートル」が
  1枚に描かれていたため、**前開きの内側（内側のシャツ）を透過**させて、
  下のTシャツが見えるようにしてから入れています（`overshirt-original.png` が届いたままの絵）。
  透過の手順は `.still2rig-psd/_tmp/diag/art-cutout.mjs`（輪郭の暗い線を壁に、胸の中央から
  明るい画素を塗り広げる。今回の指定: 種 (520,620)・しきい値 170・x 330〜700・行内の仕上げ
  390〜665・裾の始末 390,1325〜690,1355）。**絵を描き直すときは、この下ごしらえもやり直す**。

### 2b2. 丈・袖丈が合わないとき（絵を詰める）

届いた絵は「長い上着＋3/4袖」でした。`--scale` は縦横同じ倍率なので、これで丈を合わせると
胴の幅まで細くなります。そこで **入れる前に絵の縦横の形だけを作り直す**前処理を1本はさみます
（線・陰影・ボタンは描き直さず、画素を引き伸ばす／縮めるだけ）。

```
node .still2rig-psd/_tmp/diag/art-squash.mjs     # 設定は art-warp.mjs
node .still2rig-psd/_tmp/diag/art-sleeves.mjs    # 詰めた絵を3枚に分ける
```

変換の決め方（`.still2rig-psd/_tmp/diag/art-warp.mjs`）:

| 変換 | 値 | 理由 |
| --- | --- | --- |
| 縦（丈） | 元の絵の **y≦200 は無変換**、その下を **0.62 倍** | 襟（顔まわり）の形を変えずに、裾をキャンバス y≈854 → **636**（腰）へ上げる |
| 横（裾の張り） | 詰めたあとの **y=380〜950** で 1.0 → **0.82** へ内側に絞る | フラットレイの絵は裾が左右に張り、そのまま重ねると**腕が隠れる**。絞ると裾が体の線に沿い、袖も少し内へ振れて腕に乗る |
| 中心 | x=**548**（絵の中心） | 左右に同じ量だけ絞る |

- 詰めたあとの絵は `overshirt-squash.png`（1096×**966**）。`--scale` / `--offset` は
  **今までと同じ 0.47 / 375,186** で、襟の位置（あごの下）は動きません。
- 縫い目など**絵の座標で書いた値は元の絵のまま**で構いません。`art-sleeves.mjs` が同じ変換
  （`warpPoint`）を通してから切り分けます。変換を2か所に書かないための作りです。
- 限界: 縮めた分だけ、しわやボタンが縦に 0.62 倍されて少し横長になります（表示サイズでは
  ほとんど分かりません。`zoom-placket.png` のような等倍の確認画像では分かります）。
  **柄・ロゴ・文字が入った絵には使えません**。大きく形を変えたいときは、元の大きさで描き直す
  ほうがきれいです。

### 2c. 1枚の絵を「身頃＋左右の袖」に分ける

袖を腕に付けるには、絵を **身頃 / 左袖 / 右袖** の3枚に切り分けます。
切り口は**袖ぐりの縫い目**（絵の中の、袖と身頃の境目の線）に合わせます。

```
node .still2rig-psd/_tmp/diag/art-sleeves.mjs
```

このスクリプトは `overshirt-squash.png`（「2b2.」で詰めたあとの絵）を読みます。
下に書く縫い目の座標は**元の絵のまま**で、`art-warp.mjs` の `warpPoint` を通してから使います。

書き出し先（すべて `.still2rig-psd/clothing/art/`）:

| ファイル | 中身 |
| --- | --- |
| `overshirt-body.png` | 身頃（袖の部分は透明。ただし縫い目沿いの 20px は袖と重なる） |
| `overshirt-sleeve-l.png` / `overshirt-sleeve-r.png` | 左右の袖 |
| `overshirt-split.png` | 確認用（身頃=青 / 左袖=赤 / 右袖=緑） |

決め方（実測値・この絵の場合）:

- 縫い目の位置は、行ごとの暗い画素を出して測ります
  （`node .still2rig-psd/_tmp/diag/art-seam.mjs 0 400` と `700 1096`）。
  候補の線が正しいかは `art-seam-draw.mjs` で絵に重ねて目で確かめます。
- **左右は対称ではありません**（右の袖は外へ張り出している）。片方を鏡像にすると右袖が
  細くなりすぎて、腕を動かしたときに袖の一部が身頃に残ります。
- 左袖の縫い目（肩の下 `(170,280)` から袖口の内側 `(224,850)` まで）:
  `(186,330) (206,370) (198,420) (188,470) (187,510) (196,550) (212,600) (232,650) (245,700) (243,750) (232,800)`
- 右袖の縫い目（`(830,300)` から `(845,860)` まで）:
  `(845,380) (843,450) (841,520) (840,590) (842,660) (834,720) (830,780) (835,830)`
- 上の座標のうち **y≧604 は詰めたあとの袖口より下**です（袖の画素がないので害はありません）。
  「2b2.」でさらに詰めると、この端点も自動で一緒に動きます（`warpPoint` を通しているため）。
- **肩の上（ヨーク）は身頃側に残します**。袖を肩の上の方まで含めると、腕を回したときに
  襟元に下のTシャツが出ます（この絵で実際に起きました。`preview-sleeve-move.mjs` で確認できます）。
- 境界の画素は**どちらか一方にだけ**入れます（両方に入れると、重ねた画素が薄くなります）。
- 身頃は「元の絵 − 左右の袖」で作ったうえで、**縫い目の内側だけ袖を 20px 身頃側へ重ねます**
  （身頃がいちばん手前なので重なりは見えず、袖を回しても継ぎ目から下の服が出ません）。
  重なりは「身頃の画素から 20px 以内」に限るので、袖口や外側の輪郭には付きません。

切り分けたあとは、`Topwear` の直後へ3回に分けて入れます（この絵での実際のコマンド）:

```
npm run live2d4psd -- part add assets/final/psd/character-final.psd --name OverShirtSleeveL \
  --png .still2rig-psd/clothing/art/overshirt-sleeve-l.png --scale 0.47 --offset 375,186 \
  --after Topwear --out .still2rig-psd/clothing/overshirt-3layer/step1-sleeve-l
npm run live2d4psd -- part add .still2rig-psd/clothing/overshirt-3layer/step1-sleeve-l/character-overshirtsleevel.psd --name OverShirtSleeveR \
  --png .still2rig-psd/clothing/art/overshirt-sleeve-r.png --scale 0.47 --offset 375,186 \
  --after OverShirtSleeveL --out .still2rig-psd/clothing/overshirt-3layer/step2-sleeve-r
npm run live2d4psd -- part add .still2rig-psd/clothing/overshirt-3layer/step2-sleeve-r/character-overshirtsleever.psd --name OverShirtBody \
  --png .still2rig-psd/clothing/art/overshirt-body.png --scale 0.47 --offset 375,186 \
  --after OverShirtSleeveR --out .still2rig-psd/clothing/overshirt-3layer/step3-body
```

（`\` は bash 用。PowerShell はバッククォートか1行で書く。出力フォルダは
`--out` を省けば `.still2rig-psd/clothing/part-<日時>` になり、3回それぞれの `report.json` で
`ok` / 層順 / `overlapsFacePixels` を確認できます）

入れ終わったら、1枚だった頃と同じ絵になっているかを確かめます:

```
node .still2rig-psd/_tmp/diag/verify-split.mjs
```

実測（今回）: 48層・層順 `Topwear → OverShirtSleeveL → OverShirtSleeveR → OverShirtBody → Neck`、
袖の範囲は左 x 390〜497 / y 296〜470・右 x 757〜873 / y 290〜472、身頃は x 389〜876 / y 202〜636。
3層を重ねた絵と、詰めたあとの絵を同じ倍率で置いたものとの差は
**317px（0.02%）・最大 64/255・透明な隙間 0px**、アルファの総量は **100.09%**（重ねた20pxぶん）。
差はすべて縫い目沿い（x 390〜874・y 290〜473）に出ます＝切り口の1pxだけです。
WebUI `/model.html` の描画画素は **299,604**（詰めたぶん、長い版の 352,959 より少ない）。

**絵を描き直したら、縫い目の座標も測り直してください**（`art-seam.mjs` と `art-seam-draw.mjs`）。

### 3. 入れて検査する

```
npm run live2d4psd -- part add assets/final/psd/character-final.psd ^
  --png .still2rig-psd/clothing/art/OverShirt.png --name OverShirt
```

（PowerShell は行末の `^` の代わりにバッククォート。1行で書いても同じです）

出力は既定で `.still2rig-psd/clothing/part-<日時>/`、`--out DIR` を付ければそのフォルダです
（今回の実データは `--out .still2rig-psd/clothing/overshirt-final` に入れました）:

| ファイル | 中身 |
| --- | --- |
| `character-overshirt.psd` | 追加後のPSD（45→46層） |
| `OverShirt.png` | 使った絵の控え（同じ画素か検査済み。`--scale`/`--offset` を付けたときは収めたあとの絵） |
| `report.json` | 検査結果・層順・絵の範囲・`transform`・`overlapsFacePixels` |

`report.json` で見るところ:

| 項目 | 期待 | 意味 |
| --- | --- | --- |
| `ok` | true | 下の検査が全部 true |
| `checks.originalLayersExact` | true | 元45層が名前・位置・表示・不透明度・画素すべて一致 |
| `checks.addedAboveTarget` | true | 追加層が `Topwear` の直後（＝服の上） |
| `checks.iccExact` / `inputUnchanged` | true | 色プロファイル維持・元PSDを書き換えていない |
| `artBounds` | キャンバス内の座標 | 描いた絵の範囲。`null` は全透明（エラーで停止） |
| `transform` | `--scale` / `--offset` の値と元の絵の大きさ | `null` なら絵をそのまま入れた（大きさ変換なし） |
| `overlapsFacePixels` | **0** | 顔の画素と重なった数。0でないなら位置か大きさがずれている |
| `structuralQa.structuralPass` | true | 本番と同じ構造QA（45層のPSDなら true） |

絵がまだ無いときは、`--png` の代わりに `--placeholder` を付けると、
**既存の服を明るく染めて前を開けた仮の絵**で同じ検査まで通せます
（本番の絵ではありません。配線の確認専用）。

### 4. 見た目を確認する

```
npm run preview
```

既定では `assets/final/psd/` だけを一覧に出すので、出力フォルダを見るには
`LIVE2D4PSD_MODEL_PSD_ROOT=.still2rig-psd/clothing/part-<日時>` を付けて起動します
（PowerShell は `$env:LIVE2D4PSD_MODEL_PSD_ROOT='.still2rig-psd/clothing/part-<日時>'; npm run preview`）。
`/model.html` で胸の揺れを入れると、上着も一緒に動くことを確認できます。

## 絵を用意する方法（コスト順）

1. **上着だけの透過PNGを描く／描いてもらう（推奨）**
   既存45層は無傷。`Topwear` と同じキャンバス座標で、体に沿った形に切り抜きます。
   前開きにするなら身頃を左右に分けるか、中央を透明にします。
   届いた絵がキャンバスと違う大きさ・位置なら `--scale` / `--offset` で合わせます（「2b.」）。
   絵の中に**別の服まで描かれている**場合は、前開きの内側を透過させてから入れます
   （今回の `overshirt-original.png` → `overshirt-drawn.png` がその例）。
2. 既存の服を染め替えて「別の服」にする（衣装差分）
   いちばん簡単ですが「上から着る」ではなく「着替える」です。
3. See-through を回し直す（**非推奨**）
   1枚絵に上着を描いた状態から全身の層を作り直すことになり、GPUで数十分かけたうえ、
   いまの口パーツ5枚・口線補修・鼻の復元・目表情4枚の作業を **やり直し** になります。
   服を足すためだけにこれを選ぶ必要はありません。

## 足すときの手順（コマンド）

1. 上着のPNGを用意する（上の「上着のPNGの作り方」。身頃／袖を分けるかは「袖と腕」の表で決める）。
2. `npm run live2d4psd -- part add FILE --png PNG --name NAME` で層を足し、読み戻し検証まで通す
   （`src/clothingParts.mjs`。`Topwear` の直後に挿入し、`writePsdBuffer` → `preserveComposite`
   → 読み戻し検証という、`src/expressionPsd.mjs` と同じ形の処理）。
   絵がキャンバスと合っていないときは `--scale` / `--offset` を付ける（「2b.」）。
   袖付きなら左袖→右袖→身頃の順に3回実行する（2回目以降は `--after OverShirtSleeveL` のように位置を指定。
   身頃を最後にすると、切り口が身頃の裏に隠れる）。
3. 構造QAを通す（`part add` が `structuralQa` として同時に記録する）。層名は
   `configs/layer-contract.json` の `Topwear` の直後に追記済み（前後関係の検査対象になる）。
4. `npm run preview` → `/model.html` で静止画と胸の揺れを確認。
   腕を回したときの袖は、トークンが入ってから Cubism で確認する。

## 層数を前提にしている箇所（2026-10-31 対応済み）

| 場所 | 以前の前提 | いまの状態 |
| --- | --- | --- |
| `src/finalAssets.mjs` | `layerCount !== 45` で警告（45固定） | `part add` の `report.json` の `layerCount` を期待値にする。基本PSD（45層）のときは従来どおり45で警告、48層の上着入りPSDでは警告なし |
| `configs/layer-contract.json` | 23ターゲット（See-through の出力名） | `Topwear` と `Neck` の間に `OverShirtSleeveL` / `OverShirtSleeveR` / `OverShirtBody` を追加（任意層）。`test/contract.test.mjs` で層順・任意性・ビルド順・構造QAを確認 |
| `docs/quality-gates.md` / `.ja.md` | 標準層順の表に服の層が無い | 「4b」として上着の3層を追記 |
| `assets/final/manifest.json` | 45層の記録 | `publish-final` を回し直し、**48層**と採用根拠（`part add` の記録・`addedParts`・基本PSDの実行）を記録済み |

## まだできないこと

- **着せ替えUI**（複数衣装を持って切り替える）は未設計です。いまのプレビューは
  PSD を丸ごと1体ぶん表示するだけなので、衣装違いは「別名のPSDを置く」で並べることになります。
- 上着の表示ON/OFF（脱ぐ）を作るなら、リグ側に `ParamOverShirt`（0〜1）を足して
  不透明度を動かすのが最小です（層を消すのではなく透明にする）。
- 上着のしわ・裾の揺れ（物理）は、いまの `hop` の範囲外です。必要なら物理設定の追加作業になります。
