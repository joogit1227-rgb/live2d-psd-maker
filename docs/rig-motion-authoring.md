# 顔・体・腕に動きを入れる手順（PSD2Live 版）

> 2026-10-30 作成。Cubism Editor 向けに書かれた一般的な手順（回転デフォーマ → 角度XYZ →
> 頬・輪郭 → 角度Z → まぶた → 笑顔目 → 口・母音 → 眉 → 体 → 呼吸 → 腕・グルー → 手の差分 →
> 髪・物理）を、**このプロジェクトの実データに当てはめて PSD2Live の操作へ置き換えた**もの。
> 数値の出どころは `.still2rig-psd/psd2live-audits/audit-1793159254340/structure-summary.json`
> （デフォーマ31・パラメータ20・層57）と、45層PSDの画素計測（`.still2rig-psd/_tmp/diag/`）。

## 先に結論

- ガイドの13項目のうち **7項目はもう動いています**（角度XYZ・体の回転・呼吸・髪・目の開閉・
  口の開閉・物理）。`probe-parameter-effect.mjs` で「変化あり」が14パラメータ。
- 残り6項目は性質が2つに分かれます。
  - **素材はあるが配線が無い（4項目）**: 眉、目の笑顔、口の母音、鼻と頬の立体感。
    非表示レイヤーの取り込み＋キーで足せます（目・口で実績のある方法）。
  - **素材から作る必要がある（2項目）**: 腕の関節、手の差分。腕は「今いちばん気になる」
    と言われた箇所で、原因は**腕を動かすパラメータが1つも無いこと**です。
- 今日は PSD2Live の接続トークンが環境に無いため、**実機の書き込みは未実施**。
  この文書は「トークンが入った直後に、上から順に実行できる」状態まで具体化したものです。

## 1. 用語の対応（ガイド → PSD2Live）

| ガイドの操作 | PSD2Live の操作ID | 備考 |
| --- | --- | --- |
| 回転デフォーマの作成 | `canvas_rotation`（キャンバス編集のアルゴリズムで作成） | Warp は `canvas_warp` / `rig_create_warp` |
| グルー | `canvas_glue`、調整は `canvas_glue_edit` | 「対称グループ」は自動生成済み |
| キーの3点追加 / 4隅を自動生成 | `author_axis`（1ヒストリで形をまとめて作る）、個別は `keyform_apply` | 3点＝-1/0/1、4隅＝角度X×角度Y |
| デフォーマを成形する | `rig_deform`（指定キーでメッシュ／ワープ面を編集） | ベジェ分割は `warp_bezier_divisions` |
| パラメータの追加 | `parameter_create` / `parameter_update` / `parameter_delete` | ID・範囲・初期値を明示 |
| 不透明度で差分を切り替える | `keyform_apply`（`channels.opacity`）または `layer_set_variant` | 目・口で実績あり |
| 手の差分パーツを読み込む | `layer_import_images` | 素材が要る |
| 物理演算エディタ | `author_physics` / `physics_put` / `physics_preset_list` / `physics_fit` | `physics3.json` は出力済み |
| プレビューで確認 | `view_render_model` / `view_render_poses`、CLI は `probe-parameter-effect.mjs` | 変化の有無をハッシュで判定 |

## 2. いまのモデルの実測値

- 層 45 → 57（口の輪郭12層と See-through メッシュ3枚を自動追加。元45層は保持）
- デフォーマ 31 / メッシュ 60 / パーツ 7 / パラメータ 20 / 表情 4（smile, sad, angry, surprised）
- 動くパラメータ（14）: `ParamAngleX/Y/Z`、`ParamBodyAngleX/Y/Z`、`ParamBodyLean`、
  `ParamProportion`、`ParamEyeLOpen`、`ParamMouthForm`、`ParamMouthOpenY`、`ParamBreath`、
  `ParamHairFront`、`ParamHairBack`
- 動かないパラメータ（6）: `ParamEyeROpen`、`ParamEyeBallX/Y`、`ParamEyeBallForm`、
  `ParamBrowLY`、`ParamBrowRY`（consumer が空）
