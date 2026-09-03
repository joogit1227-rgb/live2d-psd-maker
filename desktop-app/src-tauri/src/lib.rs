// Still2Rig PSD デスクトップアプリ（最小疎通）。
// Tauri から既存の Node.js CLI（src/cli.mjs）を子プロセスとして起動し、
// さらに既存の Python 処理（See-through / inspect_layers.py）まで到達できることを
// 実証するのが目的（docs/desktop-app-roadmap.md STEP 2-1C）。
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command as TokioCommand};

#[derive(Debug, Serialize)]
struct CliOutput {
    exit_code: i32,
    stdout: String,
    stderr: String,
}

/// リリースビルド時に、同梱したリソースディレクトリ（bin / src / configs 等の JSソース群）を保持する。
/// 開発・テストでは未設定（その場合はリポジトリルートを解決する）。
static RESOURCE_ROOT: OnceLock<PathBuf> = OnceLock::new();

/// 実行制御の状態。実行中の子プロセスを保持し、キャンセル・二重実行防止に使う。
struct PipelineState {
    running: Mutex<Option<Child>>,
}

impl Default for PipelineState {
    fn default() -> Self {
        Self {
            running: Mutex::new(None),
        }
    }
}

/// リポジトリルート（bin/・configs/・src/ の置き場所）を解決する。
/// 優先順: STILL2RIG_PSD_ROOT（検証・デバッグ用の明示指定）
///         → リリースビルド: 同梱したリソースディレクトリ
///         → 開発・テスト: src-tauri の2つ上（= リポジトリルート）
fn project_root() -> Result<PathBuf, String> {
    if let Ok(root) = std::env::var("STILL2RIG_PSD_ROOT") {
        if !root.is_empty() {
            return Ok(PathBuf::from(root));
        }
    }
    if let Some(root) = RESOURCE_ROOT.get() {
        return Ok(root.clone());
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

/// Node 実行ファイルを解決する。
/// 優先順: STILL2RIG_PSD_NODE 環境変数 → 同梱した node.exe（sidecar、リリース時）→ PATH の node。
/// sidecar はビルド時に resource_dir 直下へ node.exe として展開される。
fn node_command() -> String {
    if let Ok(node) = std::env::var("STILL2RIG_PSD_NODE") {
        if !node.is_empty() {
            return node;
        }
    }
    if let Some(root) = RESOURCE_ROOT.get() {
        for candidate in [root.join("node.exe"), root.join("binaries").join("node.exe")] {
            if candidate.is_file() {
                return candidate.display().to_string();
            }
        }
    }
    "node".to_string()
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

/// JSONL イベントの通知先。UI への送信・テストでの収集を抽象化する。
/// （将来 Node → Rust 置き換え時も、UI 側の変更を最小にできる）
type EventSink = Box<dyn Fn(serde_json::Value) + Send + Sync>;

/// 指定した Node スクリプトを JSONL モードで実行する（コア実装）。
/// - stdout は JSON Lines として1行ずつ読み、sink へ渡す。
/// - 実行中は PipelineState で管理し、二重実行を防ぐ。
/// - 受信した JSONL は .still2rig-psd/desktop-logs/ へ保存する（診断用）。
async fn spawn_pipeline_with_sink(
    state: &PipelineState,
    script: &Path,
    args: &[String],
    sink: EventSink,
) -> Result<serde_json::Value, String> {
    let root = project_root()?;
    let node = node_command();

    let mut child = TokioCommand::new(&node)
        .arg(script)
        .args(args)
        .current_dir(&root)
        .env("PYTHONUTF8", "1")
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("Node の起動に失敗しました ({node}): {e}"))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "stdout を取得できませんでした".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "stderr を取得できませんでした".to_string())?;

    // 二重実行防止: 既に実行中なら、起動した子プロセスを止めてエラーを返す。
    {
        let mut running = state.running.lock().map_err(|e| e.to_string())?;
        if running.is_some() {
            let _ = child.start_kill();
            return Err("すでに処理を実行中です。完了するまでお待ちください。".to_string());
        }
        *running = Some(child);
    }

    // ログ保存先（Git 管理外の .still2rig-psd/desktop-logs/）。
    // - stdout 側（*.jsonl）: 機械向け JSONL イベントを保存
    // - stderr 側（*.stderr.log）: tqdm 等の診断出力を保存（JSONL としては解釈しない）
    let log_dir = root.join(".still2rig-psd").join("desktop-logs");
    let _ = fs::create_dir_all(&log_dir);
    let log_file = log_dir.join(format!("pipeline-{}.jsonl", unique_suffix()));
    let stderr_log_file = log_dir.join(format!("pipeline-{}.stderr.log", unique_suffix()));

    // stderr は診断用ログへ保存するため、バックグラウンドタスクで読み続ける。
    // 読まないとパイプバッファが埋まり、書き込み側（See-through の python 等）が
    // ブロックして子プロセス全体が止まるため、stdout と並行して drain する。
    let stderr_task = tokio::spawn(async move {
        use tokio::io::AsyncWriteExt;
        let mut file = tokio::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&stderr_log_file)
            .await
            .ok();
        let mut reader = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = reader.next_line().await {
            if let Some(file) = file.as_mut() {
                let _ = file.write_all(format!("{line}\n").as_bytes()).await;
            }
        }
    });

    // stdout（JSON Lines）を1行ずつ読み、sink へ渡す + ログへ追記する。
    // 最後の result イベント（jobId / psd）は戻り値にも含め、UI で表示できるようにする。
    let mut last_result: Option<serde_json::Value> = None;
    let mut reader = BufReader::new(stdout).lines();
    while let Ok(Some(line)) = reader.next_line().await {
        if let Ok(event) = serde_json::from_str::<serde_json::Value>(&line) {
            if event["type"] == "result" {
                last_result = Some(event.clone());
            }
            sink(event);
        }
        if let Ok(mut file) = tokio::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_file)
            .await
        {
            use tokio::io::AsyncWriteExt;
            let _ = file.write_all(format!("{line}\n").as_bytes()).await;
        }
    }

    // stderr の drain タスクが終わるのを待つ（子プロセスが stderr を閉じれば完了する）。
    let _ = stderr_task.await;

    // 完了を待つ。キャンセルされた場合は cancel_pipeline が running を空にしている。
    // ロックは child を取り出すブロック内で解放し、await をまたがないようにする。
    let mut child = {
        let mut running = state.running.lock().map_err(|e| e.to_string())?;
        match running.take() {
            Some(child) => child,
            None => return Ok(serde_json::json!({ "cancelled": true })),
        }
    };
    let status = child.wait().await.map_err(|e| e.to_string())?;

    Ok(serde_json::json!({
        "exitCode": status.code().unwrap_or(-1),
        "log": log_file.display().to_string(),
        "result": last_result,
    }))
}

