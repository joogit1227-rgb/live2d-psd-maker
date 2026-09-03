# Handoff: 開発引き継ぎ資料

新しい AI セッションがこのファイルだけで現在地を理解できるようにするための引き継ぎ資料。
（最終更新: 2026-09-03）

## このプロジェクトの目的

1枚のアニメキャラクター静止画像から、Live2D Cubism へ読み込める**構造検証済み PSD**をローカルで生成するツール。
See-through によるレイヤー分離 → QA ゲート付き PSD 組み立てを、**完全ローカル**（Colab 不使用）で行う。

## 現在完成している機能

- ローカル See-through 実行（`run JOB --backend local`、RTX 5060 Ti 実機検証済み）
- 4経路の入力ソース: See-through / 既存PSD（`--from-psd`）/ 透過PNGレイヤー群（`--from-layers`）/ 手動差し替え
- Live2D レイヤー契約（既定・`configs/layer-contract.json`）
- 左右分割候補生成（`split-lr --adopt|--reject`、元レイヤー保持）
- ポーズ分割（DWPose + connected-components、`scripts/pose_split.py`）による腕/脚/足の細分化候補生成と PSD 統合
- WebUI でのポーズ分割レビュー（品質状態表示・**ArmL/ArmR/LegL/LegR の「細分化/粗い」切替**・`pose-overrides.json` による永続化）
- WebUI での candidate プレビュー（粗い Arm/脚・UpperArm / Forearm / Hand / Thigh / LowerLeg / Foot のサムネイル・クリック拡大・effective による active 表示）
- WebUI での**関節位置編集と candidate 再生成**（肩/肘/手首/腰/膝/足首をドラッグ or 数値で調整 → `joint-edits.json` 保存 → pose_split 再実行で分割更新）
- **Rig Assistant 連携用の出力仕様**（`docs/rig-assistant-output-spec.md` + `configs/schemas/*.schema.json`。PSD / rig-manifest / pose-landmarks / joint-edits と parent・characterSide・手動修正の読み取り契約を定義）
- 口・閉じ目修復（`repair --expressions` / `--layer-overrides`。mouth.png の空レイヤーも `--expressions` で差し替え可能）
- WebUI レイヤー編集（表示/非表示・順序・単独表示・必須チェック・元画像比較・PSD再生成）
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
- Playwright QA: `npm run qa --workspace @still2rig-psd/webui`（全35チェック合格）

## テスト状況

- `npm test` 40/40 パス（pipeline / contract / pose-contract / pose-joint-edits / output-spec / mouth-repair / local）
- 追加回帰テスト（2026-09-03）:
  - `test/pose-joint-edits.test.mjs` … joint-edits の検証・差分・confidence=1.0 反映（`src/poseJoints.mjs` を共用）
  - `test/output-spec.test.mjs` + `test/schema-validator.mjs` … 3 つの JSON Schema（configs/schemas）適合検証
  - `test/mouth-repair.test.mjs` … `inspect_layers.py --expressions` による mouth.png 差し替え検証
- `self-test` ok（anime* + live* の契約チェック 11 項目）
- `doctor` ok（localSeeThrough リビジョン一致）
- WebUI Playwright QA 全35チェック合格
- desktop-app E2E: `npm run test:e2e` 4 spec 全 pass（smoke / invoke / desktop / gui-gpu-probe・exit 0）

## 重要な設計判断

- デフォルト契約は **Live2D**（`configs/layer-contract.json`）
- ローカルSee-through 環境は `.still2rig-psd/` 配下（Git 管理外）
- 左右分割は確定処理ではなく「分割候補生成」（元レイヤー保持・採用/取消）
- 入力ハッシュ検証・run-manifest ハッシュ検証・PSD ラウンドトリップ検証を実施
- `buildPsd` の `edits.order` は target 名の配列（WebUI の `layers/order` API と同一規約）
- 推論は 1280px で 16GB VRAM 上限近く。必要なら `resolution` を 1024 に下げるか `groupOffload` を有効化

## 現在未実装のもの

- Tauri デスクトップアプリ化（`docs/desktop-app-roadmap.md` の STEP 2-1 以降）
- モデル管理 UI / 初回セットアップ画面
- WebUI の Live2D 対応レンダラ（layer-contract 認識の合成ビュー）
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

- `npm run still2rig-psd -- ...` を使い、マニフェスト由来の工程をスクラッチスクリプトで置き換えない（`AGENTS.md`）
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

### 現状の制約（将来対応）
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
|---|---|---|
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
  - 「不足: Mouth（空レイヤー）」表示 + 警告「口レイヤーが生成されませんでした」「元画像または別画像で口パーツを用意してください」+ repair コマンド案内（`npm run still2rig-psd -- repair JOB --expressions <dir>`）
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

NEXT ACTION: 4 Phase（脚の coarse/subdivided 切替・関節編集/candidate 再生成・Rig Assistant 出力仕様・mouth 空の修復導線）は全て完了。
残タスクは 任意: 口 empty の完全自動化（See-through 品質改善 or 口パーツ自動生成の研究）、Tauri デスクトップアプリ化、
Anime2.5 契約と 2.5D モーションビューは完全削除済み。残タスクは 任意: 口 empty の完全自動化（See-through 品質改善 or 口パーツ自動生成の研究）、Tauri デスクトップアプリ化。新規画像による GPU 回帰テストは当面行わない。
## Anime2.5 契約・2.5D モーションビューの完全削除（2026-09-04）

方針案A（口の画質検査も削除し、Live2D は口 empty 検出のみ維持）で実施。

- **コア**: `configs/layer-map.json` / `loadLayerMap()` / `--contract anime25` /
  `--preview-placeholders` / `requiredForProduction`・`override`・`placeholders` を削除。
  `buildPsd` / `runQa` / `self-test` / WebUI の既定を Live2D に一本化
- **QA**: `expressionRegistration` / `mouthArtworkQuality` / `productionExpressions` を削除し、
  `productionReady = structuralPass`（必須レイヤーの missing / empty 検出を含む）に単純化
- **WebUI**: Anime2.5 モーションビュー（rigger.js / anime25Rig / anime25Renderer /
  psdMotionProfile）と 2.5D モーション UI を削除し、Live2D レイヤー編集 + ポーズ分割
  パネルのビューに再構成。run-qa.mjs を Live2D 検証（一覧/必須/可視性/rebuild/ポーズなし/
  モバイル）に書き換え
- **口修復**: `--expressions` は mouth.png（Live2D Mouth）のみ対象に。口 empty は
  productionReady=false のまま、repair での手動差し替え導線を維持（自動補完しない）
- **テスト**: anime25 依存の口ネガティブ・プレースホルダ・from-psd 往復テストを削除/書き換え
  （from-psd の live2d 往復は PSD レイヤー名→ソース名が復元できないため対象外）。
  `npm test` 40/40 pass、`webui npm run qa` pass、`webui tsc` exit 0
