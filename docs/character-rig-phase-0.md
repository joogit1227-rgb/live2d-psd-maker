# Phase 0 共通データ契約と技術検証の準備

基準コードは `9ed8159`。計画書は `790bbbe`、作業ブランチは `feature/character-rig-v2`。[開発フェーズ計画](独自2Dキャラクターアニメーション_開発フェーズ計画.md)

## 既存経路との境界

~~~text
bin/・src/・configs/・scripts/・webui/・desktop-app/  既存のPSD制作経路
character-rig/
  contract/                 初期スキーマとNodeでの検証
  fixtures/phase1/          共通キャラクター、期待値、合成PNG
  tools/read_fixture.dart   Flutter SDK同梱Dartでの読み込み確認
shared/jsonSchemaSubset.mjs  リポジトリ内JSONスキーマの共通検証
test/character-rig-contract.test.mjs  Nodeの契約・フィクスチャ試験
~~~

既存CLI、WebUI、Tauri、Cubism関連経路は引き続き従来の入口を使う。新規のデータ契約は既存の固定レイヤー名やジョブ保存形式を読み込まない。今後のデスクトップ描画試作とFlutter試験アプリは `character-rig/` 側に追加する。画像編集、評価器、描画アダプターの実装用ディレクトリは、それぞれの受け入れフェーズで必要になった時点で作成する。

| 既存機能 | Phase 0での扱い |
|---|---|
| テスト用JSONスキーマ検証 | 判定実装を `shared/` へ移し、従来のテスト側入口から同じ関数を再エクスポート。新旧両方の契約試験で共有 |
| `src/psd.mjs` のPNG/RGBA入出力 | 合成PNGの作成とテストで使用。新規契約の検証はPSDライブラリを読み込まない |
| アルファ・座標・配置・PSD往復 | 編集・取り込みが必要なPhase 2〜3で、純粋処理と対応形式を確認した上でアダプター利用を判断 |
| See-through・関節補助 | Phase 2B・3B以降の任意入力・候補生成の再利用対象。既存モデル、固定関節名、PSDの品質判定を共通契約へ持ち込まない |
| Cubism形式・旧プレビュー | 互換経路として維持。新しいリグ評価・モーション・モバイル描画は各フェーズで独立して検証 |

## character.json の初期契約

`schemaVersion: 1` はPhase 1用の試作契約。`id`、`canvas`、`requiredFeatures` と5つの配列を持つ。`assets` はPNGの相対パス・バイト数・SHA-256。残る4配列は `parts`、`bones`、`meshes`、`expressions`。`requiredFeatures` には空でない機能配列を列挙する。未知の版・必須機能は検証エラーとする。

| 項目 | 初期規則 |
|---|---|
| ID・順序 | IDは種別ごとに安定し、役割IDは任意。表示は `drawOrder` 昇順、同値は `parts` 配列順。部品は名前やパーツ数を固定せず、ボーン未割り当てを許す |
| 座標・変換 | 左上原点、右が+X、下が+Y、制作px、角度は度で時計回りを正とする。ボーンの `x/y` は親ローカル座標上の原点。ルートはキャンバス基準。列ベクトル表記の子の世界変換は `parentWorld × translate(x, y) × rotate(rotationDeg)` とする |
| パーツ | `x/y` は割り当てボーン座標上の回転軸の位置、ボーンなしならキャンバス座標。`pivotX/Y` は切り出し画像内の軸。点から回転軸を引いたあと、パーツの位置とボーン変換を適用する。Phase 1の試作契約にパーツごとの回転・拡縮は含めない |
| メッシュ | 頂点はパーツの画像ローカル座標、UVは左上原点で0〜1。初期姿勢の頂点をキャンバス上に配置し、各骨の現在変換と初期変換の逆で移動させた点を、正規化ウェイトの加重和で求める。メッシュには剛体のボーン変換を重ねて適用しない |
| 表情・色 | 表情は対象パーツの画像差し替えと初期差分を指定する。試作素材は同寸法を使う。画像はストレートアルファ・sRGBとして扱い、描画APIとの変換は各描画アダプターに置く |
| 時間 | 試験ベクトルは整数ミリ秒と固定入力を持つ。モーションファイル、補間、物理、編集履歴、移行・配布コンテナの実装は後続とする |

JSON Schemaで構造と値域を検証し、Nodeの検証処理で機能宣言、ID重複、参照、ボーン循環、ウェイトの合計、三角形、相対パス・予約名を確認する。読み込み側は検証後にだけ素材を解決し、取得したバイト列を長さ・SHA-256と照合する。Phase 0の処理はファイルパッケージの展開・安全なファイル解決やDartの汎用バリデーターを提供しない。

## 共通試験素材とPhase 1の判定

64×64のシーンに、8×8の透過合成PNG 4枚、3パーツ、親子2ボーン、1三角形、2種類の表情を収めた。`vectors.json` は0 msと500 msで、描画順、関節原点、剛体上の点、混合ウェイトの頂点、表情の素材IDを比較する。90度での頂点の期待値は0.5制作px以内。これは固定時刻の比較シナリオで、クリップや実行時アニメーションの実装ではない。

