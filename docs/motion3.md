# モーション（.motion3.json）の生成と検証

> 2026-10-30 追加。PSD2Live を起動していなくても動く、モデル非依存の工程です。

## これは何か

Live2D のモーションは `.motion3.json` という小さな JSON ファイルです。
中身は「パラメータごとに、いつ・どの値へ動かすか」を並べた曲線だけで、
メッシュ・デフォーマ・画像には触れません。

そのため、**モデルがすでに持っているパラメータの範囲内**であれば、
PSD2Live や Cubism Editor を開かなくても動きを追加できます。

このリポジトリでは、次の2つを実装しています。

| 機能 | 内容 |
| --- | --- |
| 生成 | 定義（`src/motionDefinitions.mjs`）から `.motion3.json` を書き出す |
| 検証 | 書き出した JSON を、生成側とは別の経路で読み直して検査する |

生成と検証を分けているのは、件数の数え間違い・範囲外の値・ループの継ぎ目など、
生成側の思い込みを検証側で検出できるようにするためです。

## 使い方

```sh
# 1. 同梱の7モーションを書き出す（既定の出力先は .still2rig-psd/motions/<日時>/）
npm run live2d4psd -- motion build

# 2. 出力先を指定する
npm run live2d4psd -- motion build --out .still2rig-psd/motions/my-set

# 3. 書き出したファイルを検証する（ディレクトリを渡すと中の .motion3.json を全部見ます）
npm run live2d4psd -- motion validate .still2rig-psd/motions/my-set

# 3b. 数値の確認（開始値・終了値・実際に通る値域を表で出す）
npm run live2d4psd -- motion summary .still2rig-psd/motions/my-set

# 4. モデルのパラメータ範囲を、PSD2Live の構造調査から作り直す
npm run live2d4psd -- motion catalog <structure-summary.json> --out configs/live2d-parameters.json

# 5. model3.json へ登録する（--model3 を明示したときだけ書き換えます）
npm run live2d4psd -- motion build --model3 path/to/model3.json
```

出力先には `manifest.json` も書き出します。モーション名・長さ・フェード時間・
検証結果・登録用の一覧が入っているので、後から何を作ったか追えます。

## 確認のしかた（3段階）

1. **機械検証** — `motion validate`。件数・範囲・継ぎ目・既定値への復帰を検査し、
   1件でも駄目なら終了コード 1 を返します。
2. **数値の目視** — `motion summary`。曲線ごとに `keys`（キー数）、`start` / `end`
   （再生前後の値）、`sampled`（400点で実際に通る最小〜最大）、`range`（モデルの
   許容範囲）を表で出します。`start` / `end` が既定値で、`sampled` が `range` の
   内側なら破綻していません。`--json` を付けると機械可読な JSON になります。
3. **見た目の確認** — Cubism Editor でモデルを開き、`.motion3.json` をタイムラインへ
   ドロップ（または `--model3` で登録して再読込）して再生します。
   動きの大きさ・速さ・終了後の姿勢は、ここでしか判断できません。

`motion validate` と `motion summary` は、ファイルの代わりにディレクトリを渡せます
（直下の `.motion3.json` を全部対象にします）。

## パラメータ範囲（カタログ）

`configs/live2d-parameters.json` は、いま作業しているモデルのパラメータ20個と
`min` / `max` / `default` を持っています。

**別のモデルで使うときは、必ず作り直してください。**
`motion catalog` に PSD2Live の構造調査（`structure-summary.json`）を渡すと、
そのモデルのパラメータだけを抜き出したカタログを作れます。

```sh
npm run live2d4psd -- motion catalog <structure-summary.json> --out my-model-parameters.json
npm run live2d4psd -- motion build --parameters my-model-parameters.json
```

カタログが無い（そのモデルに存在しない）パラメータを含むモーションは、
検証でエラーになります。別モデルへ流用したときの取り違えを防ぐためです。

## 検証している内容

