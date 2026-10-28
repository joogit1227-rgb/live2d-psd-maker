# PSD2Live連携：接続確認・入力準備

> 追記：目と通常口の編集・保存・プレビューまでの追加実装は [目・口の調整](rig-face.md) を参照。以下は最初の接続確認時点の記録。

この段階で実装したのは接続確認と入力の退避・検証まで。リグ生成、CMO3/MOC3出力、Cubismでの動作確認は未実装・未検証。
元PSDを編集せず、既存の分割・PSD生成処理にも変更を加えない。依存パッケージ、本体のダウンロード、自動起動は追加しない。

## 入力の準備

```powershell
npm run live2d4psd -- rig-prepare <入力PSD> --source-sha256 <SHA256>
```

`--source-sha256` は省略可能。指定した場合は、不一致なら出力を作らず停止する。
8bit RGB・平坦な画素レイヤーのPSDが対象。非表示レイヤーを含む全レイヤーを退避し、PNGを再読込してRGBAを比較する。
拡縮・描き足し・色変換は行わない。ICCの有無とハッシュは記録し、元のICCデータはPSDの完全コピーで保持する。PNGはRGB値を維持した作業素材であり、ICC表示の一致を保証するものではない。

保存先はGit管理外の `.still2rig-psd/rig-preparations/rig-prep-<一意のID>/`。
既存の画像変換一覧とは別に保持するため、変換ジョブの一覧や読込処理には影響しない。

- `input/original.psd`：元ファイルとバイト単位で同一のコピー
- `processed/rig/source-layers/`：非表示差分も含む全レイヤーのPNG
- `processed/rig/plan.json`：座標・表示・順序・RGBAハッシュ・分類の提案・確認待ち項目
- `manifest.json`：入力ハッシュと一致検証結果

分類はPSD2Liveの命名判定に依存せず、既存名から別JSONへ提案する。まだ自動適用しない。
左右でRGBAと座標が同一のレイヤーも記録する。重複の解消、表情差分の統合、Smile_Jawの自動連動は行わない。
`ok=true` は退避・一致検証が成功した意味であり、リグ完成やCubism互換の判定ではない。

## 接続確認

別途導入・起動済みのPSD2Liveに対して使う。本体の導入は別途確認してから行う。
接続先の標準値は `http://127.0.0.1:23871/mcp`。

```powershell
# トークンは環境変数 PSD2LIVE_MCP_TOKEN に設定する。引数や保存ファイルへ記載しない。
npm run live2d4psd -- rig-status
```

`PSD2LIVE_MCP_ENDPOINT` または `--endpoint` で接続先を変更できる。
接続先はHTTPのループバックIP（127.0.0.1 または ::1）のみに限定し、HTTP転送を禁止する。
MCPの初期化と公開操作の一覧取得だけを行い、プロジェクトの読込・保存・編集は行わない。
トークンと応答本文をエラーログへ出さない。トークンを含む環境変数の内容も表示しない。

## 次の段階

1. PSD2Live本体を別プロセスで導入・起動し、実際の操作スキーマを確認する。
2. 顔の最小構成について分類・左右重複の扱いを確定する。
3. 目3種類・口4種類を保持し、表情選択と瞬き・口開閉が両立する不透明度の設定を作る。
4. 設定 `runtimeTarget: Cubism53` を読み戻して確認し、別フォルダにCMO3とMOC3一式を生成する。
5. Cubism 5.3で開き、別名保存・再読込を確認する。それまでは全身や腕の自動処理へ展開しない。

通信仕様の静的確認元は [PSD2Live](https://github.com/tsunehimatoi/psd2live) のリビジョン
`5695935520783565566485c2b0d6e04618cb43e0`。
`HeadlessMcp.kt`、`agent/AgentMcpService.kt`、`agent/AgentToolCatalog.kt`、
`application/WorkspaceAuthoringOperations.kt` を参照した。実行時の操作互換性は別途検証が必要。

本体はGPL-3.0であり、この連携は実装コードをコピーせずMCPで別プロセスに接続する。
本体の再配布やコードの組込みを行う場合のライセンス確認は、この接続確認とは別に必要。