/// spawn_pipeline_with_sink の Tauri 版。イベントを `pipeline-event` として UI へ送信する。
async fn spawn_pipeline(
    app: &AppHandle,
    state: &State<'_, PipelineState>,
    script: &Path,
    args: &[String],
) -> Result<serde_json::Value, String> {
    let app = app.clone();
    let sink: EventSink = Box::new(move |event| {
        let _ = app.emit("pipeline-event", event);
    });
    spawn_pipeline_with_sink(state, script, args, sink).await
}

/// 既存 CLI（bin/still2rig-psd.mjs）を JSONL モードで実行する。
/// 例: run_pipeline(["finalize", "job", "--from-layers", "dir", "--jsonl"])
#[tauri::command]
async fn run_pipeline(
    app: AppHandle,
    state: State<'_, PipelineState>,
    args: Vec<String>,
) -> Result<serde_json::Value, String> {
    let root = project_root()?;
    let script = root.join("bin").join("still2rig-psd.mjs");
    if !script.is_file() {
        return Err(format!("CLI スクリプトが見つかりません: {}", script.display()));
    }
    spawn_pipeline(&app, &state, &script, &args).await
}

/// サンプル PSD 生成（desktop-app/scripts/run-sample-pipeline.mjs）を JSONL モードで実行する。
#[tauri::command]
async fn run_sample_pipeline(
    app: AppHandle,
    state: State<'_, PipelineState>,
) -> Result<serde_json::Value, String> {
    let root = project_root()?;
    let script = root
        .join("desktop-app")
        .join("scripts")
        .join("run-sample-pipeline.mjs");
    if !script.is_file() {
        return Err(format!("サンプル生成スクリプトが見つかりません: {}", script.display()));
    }
    spawn_pipeline(&app, &state, &script, &[]).await
}