`motion validate` と `motion build` の両方が、次を検査します。

- `Version` が 3、`Meta` の `CurveCount` / `TotalSegmentCount` / `TotalPointCount` が
  実際の曲線と一致する
- 各曲線の最初のキーが `t=0`、最後のキーが `Duration` と一致する
- キー時刻が昇順で、Bezier の制御点が区間内にある
- **1回きりのモーション**は、最初と最後の値がパラメータの既定値に戻っている
  （再生後に元の姿勢へ戻る）
- **ループ**は、最初と最後の値が一致している（継ぎ目で跳ねない）
- キーの値だけでなく、キー間の曲線をサンプリングしても
  パラメータ範囲を外れない

1件でも問題があれば `ok: false` とし、理由をすべて返します。
CLI はその場合に終了コード 1 を返すので、CI でも使えます。

## 現行モデルで作れる動き・作れない動き

現行モデル（20パラメータ）で定義済みなのは次の9つです。

| name | 表示名 | 長さ | ループ |
| --- | --- | --- | --- |
| `nod` | うなずき | 2.2秒 | なし |
| `headshake` | 首ふり | 2.4秒 | なし |
| `wink` | ウィンク | 2.0秒 | なし |
| `thinking` | 考え中 | 4.0秒 | なし |
| `surprised` | びっくり | 1.6秒 | なし |
| `shy` | 照れる | 3.0秒 | なし |
| `breath_loop` | 呼吸（くり返し） | 4.0秒 | あり |
| `talk` | はなす（口パク） | 3.2秒 | なし |
| `hop` | その場で弾む | 1.15秒 | なし |

`hop` は「沈む→伸び上がる」の伸縮で弾みを出しており、足は床から離れません。
足が浮くジャンプは、`hop` の経過秒に合わせて表示位置を上下へずらす
`src/hopLift.mjs`（`hopOffsetPx(t)`）で作ります。実測値と考え方は
`docs/hop-motion.md` にまとめています。

**「バイバイ」（手を振る）はまだ作れません。**
現行モデルには腕のパラメータ（`ParamArm*` など）が無いためです。
腕を動かすには、先に腕のリグ（PSD の腕分割と PSD2Live でのパラメータ作成）が必要です。
腕パラメータができたら、`src/motionDefinitions.mjs` に定義を1つ足すだけで追加できます。

## PSD2Live での実機確認（2026-10-30）

`.motion3.json` を書き出しただけでは、モデルのリグがそのパラメータを実際に動かすかは
分かりません。PSD2Live（ポータブル版 v3.6.7）へ MCP で接続し、取り込み → モーション登録 →
描画まで通しました。

### 手順

1. `PSD2Live.exe` を起動する（`.still2rig-psd/psd2live-portable/`）。
2. 設定 → MCP のアクセストークンを取得し、環境変数 `PSD2LIVE_MCP_TOKEN` に入れる。
   画面からコピーできない場合は、アプリが保存している値
   （`HKCU\Software\JavaSoft\Prefs\io\github\psd2live\agent` の `agent_mcp_bearer_token`）を
   読めます。値は表示・保存せず、環境変数へ直接渡します。
   - 保存されている値が壊れている（`/` を含む等）と、アプリは起動のたびに新しいトークンを
     作って保存しません。その場合は、検証を通る値（32〜256文字、英数字と `-` `_`）を
     同じ場所へ書き、アプリを再起動すると、その値で接続できます。
3. 45層PSDを取り込み、モーションを登録し、数値と絵を確認します。

作業用スクリプトは `.still2rig-psd/psd2live-portable/`（Git 管理外）にあります。

