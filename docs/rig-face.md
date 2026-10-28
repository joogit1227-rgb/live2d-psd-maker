# 目・口の調整：通常口の確認まで

元45レイヤーを保持して46レイヤーの作業PSDを作り、PSD2Live v3.6.7の実際のMCP操作で目と通常口を調整する。
通常口の確認後に進める感情口、225姿勢検証、CMO3出力、Cubismでの保存・再読込は、現在の確認待ちの先の工程。
`apply --stage emotion-mouth` は確認待ちで停止する。感情口と225姿勢の検証前は完成版CMO3を出力できない。
通常口の確認後に限り、`export --approve-normal-mouth --provisional` で確認用CMO3を別フォルダへ出力できる。

## コマンド

```powershell
npm run live2d4psd -- rig-face prepare <元45レイヤーPSD> --half-open <同寸法の位置合わせ済みPNG> --source-sha256 <SHA256>
npm run live2d4psd -- rig-face verify <RUN> --stage prepared
npm run live2d4psd -- rig-face inspect <RUN>
npm run live2d4psd -- rig-face apply <RUN> --stage eyes
npm run live2d4psd -- rig-face apply <RUN> --stage normal-mouth
npm run live2d4psd -- rig-face verify <RUN> --stage eyes
npm run live2d4psd -- rig-face verify <RUN> --stage normal-mouth
npm run live2d4psd -- rig-face export <RUN> --approve-normal-mouth --provisional --token-stdin
```

認証は既存の `PSD2LIVE_MCP_TOKEN`、または `--token-stdin` を付けて標準入力から受け取る。
トークンを引数・設定・操作ログへ保存しない。接続先は既存クライアントと同じループバック限定。
`verify --stage prepared` だけはMCPを使わず、既存Python環境のpsd-toolsで独立検証する。
`prepare` 自体でも元45枚、ICC、半開き口の非表示、合成キャッシュの一致を検証し、失敗時は後続に進めない。
ICCを保持できない入力は一致検証で停止し、色変換による回避はしない。

保存先は `.still2rig-psd/rig-face/<RUN>/`。

- `input/`：原本の完全コピーと半開き口
- `working/prepared-46.psd`：半開き口のみ追加したPSD
- `working/eyes-46.psd`：通常目6枚を左右別の派生画像へ置換したPSD
- `assets/`：元レイヤーPNG、左右分割の派生PNG
- `checkpoints/`：読込前、分類後、目、通常口のPSD2Live保存ファイル
- `reports/`：一致検証、分類、操作スキーマ、制御の読み戻し、描画検証
- `previews/eyes/index.html`：目3表情×瞬き5状態
- `previews/normal-mouth/index.html`：通常会話として55%→90%→55%の14コマを再生。0～100%の形状は手動確認できる。再生速度は5～60 fpsで調整でき、再生中にも変更可能（初期値10 fps）
- `previews/normal-mouth/comparison.png`：閉口・半開き・全開の比較
- `exports/provisional-cmo3-*/`：感情口・225姿勢・Cubism再読込が未検証であることを明記した確認用CMO3

## 画素と制御

口は通常・半開き・全開・微笑み・ぷんすかの5素材。旧口2枚とあご1枚も非表示で保持するため、作業PSDは46枚。
元45枚の保持と、次工程で意図的に変更する通常目6枚の左右分割を別の検証結果として記録する。
重複した通常目を片方ずつ単純に切ると半透明の濃さが変わるため、ペアの合成を左右に分ける。
8bit合成の丸め差が1を超えた箇所だけ、派生した目の半透明画素のRGBを最小限補正する。目以外の画素は変更しない。
眉・耳の重複は維持する。

`ParamEyeExpression` は通常0、眠り1、笑い2。左右の開閉はそれぞれ `ParamEyeLOpen` と `ParamEyeROpen`。
眠り・笑いを選んだ場合、瞬き値によらず通常目を表示しない。
通常口の `ParamMouthOpenY` は閉口0、半開き0.35、全開1を基準にする。
半開き・全開のメッシュを共通の開口輪郭へ拡縮・移動・曲線変形し、同じ形状上で素材を切り替える。
半開き・全開素材の上唇中央が欠けている場合は、素材の不透明領域から外へ広げず、
上端1画素のRGBとアルファだけを派生PNGで補正する。元PSDと作業PSDの画素は変更しない。
補正後の2素材を共通の輪郭へ変形して滑らかに切り替え、中間開度でも上唇の線を連続させる。
切替中はどちらか一方の素材を常に完全表示し、2枚を同時に半透明にして輪郭が灰色になる状態を避ける。
不透明度のフェードだけで開閉を代用しない。口周辺以外の描画が一致することも検証する。
比較と連番はPSD2Liveのモデル描画から生成し、PNGの貼り替えによる疑似動作にはしない。

## 保存と再開

元モデルを別名保存してから作業PSDを読み込む。未保存内容の破棄を許可する要求は送らない。
編集中に別モデルへ切り替わった場合は停止する。再開する場合は明示的に復元ポイントを指定する。

```powershell
npm run live2d4psd -- rig-face apply <RUN> --stage normal-mouth --resume-from eyes
```

現在のモデルを一意の別名に退避した後、ハッシュ確認済みの復元ポイントを開く。
既存の復元ポイントも残し、再保存時は一意のファイル名にする。
通常口が完了すると `awaiting-normal-mouth-review` を記録する。CLIのフラグだけで確認済みに変更する操作は設けていない。

## 実機確認の範囲

v3.6.7で278操作の一覧を取得し、必要19操作のスキーマを取得。作業モデルの分類、生成、目・口の編集、保存、実描画を確認した。
46レイヤーの入力と内部生成メッシュの件数は別の値として扱う。
この実装では自動追加の口輪郭・前髪透けを無効にして分類を再生成し、分類後の入力レイヤー数46を確認する。

自動検証の成功は視覚品質の合格ではない。現時点の描画には目の縁や前髪との境界に角張りが見える。
通常口のプレビューと合わせて確認し、確認前に感情口やCMO3へ進めない。
`runtimeTarget: Cubism53` の設定送信と、実際のCubismでの互換性確認も別工程。後者は未確認。