/// 実行中のパイプラインをキャンセルする（子プロセスを kill して状態を空にする）。
#[tauri::command]
fn cancel_pipeline(state: State<'_, PipelineState>) -> Result<(), String> {
    let mut running = state.running.lock().map_err(|e| e.to_string())?;
    if let Some(child) = running.as_mut() {
        let _ = child.start_kill();
    }
    *running = None;
    Ok(())
}

/// 初回セットアップ用の状態確認。
/// 既存 CLI の doctor（Python / torch / See-through）と、モデル状態（LayerDiff3D / Marigold）を
/// 1つの JSON にまとめて返す。フロントはこれを表示して案内する。
#[tauri::command]
fn setup_status() -> Result<serde_json::Value, String> {
    let parse = |output: &CliOutput| -> serde_json::Value {
        serde_json::from_str(&output.stdout).unwrap_or_else(|_| {
            serde_json::json!({
                "ok": false,
                "error": format!("CLI の出力を解析できませんでした（exit_code={}）", output.exit_code),
            })
        })
    };

    let doctor = run_cli(vec!["doctor".to_string(), "--json".to_string()])?;
    let models = run_cli(vec!["models".to_string(), "status".to_string()])?;
    Ok(serde_json::json!({
        "doctor": parse(&doctor),
        "models": parse(&models),
    }))
}

