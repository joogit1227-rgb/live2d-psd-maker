// Still2Rig PSD デスクトップアプリ（最小疎通）。
// Tauri から既存の Node.js CLI（src/cli.mjs）を子プロセスとして起動し、
// さらに既存の Python 処理（See-through / inspect_layers.py）まで到達できることを
// 実証するのが目的（docs/desktop-app-roadmap.md STEP 2-1C）。
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Serialize)]
struct CliOutput {
    exit_code: i32,
    stdout: String,
    stderr: String,
}

/// リポジトリルート（bin/・configs/・src/ の置き場所）を解決する。
/// 開発時は src-tauri の2つ上（= リポジトリルート）。配布時は同梱した
/// Node 側のファイル群を指すよう差し替える（方式 A の展開先）。
fn project_root() -> Result<PathBuf, String> {
    if let Ok(root) = std::env::var("STILL2RIG_PSD_ROOT") {
        if !root.is_empty() {
            return Ok(PathBuf::from(root));
        }
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let root = manifest_dir.join("../..");
    let canonical = root
        .canonicalize()
        .map_err(|e| format!("プロジェクトルートを解決できません: {e}"))?;
    // canonicalize() は Windows で `\\?\` プレフィックスを付与する。
    // Node.js はこの形式のパスを argv（スクリプトパス）として解釈できないため、
    // 子プロセスへ渡す前に除去する。
    let text = canonical.to_string_lossy();
    let cleaned = text
        .strip_prefix(r"\\?\")
        .unwrap_or(&text)
        .to_string();
    Ok(PathBuf::from(cleaned))
}

/// Node 実行ファイルを解決する。同梱した node.exe（sidecar）へ差し替える想定。
fn node_command() -> String {
    std::env::var("STILL2RIG_PSD_NODE")
        .ok()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "node".to_string())
}

fn run_node(args: &[String]) -> Result<CliOutput, String> {
    let root = project_root()?;
    let node = node_command();
    let output = Command::new(&node)
        .args(args)
        .current_dir(&root)
        .env("PYTHONUTF8", "1")
        .output()
        .map_err(|e| format!("Node の起動に失敗しました ({node}): {e}"))?;
    Ok(CliOutput {
        exit_code: output.status.code().unwrap_or(-1),
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
    })
}

/// 既存 CLI（bin/still2rig-psd.mjs）を Node で実行する。
/// 例: run_cli(["self-test"]) / run_cli(["finalize", "job", "--from-layers", "dir"])
#[tauri::command]
fn run_cli(args: Vec<String>) -> Result<CliOutput, String> {
    let root = project_root()?;
    let script = root.join("bin").join("still2rig-psd.mjs");
    if !script.is_file() {
        return Err(format!("CLI スクリプトが見つかりません: {}", script.display()));
    }
    let mut full = vec![script.display().to_string()];
    full.extend(args);
    run_node(&full)
}

/// 任意の Node スクリプト（desktop-app/scripts/ 等）を実行する。
fn run_node_script(script: &Path, args: &[String]) -> Result<CliOutput, String> {
    let mut full = vec![script.display().to_string()];
    full.extend(args.iter().cloned());
    run_node(&full)
}

fn unique_suffix() -> String {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos().to_string())
        .unwrap_or_else(|_| format!("{}", std::process::id()))
}

