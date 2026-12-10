# 口パク（口の開閉）はできるか

> 2026-10-30 調査。「アプリで口を動かせるか」と、動かすために何が必要かをまとめます。
> 判断材料は、実際にレイヤーを合成して描いた画像と、PSD の実測値です。

## 結論

**できます。2026-10-30 に実際に配線して、動くことを確認しました。**
PSD2Live 上で目（瞬き）と口（開閉）の不透明度キーを書き、45層モデルの複製
（`.still2rig-psd/projects/face-wired-20261030.psd2live`）として保存しています。
手順と落とし穴は下の「実際に配線した手順」にまとめました。

- 瞬き: `ParamEyeLOpen` で開き目と閉じ目が入れ替わります（`hop` の着地で目が閉じる）。
- 口: `ParamMouthOpenY` が 0.24 を超えると閉じ口と開き口の絵が入れ替わります
  （`hop` の「はっ」、`talk` の口パクがそのまま動きます）。
- 確認: `probe-parameter-effect.mjs` で `ParamEyeLOpen` / `ParamMouthOpenY` が「変化あり」。
  描画は `.still2rig-psd/_tmp/face-checks/states/` の A/B と、
  `.still2rig-psd/motion-preview/hop` のフレーム（`t0_483.png`＝目を閉じた／
  `t0_750.png`＝口を開けた）で目視しました。

### 配線前の状態（記録）

- 閉じ・半開き・開きの3種が `assets/final/mouth/` と
  `assets/final/psd/character-final.psd` に入っています（2026-10-31 以降は上着の3層を足した48層。
  口の5層はそのまま）。
- しかし自動リグでは `ParamMouthOpenY` が**閉じた口1枚のメッシュ**にしか繋がっておらず、
  値を動かしても閉じた口の線が上下に伸びるだけでした（`docs/motion3.md` の実機確認表）。
- 目も同様で、`ParamEyeLOpen` / `ROpen` を 0 にしても目は開いたままでした
  （閉じ目レイヤーは PSD 由来の非表示レイヤーで、PSD2Live の描画に出てこないため）。
- モーション側はすでに用意済みで、リグを直せばそのまま効く状態でした
  （`talk`（3.2秒）は `motion build` / `motion validate` 済み）。

## 実際に配線した手順（2026-10-30）

PSD2Live 3.6.7（ポータブル版）の MCP 操作で、開いているプロジェクトを直接直しました。
書き込みに使ったのは `history_checkpoint`（保険）・`layer_import_images`（部品の取り込み）・
`keyform_apply`（不透明度キー）の3つだけです。読み取りは `workspace_inspect` と
`probe-parameter-effect.mjs` / `view_render_model` で行いました。
同じ処理は `.still2rig-psd/psd2live-portable/wire-face.mjs` に入れてあり、何度実行しても
同じ結果になります（取り込み済みなら飛ばし、キーは上書き）。

### 1. 部品を「見えるレイヤー」として足す

PSD から読み込んだ非表示レイヤー（`Mouth_Open#38`、`Eye_Sleep_L/R#31-32`、`Eye_Smile_*`）は、
**PSD2Live の描画では出てきません**。`view_render_model` に全レイヤーを渡しても出ず、
`layer_set_variant`（switch/toggle/none）・`layer_classify`・`rig_generate` でも表示には変わりません。
そこで、同じ絵を `layer_import_images` で「表示されたレイヤー」として足しました（元の非表示レイヤーは残す）。

```text
層: .still2rig-psd/psd2live-portable/rig-parts/Mouth_OpenLive.png
    （= assets/final/mouth/Mouth_Open.png。レイヤー名を分けるため名前を変えてある）
    親: warp:DeformMouthShapeBoth / 位置: Mouth_Normal#41 の直前 / 中心: (633.5, 179)

層: .still2rig-psd/psd2live-portable/rig-parts/Eye_ClosedLive.png
    （= .still2rig-psd/adopted/parts-v2/Eye_Closed.png。両目の閉じ絵）
    親: warp:DeformHeadContainer / 位置: EyelashR#30 の直前 / 中心: (632, 127)
```

- 取り込み時に「透明部分を切り詰めてから中心を `at` に合わせる」ため、`at` は
  **絵の不透明部分の中心**を指定します（`Eye_Closed.png` の実測 bbox は 576,109〜688,145）。
- 親デフォーマを口・目まわりのワープにすると、頭を動かしても口元・目元からずれません。

### 2. 不透明度キーで入れ替える（`keyform_apply`）