- デスクトップはPixiJS、FlutterはCanvas・drawVerticesを第一候補とする。先に同一シーンを2時刻で再現し、透過・描画順と数値を確認する。その後、計画書の代表負荷でデスクトップ60 FPS、Android 30 FPSの基本目標・60 FPSの上位目標を計測する。
- 比較ログにはSDK・ライブラリ版、端末とOS、機能、フレーム時間、メモリ・発熱・電池、配布ライセンスを記録する。第一候補で未達が出た側のみに代替を試す。PixiJS等はPhase 0では追加していない。[公式Mesh資料](https://pixijs.com/8.x/guides/components/scene-objects/mesh)・[Flutter drawVertices](https://api.flutter.dev/flutter/dart-ui/Canvas/drawVertices.html)
- WindowsのFlutter配下のDartでデータを読めることと、Android上でFlutter描画が動くことを個別に記録する。エミュレーターでビルドと起動を確認し、物理端末がADBに表示されてからAndroid実機の受け入れを行う。

## Phase 0の初回確認結果

| 項目 | 結果 |
|---|---|
| 着手前の基準 | Node 24.17.0で既存171件成功 |
| 着手後の回帰 | `npm run check` で既存171件と新規8件の計179件、CLI自己診断6項目が成功 |
| Flutter SDKのDart | Flutter 3.44.4 stable、Dart 3.12.2。`dart analyze` に指摘なし。共通JSON、PNG 4枚、期待値2時刻を読み込めた |
| 既存CLI・WebUI | CLIのヘルプと自己診断が成功。PlaywrightのChromiumでトップ、位置合わせ、動きの確認、モデル表示の4画面を読み込み、すべてHTTP 200、未捕捉ページ例外なし |
| 既存Tauri | 旧キャッシュが過去のチェックアウトを参照していたため、Git管理外の別出力先で再ビルド。ウィンドウ「Live2D4PSD（ローカル変換）」の応答と、起動時CLI自己診断の終了コード0を確認 |
| Android環境 | SDK Platform 36、Build Tools 36.0.0、ADB 37.0.1を確認。Flutterが選んだSDKと環境変数が指すSDKが異なり、Flutterの診断は一部ライセンス未承認を報告。両方のSDKのADBで認識端末は0台 |
| 実機とホストアプリ | Androidでのビルド・描画・性能、健康管理アプリのSDK制約は未確認。健康管理アプリのプロジェクトは今回の作業リポジトリに含まれない |

初回の環境確認後に実施したAndroid側の再検証は以下に記録する。

### Android環境の再確認

- `flutter doctor -v` が選ぶAndroid SDKは `ANDROID_HOME` および `ANDROID_SDK_ROOT` と一致。Flutter 3.44.4、Dart 3.12.2、ADB 37.0.1、SDK Platform 36・37系を確認した。SDK、Java、Flutterの更新は行っていない。
- `flutter devices` はPixel 8 AVDの `emulator-5554` をAndroid 15（API 35）・x64として認識した。ADBの端末一覧とシェルの応答は別に確認する。`flutter doctor` の「Android license status unknown」は診断結果として記録し、ビルドの可否は一時アプリの実行結果で判断する。
- 回帰試験を再実行し、`npm run check` で179件とCLI自己診断6項目が成功した。

### 「げんきになろう」のSDK互換性

ホストアプリの `pubspec.yaml` と `pubspec.lock` はDart 3.12.2以上4.0.0未満、Flutter 3.44.0以上。確認したDart 3.12.2とFlutter 3.44.4は範囲内。Android設定はAGP 9.0.1、Kotlin 2.3.20、Gradle 9.1.0、Java/Kotlinのコンパイル対象17。compileSdk・targetSdk・minSdk・NDKはFlutter SDKから受け取る。今回のSDKの値は順に36・36・24・28.2.13676358。

ホストの `local.properties` ではFlutter SDK参照が一致し、Android SDK参照は旧フォルダのままだった。統一後のSDKには指定NDKがなく、指定版28.2.13676358は旧SDKに存在した。ホストは読み取りで照合し、設定変更やホスト本体のビルドは行っていない。

### Android最小アプリのビルドと起動

- Git管理外で作成したFlutter SDKのみの一時アプリに共通フィクスチャを同梱した。Gradle 9.1.0の公式bin配布をSHA-256で照合し、一時アプリのラッパーに指定した。SDKの自動ダウンロードを止め、旧SDKに既設の指定版NDK 28.2.13676358を一時アプリから参照した。ホストアプリのGradle・SDK設定には手を加えていない。
- `flutter build apk --debug --target-platform android-x64 --no-pub` が成功した。APKは55,676,048バイト、SHA-256は `cd44ce27122c8b3b874c5c192aba5789060a54dc47212aba0210b48ab47f61a4`。`flutter doctor` のライセンス状態が不明でも、この構成でのビルドと起動に支障はなかった。警告の根本原因や他のビルド構成のライセンス状態は未確認。
- `emulator-5554` は途中で応答を失った。ユーザーの再起動後にADBでブート完了とAPI 35を確認し、元のPixel 8 AVDでAPKをインストール。`am start -W` は `Status: ok`、`LaunchState: COLD` を返した。Flutterの初回フレーム後に `PHASE0_SMOKE_READY fixture_assets=4 fixture_samples=2` を確認した。一時AVDは試験結果に含めていない。

Phase 0の技術確認は完了。物理Android端末での描画・性能、ホスト本体のビルド・統合、通常のSDKだけを使う場合の指定NDKの配置は残課題。Phase 1の着手には物理端末の準備とユーザーの承認が必要。
