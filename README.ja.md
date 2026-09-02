# Still2Rig PSD

1枚のアニメキャラクター静止画像を、CodexとローカルのSee-through GPU実行で分解し、
構造検証済みPSDへ仕上げ、組み込みWebUIですぐに確認するためのプロジェクトです。

[English README](README.md)

![レイヤーPSDのキャラクターと動作設定を表示したStill2Rig PSDのWebUI](docs/assets/still2rig-psd-webui-preview.webp)

生成したPSDを組み込みWebUIで読み込み、目・口の切り替え、自動まばたき、髪・全身の
動き、表示位置、拡大縮小を確認できます。

Still2Rig PSDは、Codexから使うことを前提にしています。画像を添付して変換を
依頼すると、Codexがジョブの準備、固定リビジョンのSee-throughをローカルGPUで実行、
返ってきたレイヤーとハッシュの検証、PSD組み立て、品質確認まで進めます。ローカル
See-through環境の管理と、元画像にない正しい表情素材の用意はユーザーが行います。

> **現在はv0.1 alphaです。** ニュートラルな静止画像1枚だけから、正しい閉じ目や
> 別の口形を常に生成できるわけではありません。不足している表情素材を
> プレースホルダーで隠さず、制作上の残作業として報告します。

## 使用している技術