| 対象 | パラメータ | キー |
| --- | --- | --- |
| 開き目 6枚（`EyeWhiteL/R`・`EyeL/R`・`EyelashL/R`） | `ParamEyeLOpen` | 1 → 1、0 → 0 |
| 閉じ目（取り込んだ層） | `ParamEyeLOpen` | 0 → 1、1 → 0 |
| 閉じ口（`Mouth_Normal` と唇の輪郭2枚） | `ParamMouthOpenY` | 0 / 0.24 → 1、0.28 / 1 → 0 |
| 開き口（取り込んだ層） | `ParamMouthOpenY` | 0 / 0.24 → 0、0.28 / 1 → 1 |

- 入れ替えは**狭い範囲**で行います。0.15〜0.35 のように広く取ると、閉じ口と開き口が
  半透明で重なって「にじんだ口」に見えました（`.still2rig-psd/_tmp/face-checks/states/e-mouth-02.png`）。
- 瞬きも同じ理由で、半端な値（0.35 など）だと開き目と閉じ目が二重写しになります。
  モーション側は 0 まで落として短く閉じます。
- `ArtMeshIridesL_SeeThrough`（前髪の影用の双子メッシュ）は直接キーできません
  （サーバーが `invalid result` を返します）。本体をキーすると自動で追従します。
- `ParamEyeROpen` に付いていたキーは削除しました（下の限界を参照）。

### 3. 確かめ方

```powershell
# 配線そのもの（何度実行しても同じ結果。取り込み済みなら飛ばす）
node .still2rig-psd/psd2live-portable/wire-face.mjs
# どのパラメータが絵を変えるか（読み取り専用）
node .still2rig-psd/psd2live-portable/probe-parameter-effect.mjs
# 顔の拡大で A/B（既定・目を閉じる・口 0〜1）を書き出す
node .still2rig-psd/psd2live-portable/render-face-states.mjs
```

補助: `summary.mjs <mesh名>` で1つのメッシュの表示・軸・不透明度キーを1行で確認、
`inspect-rig.mjs` で全メッシュの一覧、`apply.mjs <operation> '<json>'` で state を補って
任意の操作を1回だけ実行できます（すべて `.still2rig-psd/psd2live-portable/`）。

配線後は「変化あり」が 14 個（配線前は 12 個）。未配線は `ParamEyeROpen`・
`ParamEyeBallX/Y`・`ParamEyeBallForm`・`ParamBrowLY/RY` の 6 個です。

### 限界（このリグで出来ないこと）

- **ウインクはできません。** 開き目のレイヤーは左右どちらにも両目ぶんの絵が入っているため、
  片目だけを消すと両目が消えます。瞬きは `ParamEyeLOpen` で両目同時に動かします
  （`ParamEyeROpen` は値を入れても見た目が変わりません）。
- 左右別の瞬き・表情（`Eye_Smile_*`）・視線（`ParamEyeBallX/Y`）・眉は未配線です。
- 口は2状態（閉じ／開き）の入れ替えです。半開き（`Mouth_A_Half`）を使った3段階は
  まだ入れていません。
- 片目ずつのリグが必要なら、46層の作業PSD（左右に分けた目）を作る
  `docs/rig-face.md` の手順で、PSD から作り直す必要があります。

## 動くプレビュー

`.still2rig-psd/adopted/model-compare/talk-mouth-preview.gif`

`talk` モーションの値をそのまま使い、口の値に応じて閉じ / 半開き / 開きの3枚を
入れ替えて作った想定図です（実際の Cubism 描画ではありません。配線したあとの見え方の目安）。

| 口の値 | 使う絵 | 見え方 |
| --- | --- | --- |
| 0 〜 0.24 | `Mouth_Normal` | 閉じた微笑み |
| 0.24 〜 1 | `Mouth_Open` | 開いた口 |

> 2026-10-30 追記: 実際に配線したのは **2状態**（`Mouth_Normal` ↔ `Mouth_Open`）です。
> 上の3段階の表は配線前の想定で、半開き（`Mouth_A_Half`）はまだ使っていません。

3.2秒のあいだに、開閉が7回あります（大小混ざる）。開きっぱなしにはならないので、
「しゃべっている」ように見えます。

## 実際の見え方（600px = アプリの表示サイズで確認）

`.still2rig-psd/adopted/model-compare/mouth-closed-vs-open.png`

| 状態 | 見え方 |
| --- | --- |
| 閉じ（`Mouth_Normal`） | 微笑みの線。口と分かる |
| 開き（`Mouth_Open`） | 楕円に開いた口。口内の色と歯の線が入る。600px でも自然 |
| 34層モデル（`character-fullbody-v1`） | 口がにじんだ薄い汚れにしか見えない（比べると差がはっきり出る） |

開き口を合成した画像は、頭全体で見ても不自然な「貼り付けた感」は出ていません。

## 使う素材（実寸は1280キャンバス上の画素数）

