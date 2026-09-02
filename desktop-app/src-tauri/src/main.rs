// デスクトップアプリのエントリポイント。
// 実装本体はライブラリクレート（still2rig_psd_desktop_lib）の run() に置き、
// ここでは起動だけを行う（Tauri v2 の標準構成）。
// リリースビルドでは追加のコンソールウィンドウを出さないようにする。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    still2rig_psd_desktop_lib::run()
}