- [See-through](https://github.com/shitagaki-lab/see-through)：静止画像を意味のある
  パーツごとに分離。固定リビジョンをチェックアウトし、ローカルGPUで実行
- ローカル処理：ハッシュ検証、レイヤー整理、PSD組み立て、構造品質の確認
- 組み込みWebUI：まばたき、口、全身、髪揺れ、ドラッグ、拡大縮小の確認

## はじめかた

### 1. 必要なものを用意する

- Codex CLI、IDE拡張、またはデスクトップアプリ
- Node.js 20.19以上
- Python 3.12（torch + CUDA 12.8 を入れた専用venvを使用）
- 16GB以上のVRAMを持つNVIDIA GPU（1280px実行では上限近くまで使用します）

プロジェクト直下で次を実行します。

```bash
npm install
python3 -m pip install -r requirements-local.txt
npm run doctor
```

ローカルSee-through環境（固定リビジョンのリポジトリは`.still2rig-psd/see-through`、
venvは`.still2rig-psd/see-venv`）の構築手順は、`実装フェーズ.md`（フェーズ1）を参照
してください。`doctor`が両者の準備状態を報告します。

### 2. このプロジェクトでCodexを起動する

プロジェクト直下をCodexで開きます。ローカルバックエンドにはMCPサーバーや外部ブリッジは
不要で、推論はすべてこのマシン上で実行されます。

### 3. 画像を渡してCodexへ依頼する

PNG、JPEG、WebPのアニメキャラクター画像を添付するか、ローカルファイルの場所を
伝えて、次のように依頼します。

```text
$still2rig-psd を使って、このアニメキャラクターの静止画像を、ローカル
See-through実行で検証済みレイヤーPSDに変換してください。
品質確認まで進めて、最後にプレビューの開き方を教えてください。
```

Codexは次の作業を進めます。

1. 画像をGit管理外の作業場所へコピーし、SHA-256を記録する
2. 固定したSee-throughをローカルGPUで実行する（1280pxで数十分かかります）
3. 返ってきたレイヤーとハッシュを検証し、レイヤーを整理してPSDを組み立てる
4. 構造品質を確認し、生成PSDと残っている表情・動作上の課題を報告する

### 4. 生成PSDを確認する

組み込みプレビューを起動します。

```bash
npm run preview
```

表示されたローカルURLを開いてください。WebUIは
`.still2rig-psd/jobs/*/output/`にある生成PSDを一覧表示し、最新結果を選択します。
手元にある別のPSDも、ファイル選択またはドラッグ＆ドロップで読み込めます。

## 自動化される部分とユーザーが行う部分

| Codexが行うこと | ユーザーが行うこと |
| --- | --- |
| ローカルジョブの準備と固定See-throughの実行 | 長時間のGPU推論を実行するタイミング、解像度・オフロード設定の判断 |
| 返ってきたレイヤーとハッシュの検証 | 元画像にない正しい表情素材の用意 |
| レイヤー整理、PSD組み立て、構造品質の確認 | QA結果の確認と、修復するかやり直すかの判断 |
| 出力場所とプレビュー方法の報告 | ローカルSee-through環境とモデルダウンロードの管理 |

## 出力されるファイル

作業ごとのデータは、Git管理外の`.still2rig-psd/jobs/<名前>/`に保存されます。

```text
.still2rig-psd/jobs/<名前>/
  input/                 コピーした元画像
  raw/imported/          検証済みのSee-through結果（layerdiff_output + run-manifest.json）
  processed/layers/      整理したキャンバス全体のレイヤー
  output/<名前>.psd      組み立てたPSD
  reports/               コンタクトシートと品質確認結果
  job.json               ハッシュ、設定、処理記録
```

元画像、生成PSD、ログ、スクリーンショット、動画、モデル、そして`.still2rig-psd/`配下の
See-throughチェックアウトとvenvは、既定でGit管理対象外です。

## 品質確認と制限

現在のCLIが自動報告するのは、次のうち最初の2段階です。後の段階は前の段階を
満たしたうえで報告します。3段階目は、別途実装したレンダラー用アダプターで動きを
収録・評価した場合だけ使用します。

| 状態 | 意味 |
| --- | --- |
| **構造確認済み** | 設定順でPSDを書き出し、必須レイヤーと重要な前後関係の構造QAを通過済み。ハッシュは処理全体の別工程で確認します。 |
| **口・閉じ目ファイル自動検査済み** | `mouth_open`と`eye_close`があり、組み込みプレースホルダーではなく、位置合わせと口の数値検査を通過済み。絵として正しいかは目視確認が必要です。 |
| **アダプターによる動作確認済み** | 対象レンダラーで動きを収録し、定めた検査を通過済み。収録アダプターはまだ同梱していません。 |

標準の前後順は、奥から`back hair` → 下半身の服 → 腕 → 上半身の服 → 首 → 耳 →
顔 → 目・眉・鼻・口 → `front hair` → 頭の装飾です。横に下ろした腕を服より後ろへ置くため、今回の
ような肩口で腕が服を突き抜ける表示を防ぎます。ただし、胸の前へ出した手は同じ
順番では扱えません。その場合は腕を前後のパーツに分割する必要があります。

元画像に開き口や閉じ目が写っていない場合、本物の口・まばたき素材は自動では
確定できません。`--preview-placeholders`は操作確認用であり、実際の表情素材としては
扱いません。

詳しい前後順、必要な表情画像、各状態の判定範囲は
[生成されたPSDで確認できていること](docs/quality-gates.ja.md)を参照してください。
ワンクリックでLive2D制作が完成するとは保証しません。

## コマンドを直接使う場合

通常はリポジトリ内のスキルに従ってCodexが実行します。調査や手動操作では、次の
コマンドを直接利用できます。

```bash
npm run still2rig-psd -- prepare ./character.png --name demo
npm run still2rig-psd -- run demo --backend local
npm run still2rig-psd -- status demo
npm run still2rig-psd -- finalize demo --expressions /path/to/expression-layers
npm run still2rig-psd -- repair demo --expressions /path/to/repaired-expression-layers
```

See-throughを実行する代わりに、`finalize`/`repair`は既存PSDや、キャンバス全体の
透過PNGレイヤー群をレイヤー源として読み込めます。

```bash
npm run still2rig-psd -- finalize demo --from-psd /path/to/existing.psd
npm run still2rig-psd -- finalize demo --from-layers /path/to/layer-pngs
```

どちらもSee-through経路と同じ「正規化レイヤー集合」（`processed/layers/` +
`layers.json`）へ変換されるため、手作業で用意したレイヤー群も同じレイヤー整理、
PSD組み立て、構造QAを通ります。`--from-psd`は、プロジェクトのvenvを使って
PSDの可視レイヤーをキャンバス全体のRGBA PNGとして読み出します。

`finalize`/`repair`はレイヤー契約に沿ってPSDを組み立てます。既定の契約は
Live2D（`configs/layer-contract.json`）で、`BackHair`/`EyeWhiteL`/`Mouth`のような
レイヤー名になり、別途の表情レイヤーは不要です。`--contract anime25`を指定すると
Anime2.5互換（`configs/layer-map.json`）になり、制作には表情レイヤー
（`mouth_open`、`eye_close`）が必要です。Anime2.5契約は、Live2Dパイプラインが
安定するまでの比較・互換確認用として残しています。

単一レイヤーは、元を壊さずに左右分割の「候補」として生成できます。

```bash
npm run still2rig-psd -- split-lr demo --layer handwear.png          # 候補生成
npm run still2rig-psd -- split-lr demo --layer handwear.png --adopt  # 採用
npm run still2rig-psd -- split-lr demo --layer handwear.png --reject # 取消
```

元レイヤーは保持されます。候補は`processed/layer-splits/`に置かれ、
`--adopt`で`-l`/`-r`を`processed/layers/`へコピーします（Live2D契約が参照）。
`--reject`は候補と採用済みコピーの両方を削除します。

`repair` は検証済みのローカル結果を再利用するため、See-through推論をやり直しません。
現在のPSDとレポートをGit管理外のジョブ領域へ退避し、隔離された修復領域で
再構築と構造QAを完了してから、WebUIが参照するPSDを更新します。

## セキュリティとプライバシー

- 固定リビジョンのSee-through、モデル、生成レイヤーは、このマシン上のGit管理外
  `.still2rig-psd/`にのみ置かれます。
- 組み込みプレビューは`127.0.0.1`で待ち受け、Git管理外の生成PSDだけを提供します。
- 生成結果は信頼せず、PSD組み立て前にサイズとハッシュの整合性を検査します。
- 必要な権利を持たない元画像や生成物を公開しないでください。

詳細は[セキュリティ、プライバシー、承認境界](docs/security.md)を参照してください。

## ライセンス

Still2Rig PSDはMITライセンスです。See-throughは別個のApache-2.0プロジェクトで、
固定リビジョンをローカルで実行します。プレビューにはMITライセンスのAnime2.5DRig
`rigger.js`をライセンス文とともに収録しています。外部ツールがダウンロードする
モデルには、追加の利用条件が設定されている場合があります。

第三者ライセンスについては[NOTICE.md](NOTICE.md)を参照してください。

## 関連ドキュメント

- [Codexの処理手順](docs/codex-workflow.md)
- [構成と処理記録](docs/architecture.md)
- [生成されたPSDで確認できていること](docs/quality-gates.ja.md)
- [セキュリティ、プライバシー、承認境界](docs/security.md)
- [トラブルシューティング](docs/troubleshooting.md)
- [組み込みPSDプレビュー](webui/README.md)