- デフォーマ名（そのまま操作対象に指定できる）: 身体 XY／身体の前後傾・頭身／身体 Z／呼吸／
  頭部 Z 回転／頭部コンテナ／顔ワープデフォーマ／顔デフォーマ／両目／右目デフォーマ／
  左目デフォーマ／**鼻梁／鼻先**／口デフォーマ／右瞳の2D保持／右視線／左瞳の2D保持／左視線／
  前髪 頭部追従／前髪 物理演算／後ろ髪 頭部追従／後ろ髪 物理演算／
  （腕）Shoulder・UpperArm・Elbow・Forearm・Hand の各「対称グループ」／Hand_L 垂れ下がり／
  Hand_R 垂れ下がり

## 3. 項目ごとの対応表

| # | ガイドの項目 | いまの状態 | 対象 | 次にやる操作 |
| --- | --- | --- | --- | --- |
| 1 | 顔の回転デフォーマ | 済（頭部 Z 回転・頭部コンテナ・顔ワープ） | 顔一式 | 変更なし |
| 2 | 角度X/Yの3点キー＋4隅 | 済（-45〜45 / -30〜30 で変化） | 顔ワープ | 変更なし |
| 3 | 頬・輪郭の変形 | 動くが**角張りが残る**（`docs/rig-face.md`） | 顔ワープ | `rig_deform` で輪郭ベジェを丸める |
| 4 | 角度Zで傾き | 済 | 頭部 Z 回転 | 変更なし |
| 5 | まぶたの開閉 | 済（2状態・左右同時） | 開き目6枚／閉じ目 | 変更なし（ウインクは不可） |
| 6 | 目の笑顔 | **未**（素材 `Eye_Smile_L/R` は非表示で実在） | Eye_Smile_L/R | 取り込み＋新パラメータの不透明度キー |
| 7 | 口の開閉・母音 | 開閉は済（2状態）。母音は**未** | 口デフォーマ／口5素材 | 51層PSDの `Mouth_A_Half`・`Mouth_I` を取り込み3〜4状態へ |
| 8 | 眉 -1/0/1 | **未**（パラメータだけある） | EyebrowL/R（bbox が左右同一） | 取り込み済みの眉メッシュを上下にキー（左右同時） |
| 9 | 体の回転XY | 済 | 身体 XY ほか | 変更なし |
| 10 | 呼吸 | 済（`ParamBreath`） | 身体 Z／呼吸 | 変更なし |
| 11 | 腕の回転デフォーマ＋グルー | **未**（腕のパラメータが0個） | Shoulder〜Hand の対称グループ | パラメータ追加＋回転デフォーマ＋キー |
| 12 | 手の差分 | **未**（手の素材が1種だけ） | Hand_L/R | 素材の用意が先（今は不可） |
| 13 | 髪揺れ＋物理 | 済（HairFront/Back＋物理デフォーマ） | 前髪・後ろ髪 物理演算 | 必要なら `physics_fit` で振れ幅調整 |

## 4. 詳細手順（上から順に実行する）

実行環境は既存の作法どおりです。トークンは環境変数だけで渡し、ファイルや引数へ残しません。

```powershell
# PSD2Live を起動して対象プロジェクトを開き、アプリがコピーしたトークンを設定する
$env:PSD2LIVE_MCP_TOKEN = '<コピーしたトークン>'
npm run live2d4psd -- rig-status          # connected: true を確認
node .still2rig-psd/psd2live-portable/probe-parameter-effect.mjs   # 変更前の基準を取る
```

各段階のあとは必ず**同じプローブ**を流し、`riggedCount` が増えたことを確認します。
絵の確認は `view_render_poses` と `render-hop-preview.mjs` のフレームで行います。

### 段階1: 眉（いちばん小さく、効果が見える）

- 対象: `EyebrowL` / `EyebrowR`（実測 bbox 581–683 × 102–112、不透明画素0＝半透明のみ）
- **注意**: 左右の bbox が完全に同一で、1枚の絵に両眉が入っています。目と同じく
  **左右別には動かせません**。左右別が要るなら、目の左右分割（`docs/rig-face.md`）と
  同じ工程で眉を2枚に割る作業が先に必要です。
