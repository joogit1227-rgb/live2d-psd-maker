// tauri-build は tauri.conf.json・capabilities・アイコンをビルド成果物へ焼き込む。
// 通常は手を加える必要がない（Tauri v2 の標準ビルドフック）。
fn main() {
    tauri_build::build()
}

