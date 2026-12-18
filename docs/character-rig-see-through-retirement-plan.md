# See-through廃止に向けた依存・容量調査と復元計画

2026年12月18日。画像生成・パーツ分け・描き足し・追加分割・再生成はGemini APIの **Nano Banana 3 (`gemini-nano-banana-3`)** に統一する。この文書はソース・環境・配布設定・バックアップを読み取った時点の調査記録。最新のR1方針で廃止判断を保留し、既存のCLI、本体、モデル、Python環境を維持する。以下の手順は廃止が別途承認された場合に参照する。 [Phase R1の統合計画](character-rig-phase-r1-plan.md)・[Googleのモデル仕様](https://aistudio.google.com/docs/models/gemini-nano-banana-3)・[画像生成・分離・編集の公式ガイド](https://aistudio.google.com/docs/image-generation#gemini-3-capabilities)

## 1. 固有の処理と共用部分

| 対象 | 現在の役割 | 廃止時の扱い |
| --- | --- | --- |
| 本体・起動 | `.still2rig-psd/see-through/` の固定チェックアウトと `inference/scripts/inference_psd.py`。`src/local.mjs` が引数、入力照合、起動、成果物ハッシュ、実行記録を管理 | 先に推論専用の呼び出しを切り分ける。共用のPython解決と既存データの読込を残し、新規推論入口を後日廃止する |
| CLI・設定 | `src/cli.mjs` の `run`、`doctor`、`models status/download`、`configs/default.json` のSee-through設定、`configs/models.json`、`scripts/model_status.py`。`src/inference.mjs` とジョブに既定バックエンドを保持 | 新規ローカル生成とモデル管理を廃止候補にする。旧ジョブの設定が存在しても既存PSD・PNGから処理できるようにし、既定バックエンド、起動診断、JSONLの契約を個別に更新する |
| 過去の成果物・QA | `job.json`、`raw/imported/run-manifest.json`、出力PSD、透過PNG、ログ、修復・派生素材。`finalize`／`repair` は既存結果や `--from-psd`／`--from-layers` を扱う。PSDプレビューは成果物の表示・編集に使用 | 読み込み、既存ハッシュ照合、再組み立て・検査を残す。過去の分離結果・ログ・採用済み素材は保存対象とし、実行コードと一緒に整理しない。旧プロジェクトの由来情報も保持する |
| 骨格自動配置・ポーズ分割 | `character-rig/phase4/poseEndpoint.mjs` は `src/local.mjs` の `localEnvironment().python` を使用。`scripts/rig_pose_landmarks.py` と `pose_split.py` は DWPose ONNX、ONNX Runtime、OpenCV、NumPy、Pillowを使う。WebUIの再分割とCLIの最終化・修復にも同じPython解決先がある | 先に共用Python解決を推論から分離する。DWPose、`.still2rig-psd/models/dw-ll_ucoco_384.onnx`、必要なパッケージと画像・関節パスを維持する |
| 画像編集・PSD処理 | 口・鼻・表情・腕・PSD往復の処理にも `.still2rig-psd/see-venv` が既定のものがある。一般PSD／PNGは `ag-psd`、画像検証・変換、用途に応じてPillowやpsd-toolsを使う | `LIVE2D4PSD_ALIGNMENT_PYTHON` を含む既存設定を確認し、PSD・PNG／WebP取り込み、α、マスク、レイヤー順、修復を保護する。汎用PNG・PSDコードをSee-through固有として扱わない |
| 生成専用ライブラリ | 仮想環境に Diffusers、Transformers、Accelerate、Hugging Face Hub、Safetensors、上流の editable 構成等。CUDA版 `torch`、`torchvision`、`torchaudio` は仮想環境外から参照 | このプロジェクトの推論経路でだけ必要なものを候補とする。仮想環境外のパッケージは他の用途からも使えるため、容量削減に算入せず維持する。任意のSAM2・Detectron2等は分離機能の利用有無を調べて個別判断する |
| Tauri配布・起動 | `desktop-app/src/main.js` は画像選択から `prepare` → `run` → `finalize` を実行。Rustの `setup_status` は `doctor` と `models status` を呼び、モデル取得・キャンセル操作を提供する | 新規変換の停止と同時にボタン・起動診断・JSONLの受け側を更新する。Node sidecar、一般PSD生成、サンプル、必要なPython環境の診断と起動は維持する |

仮想環境の実測では NumPy・OpenCV・psd-tools は仮想環境内、Pillow・ONNX Runtime は環境外から参照していた。Gemini確認版と別の試験ツリーのPythonジャンクションは同じ `see-venv` を指し、確認版の `models` も通常版のモデルフォルダを指す。仮想環境やリンク先を動かす前に、この3つの参照と実行元を扱う必要がある。 [DWPoseの入口](../character-rig/phase4/poseEndpoint.mjs)・[DWPose処理](../scripts/rig_pose_landmarks.py)・[CLI](../src/cli.mjs)

## 2. 容量の実測と削減見込み

MB／GBは10進表記。以下はファイルサイズで、ディスクの割当単位や失敗したダウンロードの一時ファイルによる増減は含まない。同じ重みを指すキャッシュのリンクは二重計上していない。

| 場所 | 実測 | 削減に数えられる条件 |
| --- | ---: | --- |
| 作業フォルダのSee-throughチェックアウト | 39.87 MB | うち `workspace/` に過去出力が21.98 MB。作業成果を同じディスクに残す場合、コード等の削減候補は **約17.89 MB**。成果物を検証済みの別保全先へ移した場合のみチェックアウト全体を候補にできる |
| 共用 `see-venv` | 1.013 GB | 軽量な共用環境への切り替え後に、旧環境と新環境の差分だけが削減見込み。現時点では削減確定量に算入しない。仮想環境外のPyTorch等は含まない |
| DWPoseモデル | 134.40 MB | 維持。削減対象外 |
| `see-through-runs/` の過去試行 | 116.77 MB | 成果物・ログとして維持。必要に応じた別保全は実行環境の廃止とは個別に扱う |
| Hugging FaceのLayerDiff 3D・Marigold | 10.158 GB＋3.276 GBで **13.434 GB** | 2リポジトリの物理ファイルの規模。両版のsnapshot間で重みを共有しているため、古いsnapshotだけの除去では同額を回収できない。他プロジェクトの参照、別保全、個別承認が揃う場合だけ削減候補 |
| Hugging Faceの任意のSee-through派生SAM | 1.295 GB | 通常のPSD推論の必須2モデルとは別。利用元未確定のため削減見込みに加えない。DWPoseとは別のモデル |
| ローカルのTauriリリース成果物 | NSIS **26.73 MB**、MSI **40.84 MB** | 同梱設定はNode、CLIソース、設定、スクリプト、PSD関連のNode依存。See-through本体・重み・Python環境は同梱対象にない。モデル削除によるインストーラーの削減は **0 MB**。ソースや画面の削減量は承認後に同条件で再ビルドして測る |

確実に手を付けられる容量の候補は、依存切り分けと成果物保全後のチェックアウトのコード等約17.89 MB。共有キャッシュの **13.434 GB** と共用venvとの差分は条件付き。現時点で共有キャッシュの削減確定量は **0 GB**。 [Tauri同梱設定](../desktop-app/src-tauri/tauri.conf.json)・[現行の配布計画](desktop-app-roadmap.md)

## 3. バックアップと復元可能性

Fドライブの `Live2D4PSD-private-backups/2026-12-18-r0/` に、`development-snapshot.7z`、`git-history.7z`、`restore-verification.json` が存在する。両アーカイブのファイルサイズは記録値と一致した。既存記録では別フォルダでの38,370ファイルのSHA-256、通常版 `bc9c141` と確認版 `eafd02a` の作業ツリー、Git bundleの検証が成功。復元鍵の保護はWindows DPAPI CurrentUser。現在の通常版 `7f299ea` 以降の作業は廃止直前の退避で保全する。今回の調査では大容量アーカイブの再展開や再ハッシュは行っていない。 [R0の保全記録](character-rig-phase-r0.md#3-保全先と復元手順)

R0のスナップショットは作業ツリー内が対象。作業ツリー外のHugging Faceキャッシュやシステム側Pythonパッケージの復元は、この記録からは保証できない。削減承認後に対象モデルを候補にする場合は、リポジトリ名・revision・ファイルハッシュを記録し、実体を別保全先にコピーして復元する。共用環境についても、依存一覧とバージョン、システムからの参照、DWPoseモデル、3つのリンク先を個別に記録する。

## 4. 承認後の実施順・停止条件

1. **Gemini統合と受け入れを先行。** Nano Banana 3でパーツ分け・補完・追加分割・再生成と費用確認の実運用が成立し、一般PSD／PNG／WebPからも制作を始められることを確認する。Geminiの実APIは許諾素材・回数・予算の承認範囲で確認する。
2. **共用依存を先に切り分ける。** 隔離した作業ツリーで `localEnvironment().python` とハードコードの `see-venv` 参照を整理し、DWPoseと既存Python画像処理の共用環境を用意する。DWPoseの検出と骨格表示、WebUIの関節修正・再分割、一般PSD／PNG／WebP・保存・書き出しが成立するまで旧環境を残す。仮想環境は移動によるパスずれを避け、切替候補を別の場所に作って確認する。
3. **推論専用入口を廃止する。** CLI、起動時の診断、Tauriのセットアップ・新規変換・モデル取得、専用設定を同じ変更範囲で整理する。旧 `run-manifest.json` やPSDの表示・再処理、古いプロジェクトの入力は互換のため保つ。旧入口を呼んだ場合に新規生成の終了と利用可能な素材経路が伝わる状態にする。
4. **削除前に可逆な退避で試す。** 指定した対象を個別に解決し、プロジェクト内の承認済みパスと一致することを確かめる。ジャンクションと実体を区別する。本体や専用設定が見えない隔離状態で、回帰、ブラウザ起動、Tauriの起動・ビルド・インストールを確認する。旧インストーラーと復元済みの作業コピーは残す。過去成果の欠落、DWPose失敗、既存ファイルを開けない状態は停止条件。
5. **共有キャッシュは原則維持。** 他プロジェクトの設定・利用者に使用有無を確認し、参照の有無を確認できないモデルは保持する。削除を承認された場合も対象repo／revisionに限定し、対応版の `hf cache rm <対象revision> --dry-run` または `scan_cache_dir().delete_revisions(...)` で削除計画だけを取得して対象と回収量を照合する。共有blobの影響を確認してから行う。キャッシュのルート全体、他のモデル、別プロジェクトのvenvを削除対象に含めない。 [Hugging Face公式のキャッシュ管理](https://huggingface.co/docs/huggingface_hub/en/guides/manage-cache#clean-your-cache)
6. **復元。** コード・旧配布物は保全済みの参照やアーカイブから別ディレクトリに復元する。重みは別保全した対象リポジトリ・snapshotをハッシュ照合して戻す。Pythonは元の解決先・必要パッケージ・DWPoseモデルとジャンクションを戻す。元の作業ツリーへ反映する前に、復元コピーで旧CLI、PSD成果物、DWPoseを確認する。

## 5. 削除後の検証一覧

- **CLIとNodeテスト。** `npm run check` の基準は既存240件と自己診断6項目。`test/local.test.mjs` の推論専用契約と `test/model-status.test.py`、自己診断の `pinnedRevision`／`inferenceBackendConfigured` は撤去対象の証拠として整理する。`test/pipeline.test.mjs` の既存成果・マニフェスト互換、一般PSD・PNGの入力、`finalize`／`repair`、必須レイヤーQAは回帰させる。撤去した試験数と維持した機能の試験を別々に記録する。
- **ブラウザ。** キャラクター編集の起動、DWPoseで原画上の関節を検出して確認、PNG／WebP／一般PSDの取り込み、編集・保存・Flutter用書き出し。旧WebUIでは既存PSD表示、関節修正後の再分割、レイヤー編集を確認する。
- **ビルド・配布。** WebUIの型検査とビルド、`cargo test`、TauriのWebDriver試験とWindowsバンドルを実行する。`setup_status`／モデル取得に依存しているテストを更新し、See-through関連の未準備表示でアプリ全体が利用不能にならないことを確認する。旧インストーラーと新インストーラーを同条件で測り、初回起動、Node同梱、一般素材処理、アンインストールを確認する。 [CLI自己診断](../src/cli.mjs)・[Tauri起動診断](../desktop-app/src-tauri/src/lib.rs)・[デスクトップE2E](../desktop-app/e2e/desktop.spec.ts)

今回の判定は依存・容量・復元記録の読み取りまで。実装変更、ビルド、削除、環境の切替は別承認後に実施する。