| パーツ | ファイル | 内容の大きさ | 口内の暗い画素 | 用途 |
| --- | --- | --- | --- | --- |
| `Mouth_Normal` | `assets/final/mouth/Mouth_Normal.png` | 31x7 | 8 | 閉じ |
| `Mouth_HalfOpen` | `assets/final/mouth/Mouth_HalfOpen.png` | 31x7 | 33 | 中間（小開き） |
| `Mouth_Open` | `assets/final/mouth/Mouth_Open.png` | 29x18 | 20 | 開き |
| `Mouth_Smile` | `assets/final/mouth/Mouth_Smile.png` | 29x6 | - | 表情用 |
| `Mouth_Punsuka` | `assets/final/mouth/Mouth_Punsuka.png` | 12x10 | - | 表情用 |

3枚の口は45層PSDの同じ場所（中心 およそ (633, 176)）に置かれているため、
入れ替えても位置がずれません。`Mouth_HalfOpen` は高さが閉じと同じですが、
中に口内の色が33画素入っているので「少し開いた」状態として使えます。

## 必要な作業（Cubism）— 2026-10-30 に PSD2Live で実施済み

1. `Mouth_Normal` / `Mouth_HalfOpen` / `Mouth_Open` を `ParamMouthOpenY` の
   0 / 0.5 / 1 に割り当て、**不透明度で入れ替える**（2枚が同時に見えないように）。
   → 実際は2状態（`Mouth_Normal` ↔ `Mouth_Open`）で配線し、0.24 で切り替わるようにしました。
   半開きは未使用です（上の「実際に配線した手順」）。
2. 3枚のメッシュは同じ位置・同じ分割で作る（開閉で口の中心が動かないように）。
   → 開き口は取り込んだレイヤー（`layer_import_images`）なので、**同じ位置**に置いてあります。
3. `breath`（呼吸ループ）が `ParamMouthOpenY` を 0 → 0.5 → 0 で動かしています。
   口パクと重なるので、待機中は小さく・しゃべるときは大きく、と使い分けます。
4. 確認は `motion build` → `motion validate` → GIF（`.still2rig-psd/motions/verify/preview/`）。
   2026-10-30 の生成物は `.still2rig-psd/motions/20261030-150200z/`（`talk.motion3.json` を含む9本、
   すべて `ok: true`）で見られます。
5. `probe-parameter-effect.mjs`（`docs/motion3.md`）で `ParamMouthOpenY` が
   「変化あり」になったことを確かめます。**配線後は「変化あり」**（`ParamEyeLOpen` も）。

## 口のバリエーション画像（別リポジトリのレンダー）を使う場合

> 2026-10-30 追記。`mesh-avatar-studio` 側に、**同じキャラクターを同じカメラで描いた
> バスト全体のレンダー**が口違い・目違いで揃っていた（`mouth_a` / `mouth_a_half` /
> `mouth_i` / `mouth_o` / `eyes_closed` / `eyes_half` / `eyes_smile`）。
> そのままでは「バスト全体の絵」なのでレイヤーには使えないが、**口と目の部分だけは
> そのまま切り出してパーツにできる**。実測と確認画像つきで以下に残す。

### 分かったこと（実測）

| 項目 | 結果 |
| --- | --- |
| 画像サイズ | 580x620（バスト全体・背景透明） |
| バリエーション間の差分 | 口は **29x18 の範囲だけ**（`mouth_a` と `mouth_i` の差は 401 画素） |
| `mouth_o` | `mouth_a` と **SHA-256 が完全一致**（中身は同じ絵。実質 3 種類） |
| 45層PSDとの位置関係 | **1:1（拡大縮小なし）**。瞳の緑画素の位置が左右とも `dx=350, dy=0` で完全一致 |
| 肌の色 | 口・目のまわりの肌は45層PSDと**差分 0**（同じ元画像から作られている） |
| `mouth_a` と既存 `Mouth_Open` | 同じ絵（最良一致で平均差 9.9、ずれ 1px）。**既存の開き口はこのレンダー由来** |
| 新しく増える口 | `Mouth_A_Half`（丸い小開き）と `Mouth_I`（細い小開き）の2種類 |

`eyes_closed` / `eyes_half` / `eyes_smile` も同じ扱いができ、差分は
**93x12 の目領域だけ**（`eyes_half` と `eyes_closed` の差は 60 画素）。
ここで作った閉じ目・笑い目は、**いま壊れている瞬き・ウインクのリグ修正にそのまま使える**
（`docs/motion3.md` の実機確認表で `ParamEyeLOpen` / `ROpen` が効いていない問題）。

### 作ったパーツ（Git 対象外の作業用）

`.still2rig-psd/adopted/parts-v2/`