| スクリプト | 役割 |
| --- | --- |
| `mcp-run.mjs` | 接続確認、操作一覧、スキーマ取得、`workspace_call` の実行 |
| `import-45-copy.mjs` | 45層PSDの取り込み（ハッシュ一致を確認してから） |
| `import-motions.mjs` | `.motion3.json` をモーションクリップとして登録 |
| `verify-motions.mjs` | クリップの補間値と元ファイルの数値を比較 |
| `export-model-and-previews.mjs` | moc3 / model3.json 一式と、各モーションの GIF |
| `render-review.mjs` | パラメータ比較シートと、Cubism ランタイムでのモーション描画 |
| `probe-parameter-effect.mjs` | パラメータごとに絵が変わるかをハッシュで判定 |
| `probe-motion-handles.mjs` | Bezier ハンドルの解釈を確かめる使い捨てプローブ |

### クリップの Bezier ハンドル

`motion_put` のキーは `out` / `in` にハンドルを持ちます。`.motion3.json` の制御点
（絶対時刻・絶対値）からの変換は次のとおりです（`probe-motion-handles.mjs` で確定）。

- 区間 `[t0, v0] → [t1, v1]`、制御点 `c1 = (c1t, c1v)`、`c2 = (c2t, c2v)`
- `out = [(c1t - t0) / (t1 - t0), c1v - v0]`
- `in = [(t1 - c2t) / (t1 - t0), c2v - v1]`

横は区間の長さで割った距離、縦はキーの値との差です。`in` の横は終了キーから
さかのぼる距離（正の値）で入れます。

### 確認結果

- 登録した7クリップは、元の `.motion3.json` と**最大差 3e-5** で一致（`verify-motions.mjs`）。
- 出力一式: `.still2rig-psd/cubism/<日時>/`（`moc3` / `model3.json` / テクスチャ /
  `physics3.json` / `cdi3.json` / `cmo3` / `can3` / モーション7本）
- モーションGIF: `.still2rig-psd/motions/verify/preview/<日時>/<モーション名>/original.gif`
- 見た目の確認画像: `.still2rig-psd/psd2live-audits/review-<日時>/`

### 見た目で分かった制約

| パラメータ | 実機での挙動 | 理由 |
| --- | --- | --- |
| `ParamAngleX/Y/Z` | 動く | warp に接続済み |
| `ParamBodyAngle*` / `ParamBodyLean` / `ParamProportion` | 動く | warp に接続済み |
| `ParamMouthForm` / `ParamMouthOpenY` | 動く | 表示中の `Mouth_Normal` のメッシュに接続 |
| `ParamBreath` / `ParamHairFront` / `ParamHairBack` | 動く | warp に接続済み |
| `ParamEyeLOpen` / `ParamEyeROpen` | **見た目が変わらない** | 閉じ目メッシュ `ArtMeshEyeClose*` にキーはあるが、`Eye_Sleep_L/R` が非表示で、開き目も不透明のまま |
| `ParamEyeBallX` / `ParamEyeBallY` / `ParamEyeBallForm` | **見た目が変わらない** | warp / メッシュのキーが実質的に動いていない |
| `ParamBrowLY` / `ParamBrowRY` | **見た目が変わらない** | consumer が空（眉のメッシュが未接続） |

このため、`nod` の目を細める部分、`wink` の片目つぶり、`surprised` の眉上げは
現状のリグでは見えません。首・体・口の動きは意図どおり出ます。

## 既知の制約

- 目・眉・視線は、現行のリグでは実機で動きません（上の表）。モーション側の値は正しく、
  リグの修正（`Eye_Sleep_L/R` の表示、開き目の不透明度、眉メッシュの接続）で解決します。
- ループの継ぎ目は、値だけでなく速度も一致するように周期接線を計算していません。
  継ぎ目で一瞬だけ止まって見えることがあります。気になる場合は `loop` を使わず、
  長めの1回きりモーションにしてください。
- `Meta.TotalUserDataSize` は常に 0 です（UserData を使っていないため）。
- `.motion3.json` の登録は `model3.json` の `FileReferences.Motions.Action` を
  差し替えるだけです。Cubism Editor 側の再読み込みは別途必要です。
- 生成物は `.still2rig-psd/`（Git 管理外）へ置きます。リポジトリへは入れません。
