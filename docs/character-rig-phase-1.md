# Phase 1 描画・Flutter技術検証

基準コミットは `d0a4cc5`、作業ブランチは `feature/character-rig-v2`。既存の共通スキーマ、64×64の合成素材、0 ms・500 msの期待値をそのまま使う。[開発フェーズ計画](独自2Dキャラクターアニメーション_開発フェーズ計画.md)

## プレビューを開く

WindowsのPowerShellをリポジトリのルートで開く。

### デスクトップ

初回のみ、試作専用のPixiJS依存を入れる。ルートの既存依存は `npm ci` 済みとする。

~~~powershell
npm --prefix character-rig/phase1/desktop ci --workspaces=false
node node_modules/vite/bin/vite.js character-rig/phase1/desktop --host 127.0.0.1 --port 4190 --strictPort
~~~

ブラウザで `http://127.0.0.1:4190/` を開く。0 ms・500 ms、関節角度、目の開閉を切り替えられる。「メッシュで変形する」をオフにすると、同じパーツがボーンの回転だけに従うため、ウェイト付き変形と見比べられる。

### Androidエミュレーター

Pixel 8 AVDを起動し、`flutter devices` で `emulator-5554` が認識されることを確認する。今回の環境では、生成済み試験アプリの設定で次のコマンドから起動できる。

~~~powershell
.\character-rig\phase1\run-android.ps1 -Device emulator-5554
~~~

初回のコマンドはGit管理外の `.still2rig-psd/phase1-android/` にAndroidの土台を作り、Flutterのコードと共通素材をコピーする。アプリの画面でデスクトップと同じ操作ができる。試験アプリだけに既設NDKを指定する場合は `-NdkPath` にNDK 28.2.13676358のディレクトリを渡す。標準のGradle配布物を取得できない場合は、同じ版の公式 `gradle-9.1.0-bin.zip` を `-GradleZip` で指定できる。スクリプトが公式SHA-256と照合する。

`-BuildOnly` はエミュレーター用x64デバッグAPKを作成する。確認用APKは `.still2rig-psd/phase1-android/build/app/outputs/flutter-apk/app-debug.apk` に出力される。

## 仕組みと採用判断

- デスクトップはブラウザ上のPixiJS 8.21.0（WebGL）でスプライトと三角形を描く。依存の定義とロックは試作ディレクトリ内に置いた。MITの著作権表示と許諾文は配布時に保持する。[PixiJS 8.21.0](https://github.com/pixijs/pixijs/releases/tag/v8.21.0)・[ライセンス](https://github.com/pixijs/pixijs/blob/v8.21.0/LICENSE)
- Flutter 3.44.4は `Canvas.drawImage` と `drawVertices` を使用する。メッシュには正規化UVを画像pxに変換した座標を渡し、`ImageShader` で同じ透過PNGを割り当てる。Flutter SDKのライセンスはBSD-3-Clause。商用配布を判断する際は実際に同梱する依存の表示条件を確認する。[drawVertices](https://api.flutter.dev/flutter/dart-ui/Canvas/drawVertices.html)・[Flutterライセンス](https://github.com/flutter/flutter/blob/3.44.4/LICENSE)
- 両環境で、親から子の変換、ウェイトで混合する前の初期姿勢への変換、表示順、表情差分の割り当てを同じ共通データで評価する。ユーザー操作による更新と再表示を除き、プレビューに連続描画用のタイマーはない。AndroidはOSの画面更新に従う。
- 小型素材の描画と操作を両環境で確認し、Phase 1は完了。後続開発にはPixiJSとFlutter Canvas・drawVerticesを使う。Android実機の性能は未測定で、Phase 10Aの受け入れ時に判定する。

### 共通の表情選択仕様

有効な共通データを評価する際、表情が設定されたパーツは、そのチャンネルの `id` が入力の `expressionId` と一致し、`variantId` がそのチャンネルに存在する場合に指定の差分を使う。未知のID、別のチャンネルの指定、省略、`null` の場合は、そのパーツのチャンネルで宣言した `defaultVariantId` を使う。表情が設定されていないパーツは `part.assetId` を使う。キャラクターJSONのスキーマに変更はない。

両環境の照合結果とPixel 8エミュレーターでの代表負荷計測を[最終技術検証](character-rig-phase-1-technical-verification.md)に記録した。

## 確認コマンド

~~~powershell
npm run check
dart character-rig/phase1/flutter/tool/check_scene.dart
node character-rig/phase1/validation/verify-math.mjs
node character-rig/phase1/desktop/verify-browser.mjs --measure
node character-rig/phase1/desktop/verify-browser.mjs --measure --chrome
.\character-rig\phase1\run-android.ps1 -BuildOnly
node character-rig/phase1/verify-android.mjs emulator-5554
~~~

新規の試験で、2つの試刻の関節軸・剛体点・メッシュ頂点、親の回転、表示順、表情差分を照合する。ブラウザ試験とエミュレーター試験では実際に操作し、半透明のメッシュ、前後関係、目の切り替え、剛体とメッシュの差を描画画素から確認する。PNG証跡とビルド結果はGit管理外に置く。

## 検証結果

| 環境 | 結果 |
|---|---|
| Node・Dart | `npm run check` は既存181件と表情選択の回帰8件、自己診断6項目が通過。JavaScriptとDartの数値98条件と表情選択8条件を照合。Flutter試験アプリの `flutter analyze --no-pub lib` に指摘なし |
| Windows | Viteのビルド成功。Chromium（SwiftShader）とChrome（RTX 5060 Ti）にて、0 ms・500 msの切替、角度、目、剛体・メッシュの切替、半透明と重なり順をUI操作と画素比較で確認 |
| Androidエミュレーター | Pixel 8のAndroid 15（API 35）、Flutter 3.44.4のx64デバッグAPKで実施。インストール、基準姿勢、スライダー、目とメッシュのスイッチ、画素比較、背景・復帰が成功。機内モードでWi-Fiを切った状態でも同じ試験が通過し、試験後に設定を復元した |
| Android物理端末 | A142（Android API 36）にARM64デバッグAPKをインストールし、コールド起動を確認。0 ms・500 msの操作、角度表示、目の開閉、剛体とウェイト付きメッシュの画素比較が成功。ユーザーも同じ実機で操作できることを確認 |
| 後続へ引き継ぎ | Android物理端末のフレーム時間・FPS・メモリ・発熱・電池消費は未測定。Phase 10Aの実機受け入れで確認する。健康管理アプリへの組み込みはPhase 10B |

## 参考計測

Windowsのヘッドレスブラウザで、512×512の描画面に合成テクスチャ3枚（各1024×1024）を共有する透過パーツ30個、メッシュ頂点2,000個を表示した。開始30フレームを除いた150フレームの参考値。

| WebGLの実行環境 | FPS | フレーム間隔p50／p95／p99 | 頂点更新・描画命令発行のCPU時間 p50／p95／p99 |
|---|---:|---|---|
| Chromium・ANGLE／SwiftShader | 60.00 | 16.7／16.7／16.8 ms | 0.2／0.5／0.6 ms |
| Chrome・RTX 5060 Ti／Direct3D 11 | 61.02 | 16.7／16.8／25.1 ms | 0.2／0.4／0.8 ms |

これは短時間の合成負荷で、編集UIを含む長時間の性能受け入れは未実施。