| ファイル | 由来 | キャンバス上の位置 |
| --- | --- | --- |
| `Mouth_A.png` | `mouth_a` | (616,169) 33x22（既存 `Mouth_Open` と同じ絵） |
| `Mouth_A_Half.png` | `mouth_a_half` | 同上 |
| `Mouth_I.png` | `mouth_i` | 同上 |
| `Eye_Closed.png` | `eyes_closed` | (577,110) 110x34 |
| `Eye_Half.png` | `eyes_half` | 同上 |
| `Eye_Smile.png` | `eyes_smile` | 同上 |

- どれも `assets/final/mouth/*.png` と同じ **1280x1280 キャンバス**の PNG なので、
  PSD にそのまま隠しレイヤーとして足せる。
- 作った手順は `extract_parts.py`（`--source` にバリアント画像のフォルダを渡して再実行できる）
  と `preview_states.py`（合成確認画像の作り直し）。由来とハッシュは同じフォルダの
  `manifest.json` に記録している。**元画像のフォルダのパスは Git 追跡ファイルには書かない**。
- 口のパーツは、マスクの外側が元画像と同じ肌色なので、貼っても**継ぎ目が出ない**
  （1280キャンバスで差分 0 を確認）。目は「モデル自身の目のレイヤーの範囲」にだけ貼って
  いるので、外側の髪の輪郭を巻き込まない。

### 見え方の確認画像

- `.still2rig-psd/adopted/model-compare/mouth-4states-render.png`
  （閉じ / あ / 半開き / い を頭の大きさで並べたもの）
- `.still2rig-psd/adopted/model-compare/mouth-4states-render-zoom.png`（口だけ拡大）
- `.still2rig-psd/adopted/model-compare/eyes-4states-render.png`
  （開き / 閉じ / 半開き / 笑い目）
- `.still2rig-psd/adopted/model-compare/mouth-existing-vs-new.png`
  （既存3種と新規3種の絵柄くらべ。`あ` は既存の開き口と同じ絵）

### 口パクに使うなら

1. `ParamMouthOpenY` を **4枚**（`Mouth_Normal` → `Mouth_A_Half` → `Mouth_A`）に繋ぎ、
   必要なら `ParamMouthForm` で `Mouth_I`（い）を混ぜる。段階が増えると開閉が滑らかになる。
2. 既存の `Mouth_HalfOpen`（下向きのくさび形）より `Mouth_A_Half`（丸い形）のほうが
   自然な「小開き」に見える。差し替える価値あり。
3. 目は `ParamEyeLOpen` / `ROpen` を `Eye_Closed` の不透明度へ繋ぐと瞬きが成立する。
   笑い目は `ParamEyeSmile` 相当の表情として使える。

### パーツを入れた作業用PSD（すぐ開ける形）

`.still2rig-psd/adopted/parts-v2/character-final-parts.psd`（51層・19.4MB）

- 45層の完成PSDに、上の6枚を**非表示レイヤー**として足しただけのものです
  （口3枚は `Smile_Jaw` の直後、目3枚は `EyelashR` の直後）。
- 元の45層は1バイトも変えていません。読み戻して確認済み
  （`originalLayersExact` / `additionsExact` / `iccExact` すべて true、`add-parts-report.json`）。
- 作り直しは `node .still2rig-psd/adopted/parts-v2/add_parts_psd.mjs`。
- この PSD を Cubism / PSD2Live で開き、`Mouth_Normal` と `Mouth_A` などを
  不透明度で入れ替えるよう配線すれば、口パクと瞬きが動きます。
  実際にレイヤーの表示を切り替えて合成した確認画像:
  `.still2rig-psd/adopted/model-compare/psd-with-parts-4up.png`
  （閉じ / あ / 半開き / 閉じ目。差は口と目の範囲だけに収まっていることも数値で確認済み）

## 注意点

- 口の幅は 31px（1280キャンバス）。600px 表示では約15px、開いたときの高さは約8px です。
  「あ」の形が分かる程度で、唇の輪郭までは描かれません。
- `Mouth_Open` は大きく開けた形なので、開きっぱなしにすると表情が固定されて見えます。
  通常は 0.6 程度までで使うのが自然です。
- 34層モデル（`character-fullbody-v1`）は口が1枚（18x8）しかないため、
  このモデルでは口パクできません。素材を足すか、45層モデルを使ってください。
- 音声に合わせる（リップシンク）には、音量から `ParamMouthOpenY` を作る処理が別途必要です。
  現状はモーションに手で値を書いているだけで、音声入力は未実装です。
- ウインクも同種の作業が必要です。45層モデルには `Eye_Sleep_L/R`（左右別）がありますが、
  開き目が不透明のままで、閉じ目を表示する配線になっていません（`docs/motion3.md`）。
