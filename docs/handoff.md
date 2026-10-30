# Handoff: 開発引き継ぎ資料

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
> 頂点では 70px 浮き、頭頂はフレーム上端から最小 10px。比較GIF・数値は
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
- WebUI の Live2D 対応レンダラ（layer-contract 認識の合成ビュー）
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
   WebUI には**確認用の描画面**を追加済み（`webui/hop.html`、`npm run preview` →
   「動きの確認」）。フレームは毎秒60コマで書き出した70コマを使う
   （`.still2rig-psd/psd2live-portable/render-hop-preview.mjs`）。残っているのは**アプリ側への配線だけ**で、
   モデルを描く画面で毎フレーム `model.y = baseY - hopOffsetDisplayPx(t, { displayHeight })` を適用する。
   ただし Tauri アプリ（`desktop-app/`）にはまだモデルを描く画面自体が無いので、
   配線はその画面の実装後になる（先に WebUI の合成ビューを Live2D モデルへ広げるのが早い）。
   モデル内で完結させたい場合のみ、リグに `ParamBodyMoveY` を足す案Bへ進む。
   `hop` モーション自体は追加済みで、そのまま使える。
7. それ以外の残タスクは 任意: 口 empty の完全自動化、Tauri デスクトップアプリ化、
   Anime2.5 契約の完全削除。
完了判定は `npm test` と `self-test` を通すこと。新規画像による GPU 回帰テストは当面行わない。
