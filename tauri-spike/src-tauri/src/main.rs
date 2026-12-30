// 一个橙子 Tauri 新壳：界面 renderer 复用正式版，数据走 Node sidecar
// （sidecar-bundle/server.js + node.exe，资源目录随包分发）。
// 壳职责：拉起/回收 sidecar、窗口控制、小窗原型。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder};

#[derive(Default)]
struct Sidecar {
    port: Mutex<Option<u16>>,
    child: Mutex<Option<Child>>,
}

/// 界面问 sidecar 端口（没起来返回 null，垫片重试）。
#[tauri::command]
fn sidecar_port(state: State<'_, Sidecar>) -> Option<u16> {
    *state.port.lock().unwrap()
}

/// 开小窗原型：无边框、置顶、可拖动（前端 data-tauri-drag-region），
/// 加载 HLS 测试页。已开则聚焦。（小窗全套对齐阶段再补）
#[tauri::command]
fn open_mini(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("mini") {
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    WebviewWindowBuilder::new(&app, "mini", WebviewUrl::App("spike.html".into()))
        .title("小窗原型")
        .inner_size(480.0, 300.0)
        .min_inner_size(320.0, 200.0)
        .decorations(false)
        .always_on_top(true)
        .resizable(true)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// 窗口控制（renderer 顶栏自绘按钮走这里）：minimize/maximize/close。
#[tauri::command]
fn window_control(app: AppHandle, action: String) -> Result<(), String> {
    let w = app
        .get_webview_window("main")
        .ok_or_else(|| "no main window".to_string())?;
    match action.as_str() {
        "minimize" => w.minimize(),
        "maximize" => {
            if w.is_maximized().unwrap_or(false) {
                w.unmaximize()
            } else {
                w.maximize()
            }
        }
        "close" => w.close(),
        _ => return Err(format!("unknown action {action}")),
    }
    .map_err(|e| e.to_string())
}

/// 找 sidecar bundle：打包后在资源目录 sidecar-bundle/；
/// 开发期在仓库 tauri-spike/sidecar-bundle/（相对 exe 往上找）。
fn find_bundle(app: &AppHandle) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(res) = app.path().resource_dir() {
        candidates.push(res.join("sidecar-bundle"));
        candidates.push(res.clone());
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut dir = exe.parent().map(|p| p.to_path_buf());
        for _ in 0..6 {
            if let Some(d) = dir {
                candidates.push(d.join("sidecar-bundle"));
                dir = d.parent().map(|p| p.to_path_buf());
            }
        }
    }
    candidates
        .into_iter()
        .find(|p| p.join("server.js").exists())
}

fn spawn_sidecar(app: &AppHandle) {
    let Some(bundle) = find_bundle(app) else {
        eprintln!("[sidecar] bundle not found");
        return;
    };
    // node：bundle 自带 node.exe 优先，开发机回退系统 node
    let bundled_node = bundle.join(if cfg!(windows) { "node.exe" } else { "node" });
    let node = if bundled_node.exists() {
        bundled_node
    } else {
        PathBuf::from("node")
    };
    let user_data = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| bundle.join(".orange-data"));
    let _ = std::fs::create_dir_all(&user_data);

    let mut cmd = Command::new(&node);
    cmd.arg(bundle.join("server.js"))
        .current_dir(&bundle)
        .env("ORANGE_USER_DATA", &user_data)
        // 内存封顶：sidecar 堆上限 256MB，防缓存/蜘蛛把内存吃爆
        .env("NODE_OPTIONS", "--max-old-space-size=256")
        .env("ORANGE_SIDECAR_STDIN_WATCH", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW，不弹黑框
    }
    match cmd.spawn() {
        Ok(mut child) => {
            if let Some(stdout) = child.stdout.take() {
                let handle = app.clone();
                std::thread::spawn(move || {
                    for line in BufReader::new(stdout).lines() {
                        let Ok(line) = line else { break };
                        if let Some(p) = line.strip_prefix("ORANGE_SIDECAR_PORT=") {
                            if let Ok(port) = p.trim().parse::<u16>() {
                                let state = handle.state::<Sidecar>();
                                *state.port.lock().unwrap() = Some(port);
                                println!("[sidecar] port {port}");
                            }
                        } else {
                            println!("[sidecar] {line}");
                        }
                    }
                });
            }
            let state = app.state::<Sidecar>();
            *state.child.lock().unwrap() = Some(child);
        }
        Err(e) => eprintln!("[sidecar] spawn failed: {e}"),
    }
}

fn main() {
    let app = tauri::Builder::default()
        .manage(Sidecar::default())
        .setup(|app| {
            spawn_sidecar(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_mini,
            window_control,
            sidecar_port
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri spike");
    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            // 关 stdin 让 sidecar 自己收尾（存 store/停转码/回收蜘蛛），
            // 再兜底 kill，不留孤儿进程占内存
            let child = {
                let state = app_handle.state::<Sidecar>();
                let taken = state.child.lock().unwrap().take();
                taken
            };
            if let Some(mut child) = child {
                drop(child.stdin.take());
                std::thread::sleep(std::time::Duration::from_millis(300));
                let _ = child.kill();
            }
        }
    });
}