- 手順: `keyform_apply` で眉メッシュに `ParamBrowLY` / `ParamBrowRY` の頂点移動キーを打つ。
  -1 → 下へ 2px、0 → 0、+1 → 上へ 2px（キャンバス画素）。2px は眉の高さ10pxに対して
  自然に見える上限の目安で、描画を見て 1px 単位で詰める。
- 検証: `probe-parameter-effect.mjs` で `ParamBrowLY`/`RY` が `rigged: true` になること、
  -1 と +1 の描画で眉の位置が変わること。

### 段階2: 目の笑顔（素材あり・配線だけ）

- 対象: 非表示レイヤー `Eye_Smile_L`（647–683 × 121–138）と `Eye_Smile_R`（581–618 × 121–139）。
  寝目と同じく、**非表示レイヤーは描画されない**ので表示レイヤーとして取り込みます。
- 手順:
  1. `layer_import_images` で `Eye_Smile_R` / `Eye_Smile_L` を取り込む（親 `両目`、
     基準レイヤー `EyelashR#30`、`at` は取り込み後に実測した画像中心）。
  2. `parameter_create` で笑顔用パラメータを足す（0〜1、既定0）。
     標準IDに合わせるなら `ParamEyeLSmile` / `ParamEyeRSmile`。
  3. `keyform_apply` で開き目6枚と笑顔目2枚の不透明度を 0/1 で入れ替える
     （目・口と同じ2状態方式。中間値を入れると半透明で重なり、にじむ）。
- 検証: 笑顔パラメータ 0 と 1 の描画で目が変わること（`view_render_model` の2枚）。

### 段階3: 口の母音（3〜4状態）

- 対象: 51層PSD（`.still2rig-psd/adopted/parts-v2/character-final-parts.psd`）に
  非表示で入っている `Mouth_A_Half`（小開き）と `Mouth_I`。
- 手順: 段階2と同じく取り込み → `ParamMouthOpenY` に
  `0 / 0.2 / 0.24 / 0.5 / 0.54 / 1` の6キーを打ち、閉じ口→小開き→全開を
  **狭い切り替え幅**で入れ替える（幅を広げると2枚が半透明で重なり、にじむ）。
- 検証: `talk` の口パクを9コマ書き出し、口の線が二重にならないこと。

### 段階4: 腕の関節（「腕がおかしい」の本題）

いまのモデルは **腕を動かすパラメータが1つも無い**ため、腕は体の伸縮に乗るだけで、
肩から先が剛体のまま動きます。ガイドの「肩・肘・手首に回転デフォーマ＋グルー」に相当する
作業が、このモデルで唯一まるごと欠けている部分です。

1. `parameter_create`: `ParamArmLA` / `ParamArmRA`（-30〜30、既定0）。
   標準IDに合わせておくと `motion3.json` からそのまま指定できます。
2. `canvas_rotation` で肩の回転デフォーマを作る。中心は実測値から:
   - 左: Shoulder_L(700–772 × 239–340) と UpperArm_L(707–785 × 289–439) の境目 ≒ (740, 300)
   - 右: Shoulder_R(493–561 × 240–339) と UpperArm_R(483–557 × 288–439) の境目 ≒ (525, 300)
3. 子に UpperArm / Elbow / Forearm / Hand のメッシュを入れ、
   `ParamArmLA/RA` の -30 / 0 / 30 に回転キーを打つ。**角度をどの引数で渡すかは
   `workspace_get_operation('canvas_rotation')` で先に確認する**（スキーマ未確認のため、
   ここは実行時に確定させる）。
4. 肘（Elbow_L 731–802 × 390–492、中心 ≒ (766, 441)）と手首
   （Forearm 末端 ≒ (800, 620)）は、肩で回したときに破綻しないかを見てから足す。
   2関節で足りるなら増やさない。
5. 肩と胴の継ぎ目は既存の「Shoulder 対称グループ」（グルー済み）が受け持つ。
   隙間が出たら `canvas_glue_edit` で溶接を広げる。
6. 検証: `probe-parameter-effect.mjs` で2つが `rigged: true`、±30 の描画で
   肩から先が回り、胴と首が動かないこと。通ったら `src/motionDefinitions.mjs` に
   「バイバイ」を追加 → `motion build` → `motion validate`。