/// モデル（LayerDiff3D / Marigold）を不足分だけダウンロードする。
/// 進捗は JSONL イベント（pipeline-event）として UI へ送信される。
#[tauri::command]
async fn download_models(
    app: AppHandle,
    state: State<'_, PipelineState>,
) -> Result<serde_json::Value, String> {
    let root = project_root()?;
    let script = root.join("bin").join("still2rig-psd.mjs");
    if !script.is_file() {
        return Err(format!("CLI スクリプトが見つかりません: {}", script.display()));
    }
    let args = vec![
        "models".to_string(),
        "download".to_string(),
        "--jsonl".to_string(),
    ];
    spawn_pipeline(&app, &state, &script, &args).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(PipelineState::default());

    // E2E テスト用プラグイン（@wdio/tauri-service の embedded driver）。
    // `wdio` feature が有効な場合のみ組み込む（release / 通常ビルドには含めない）。
    #[cfg(feature = "wdio")]
    let app = app
        .plugin(tauri_plugin_wdio::init())
        .plugin(tauri_plugin_wdio_webdriver::init());

    app
        // ウィンドウを閉じるときに実行中の子プロセスを止める（取り残し防止）。
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                if let Some(state) = window.try_state::<PipelineState>() {
                    if let Ok(mut running) = state.running.lock() {
                        if let Some(child) = running.as_mut() {
                            let _ = child.start_kill();
                        }
                        *running = None;
                    }
                }
            }
        })
        .setup(|app| {
            // リリースビルドでは、同梱したリソースディレクトリ（JSソース群）を
            // プロジェクトルートとして使う。開発・テストでは設定しない。
            if !cfg!(debug_assertions) {
                if let Ok(dir) = app.path().resource_dir() {
                    // resource_dir() は Windows で `\\?\` プレフィックスを返す場合がある。
                    // Node.js の argv が解釈できないため、除去してから保持する。
                    let text = dir.to_string_lossy();
                    let cleaned = text
                        .strip_prefix(r"\\?\")
                        .unwrap_or(&text)
                        .to_string();
                    let _ = RESOURCE_ROOT.set(PathBuf::from(cleaned));
                }
            }
            // boot-probe（開発・検証用ログ）: リリース版では実行しない。
            // （リリース版は GUI のフロントが自己診断を実行する）
            #[cfg(debug_assertions)]
            {
                match run_cli(vec!["self-test".to_string()]) {
                    Ok(output) => {
                        let first_line = output.stdout.lines().next().unwrap_or("").trim();
                        let first_err = output.stderr.lines().next().unwrap_or("").trim();
                        println!(
                            "[boot-probe] self-test exit_code={} first_line={} first_err={}",
                            output.exit_code, first_line, first_err
                        );
                    }
                    Err(error) => println!("[boot-probe] self-test failed: {error}"),
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            run_cli,
            run_sample,
            run_pipeline,
            run_sample_pipeline,
            cancel_pipeline,
            setup_status,
            download_models
        ])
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

    #[test]
    fn node_cli_emits_jsonl_events_for_finalize() {
        // 既存 CLI の --jsonl モードが、機械向け JSONL イベント（stage / result）を
        // stdout へ出力することを確認する（STEP 2-2 の通信契約）。
        let root = project_root().expect("プロジェクトルートを解決");
        let suffix = unique_suffix();
        let job_id = format!("desktop-jsonl-{suffix}");
        let work = root
            .join(".still2rig-psd")
            .join("desktop-jsonl")
            .join(&suffix);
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
            "--jsonl".to_string(),
        ])
        .expect("finalize に失敗");
        assert_eq!(finalize.exit_code, 0, "stderr: {}", finalize.stderr);

        // stdout が JSONL（stage / result）であることを検証する。
        let lines: Vec<&str> = finalize.stdout.lines().collect();
        assert!(lines.len() >= 4, "JSONL イベントが不足: {}", finalize.stdout);
        for line in &lines {
            let event: serde_json::Value =
                serde_json::from_str(line).expect("JSONL 行であること");
            assert!(event["type"].is_string(), "type フィールドが必要: {line}");
        }
        assert!(
            lines.iter().any(|line| line.contains("\"type\":\"stage\"")),
            "stage イベントが必要: {}",
            finalize.stdout
        );
        assert!(
            lines.iter().any(|line| line.contains("\"type\":\"result\"")),
            "result イベントが必要: {}",
            finalize.stdout
        );

        let _ = fs::remove_dir_all(&work);
        let _ = fs::remove_dir_all(root.join(".still2rig-psd").join("jobs").join(&job_id));
    }

    #[tokio::test]
    async fn pipeline_sink_collects_jsonl_events() {
        // spawn_pipeline_with_sink が JSONL イベントを sink へ渡し、
        // 実行制御（完了・ログ保存）を返すことを検証する（STEP 2-2 の通信契約）。
        let root = project_root().expect("プロジェクトルートを解決");
        let state = PipelineState::default();
        let script = root
            .join("desktop-app")
            .join("scripts")
            .join("run-sample-pipeline.mjs");

        let events = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let events_for_sink = std::sync::Arc::clone(&events);
        let sink: EventSink = Box::new(move |event| {
            events_for_sink
                .lock()
                .expect("イベント収集ロック")
                .push(event);
        });

        let result = spawn_pipeline_with_sink(&state, &script, &[], sink)
            .await
            .expect("パイプラインの実行に失敗");
        assert_eq!(result["exitCode"], 0, "result: {result}");

        let events = events.lock().expect("イベント収集ロック");
        assert!(
            events.iter().any(|event| event["type"] == "stage"),
            "stage イベントが必要: {events:?}"
        );
        assert!(
            events.iter().any(|event| event["type"] == "result"),
            "result イベントが必要: {events:?}"
        );

        // 後始末（テストで生成されたサンプルジョブとログを残さない）
        let _ = fs::remove_dir_all(root.join(".still2rig-psd").join("desktop-sample"));
        let _ = fs::remove_dir_all(root.join(".still2rig-psd").join("desktop-logs"));
        if let Ok(entries) = fs::read_dir(root.join(".still2rig-psd").join("jobs")) {
            for entry in entries.flatten() {
                if entry.file_name().to_string_lossy().starts_with("desktop-sample-") {
                    let _ = fs::remove_dir_all(entry.path());
                }
            }
        }
    }

    #[test]
    fn setup_status_reports_environment_and_models() {
        // 初回セットアップ用の状態確認（doctor + モデル状態）が、
        // Python / 変換エンジン / モデル2種の状態を返すことを確認する（STEP 4）。
        let status = setup_status().expect("setup_status に失敗");
        assert_eq!(status["doctor"]["ok"], true, "doctor が失敗: {status}");
        assert_eq!(status["models"]["ok"], true, "モデル状態が異常: {status}");
        let models = status["models"]["models"].as_array().expect("models 配列");
        assert!(
            models.iter().any(|model| model["id"] == "layerdiff3d"),
            "layerdiff3d が見つからない: {status}"
        );
        assert!(
            models.iter().any(|model| model["id"] == "marigold"),
            "marigold が見つからない: {status}"
        );
    }
}