/// サンプル画像を使った PSD 生成の一連（レイヤー生成 → prepare → finalize）を実行する。
/// GPU 推論は流さず、--from-layers で PSD 組み立てまでを実証する。
#[tauri::command]
fn run_sample() -> Result<serde_json::Value, String> {
    let root = project_root()?;
    let suffix = unique_suffix();
    let job_id = format!("desktop-sample-{suffix}");
    let work = root
        .join(".still2rig-psd")
        .join("desktop-sample")
        .join(&suffix);
    let layers_dir = work.join("layers");
    let input_png = work.join("input.png");
    fs::create_dir_all(&layers_dir).map_err(|e| format!("作業ディレクトリを作成できません: {e}"))?;

    let gen_script = root
        .join("desktop-app")
        .join("scripts")
        .join("generate-sample-layers.mjs");
    let gen = run_node_script(
        &gen_script,
        &[
            format!("--output-dir={}", layers_dir.display()),
            format!("--input={}", input_png.display()),
        ],
    )?;
    if gen.exit_code != 0 {
        return Err(format!("サンプルレイヤー生成に失敗: {}", gen.stderr));
    }
    if !input_png.is_file() {
        return Err("入力画像が生成されていません".to_string());
    }

    let prepare = run_cli(vec![
        "prepare".to_string(),
        input_png.display().to_string(),
        "--name".to_string(),
        job_id.clone(),
    ])?;
    if prepare.exit_code != 0 {
        return Err(format!("prepare に失敗: {}", prepare.stderr));
    }

    let finalize = run_cli(vec![
        "finalize".to_string(),
        job_id.clone(),
        "--from-layers".to_string(),
        layers_dir.display().to_string(),
    ])?;
    if finalize.exit_code != 0 {
        return Err(format!("finalize に失敗: {}", finalize.stderr));
    }

    let psd = root
        .join(".still2rig-psd")
        .join("jobs")
        .join(&job_id)
        .join("output")
        .join(format!("{job_id}.psd"));
    Ok(serde_json::json!({
        "ok": psd.is_file(),
        "jobId": job_id,
        "psd": psd.display().to_string(),
        "finalizeStderr": finalize.stderr,
    }))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|_app| {
            // 最小疎通の実証ログ: アプリ起動時に既存 CLI へ到達できることを確認する。
            // （STEP 2-1C の疎通プローブ。GUI ボタンの自動操作は STEP 3 の E2E で検証）
            match run_cli(vec!["self-test".to_string()]) {
                Ok(output) => {
                    let first_line = output.stdout.lines().next().unwrap_or("").trim();
                    println!(
                        "[boot-probe] self-test exit_code={} first_line={}",
                        output.exit_code, first_line
                    );
                }
                Err(error) => println!("[boot-probe] self-test failed: {error}"),
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![run_cli, run_sample])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn node_cli_reaches_node_and_python() {
        // self-test が Node（CLI）まで、doctor が Python まで到達することを確認する。
        let self_test = run_cli(vec!["self-test".to_string()]).expect("self-test の実行に失敗");
        assert_eq!(self_test.exit_code, 0, "stderr: {}", self_test.stderr);
        let json: serde_json::Value =
            serde_json::from_str(&self_test.stdout).expect("stdout は JSON であること");
        assert_eq!(json["ok"], true, "self-test が失敗: {}", self_test.stdout);

        let doctor = run_cli(vec!["doctor".to_string(), "--json".to_string()])
            .expect("doctor の実行に失敗");
        assert_eq!(doctor.exit_code, 0, "stderr: {}", doctor.stderr);
        let json: serde_json::Value =
            serde_json::from_str(&doctor.stdout).expect("stdout は JSON であること");
        assert_eq!(json["ok"], true, "doctor が失敗: {}", doctor.stdout);
    }

    #[test]
    fn node_cli_generates_psd_from_sample_layers() {
        // Tauri → Node → 既存 CLI → Python（inspect_layers.py）の経路で
        // 既存 PSD 生成まで到達できることを実証する（STEP 2-1C の疎通）。
        let root = project_root().expect("プロジェクトルートを解決");
        let suffix = unique_suffix();
        let job_id = format!("desktop-qa-{suffix}");
        let work = root.join(".still2rig-psd").join("desktop-qa").join(&suffix);
        let layers_dir = work.join("layers");
        let input_png = work.join("input.png");
        fs::create_dir_all(&layers_dir).expect("作業ディレクトリを作成");

        let gen_script = root
            .join("desktop-app")
            .join("scripts")
            .join("generate-sample-layers.mjs");
        let gen = run_node_script(
            &gen_script,
            &[
                format!("--output-dir={}", layers_dir.display()),
                format!("--input={}", input_png.display()),
            ],
        )
        .expect("サンプルレイヤー生成に失敗");
        assert_eq!(gen.exit_code, 0, "stderr: {}", gen.stderr);
        assert!(input_png.is_file(), "入力画像が生成されていない");

        let prepare = run_cli(vec![
            "prepare".to_string(),
            input_png.display().to_string(),
            "--name".to_string(),
            job_id.clone(),
        ])
        .expect("prepare に失敗");
        assert_eq!(prepare.exit_code, 0, "stderr: {}", prepare.stderr);

        let finalize = run_cli(vec![
            "finalize".to_string(),
            job_id.clone(),
            "--from-layers".to_string(),
            layers_dir.display().to_string(),
        ])
        .expect("finalize に失敗");
        assert_eq!(finalize.exit_code, 0, "stderr: {}", finalize.stderr);

        let psd = root
            .join(".still2rig-psd")
            .join("jobs")
            .join(&job_id)
            .join("output")
            .join(format!("{job_id}.psd"));
        assert!(psd.is_file(), "PSD が生成されていない: {}", psd.display());

        // 後始末（QA 用の生成物は残さない）
        let _ = fs::remove_dir_all(&work);
        let _ = fs::remove_dir_all(root.join(".still2rig-psd").join("jobs").join(&job_id));
    }
}