### 段階5: 鼻と頬（立体感）

- 鼻の実測: `Nose` レイヤーは **4×8px・不透明11px**（元絵 630×1513 の時点で 2×4px）。
  「くっきり描く」は原作に無い線を足すことになるため、既定では行いません。
- 代わりに効くのが**動き**です。`鼻梁／鼻先` デフォーマが既にあるので、
  `ParamAngleX` の ±45 に対して鼻を ±1〜2px 横へ、`ParamAngleY` の ±30 に対して
  1px 上下へ動かすと、線を濃くしなくても立体感が出ます（ガイドの「頬や輪郭の変形」と同じ考案）。
- 頬・輪郭の角張り（`docs/rig-face.md` の実機確認で残っている課題）は
  `rig_deform` で顔ワープの外周ベジェを丸める。±45 / ±30 の4枚を書き出して比べる。

### 段階6: 物理の調整（必要な場合だけ）

`physics3.json` は出力済みで、前髪・後ろ髪の物理デフォーマも存在します。
振れ幅が不自然なときだけ `physics_fit` で標準の頭振りに対する応答を測り直し、
`author_physics` で最大出力を調整します（最大出力が100%を超えるとカクつく）。

## 5. 守る制約

- 元45層PSDと `assets/final/` の公開セットは変更しない。作業は PSD2Live のプロジェクト内と
  別名保存で行い、`publish-final` は copy-only のまま。
- **PSD 由来の非表示レイヤーは描画されない。** 追加素材は必ず「表示レイヤー」として
  取り込んでから不透明度で切り替える（目・口で確認済みの落とし穴）。
- 不透明度のクロスフェードで形状変化を代用しない（半透明で重なって灰色に見える）。
- 自動検証の成功は見た目の合格ではない。各段階で描画を1枚以上見る。

## 6. このモデルでは今できないこと

| 項目 | 理由 |
| --- | --- |
| ウインク（片目だけ閉じる） | 開き目の絵が左右どちらにも両目ぶん入っている。左右分割が先 |
| 眉を左右別に動かす | `EyebrowL` / `EyebrowR` の bbox が同一で、1枚に両眉が入っている |
| 手の差分（グー・パー） | 手の素材が1種しかない。See-through で作り直すと推測になるため作らない |
| 眼球の移動・ゼリー | `ParamEyeBallX/Y/Form` の consumer が空。`右視線` / `左視線` デフォーマへのキーで実装できる見込み（未検証） |

## 7. 腕に出ていた「白っぽい四角」について

書き出したフレーム（`.still2rig-psd/motion-preview/hop/t0_000.png`）と45層PSDの合成を
位置合わせして差分を取ると、**差は輪郭の縁だけ**で、腕の内側に矩形は出ません
（10倍に増幅した差分 `.still2rig-psd/_tmp/diag/crops/diff-arms-gain.png` でも同じ）。
**つまり四角は絵の中には存在しません。** PSD2Live が画面へ上乗せして描いているもの
（`Hand_L 垂れ下がり` / `Hand_R 垂れ下がり`、各「対称グループ」の枠・ハンドルが候補）です。
どの表示かは `canvas_visibility` でデフォーマの表示を切り替えて消えるかを見れば切り分けられます
（表示の切り替えは絵に影響しません）。**種類の確定は未実施。**

腕そのものの不自然さ（剛体でまっすぐ）は段階4で解消します。

## 8. 実行に必要なもの

`PSD2LIVE_MCP_TOKEN` だけです（手順は `docs/arm-rig-evaluation.md` と同じ）。
トークンが入った時点で段階1から順に実行し、各段階の後に
`probe-parameter-effect.mjs` の結果をこの文書へ追記します。

## 9. 完了の判定

1. `probe-parameter-effect.mjs` の `unrigged` が `ParamEyeROpen`（左右同時のため）と
   `ParamEyeBallX/Y/Form` だけになる（＝眉・笑顔目・腕が動く側へ移る）。
2. `npm run check` / `preview:build` / `preview:qa:hop` が通る。
3. 段階4のあと `motion validate` が通り、`hop` の書き出しフレームで手が体の動きに
   追従して遅れて動く（現状は体の伸縮に乗るだけ）。

