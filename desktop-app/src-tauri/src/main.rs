// デスクトップアプリのエントリポイント。
// 実装本体はライブラリクレート（live2d4psd_desktop_lib）の run() に置き、
// ここでは起動だけを行う（Tauri v2 の標準構成）。
// リリースビルドでは追加のコンソールウィンドウを出さないようにする。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    live2d4psd_desktop_lib::run()
}
