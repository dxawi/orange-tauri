// 一个橙子 Tauri 新壳：界面 renderer 复用正式版，数据走 Node sidecar
// （sidecar-bundle/server.js + node.exe，资源目录随包分发）。
// 壳职责：拉起/回收 sidecar、窗口角色（主/浏览/小窗）、小窗全套、
// parse=1 解析页隐藏窗口嗅探、退出收尾。省内存：嗅探窗用完即毁、
// 同时只开一个；小窗是主播放器窗口直接缩小（同一 video 不重拉流），
// 与正式 Electron 版行为对齐。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod mpv;

use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{
    AppHandle, Emitter, EventTarget, LogicalPosition, LogicalSize, Manager, PhysicalPosition,
    RunEvent, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

#[derive(Default)]
struct Sidecar {
    port: Mutex<Option<u16>>,
    child: Mutex<Option<Child>>,
    error: Mutex<Option<String>>,
    stderr_tail: Mutex<Vec<String>>,
    attempts: Mutex<u32>,
    gave_up: AtomicBool,
    spawned_at: Mutex<Option<Instant>>,
}

/// 窗口角色与小窗状态（对齐正式版 windowRoles）。
#[derive(Clone, Copy, PartialEq)]
enum Role {
    Main,
    Browse,
    Mini,
    /// 停播隐藏待复用（永不销毁窗口：销毁 main 或销毁调用者自己
    /// 都会闪退，v0.2.9 真机实测。双窗口只换角色循环复用）。
    Spare,
}

#[derive(Clone)]
struct WinRec {
    role: Role,
    saved_pos: Option<(f64, f64)>, // 变小窗前逻辑位置
    saved_size: Option<(f64, f64)>,
    was_maximized: bool,
    mini_before_fullscreen: Option<((f64, f64), (f64, f64))>,
    programmatic_close: bool,
}

#[derive(Default)]
struct Shell {
    wins: Mutex<HashMap<String, WinRec>>,
    mini_bounds: Mutex<Option<((f64, f64), (f64, f64))>>, // (pos,size) 逻辑像素
    drag: Mutex<Option<(PhysicalPosition<f64>, PhysicalPosition<i32>)>>,
    claim_acked: AtomicBool,
    quit_acks: AtomicU32,
    quitting: AtomicBool,
    sniffing: AtomicBool,
    transitioning: AtomicBool,
}

fn role_of(shell: &Shell, label: &str) -> Role {
    shell
        .wins
        .lock()
        .unwrap()
        .get(label)
        .map(|r| r.role)
        .unwrap_or(Role::Main)
}

fn set_role(shell: &Shell, label: &str, role: Role) {
    let mut wins = shell.wins.lock().unwrap();
    let rec = wins.entry(label.to_string()).or_insert(WinRec {
        role: Role::Main,
        saved_pos: None,
        saved_size: None,
        was_maximized: false,
        mini_before_fullscreen: None,
        programmatic_close: false,
    });
    rec.role = role;
}

fn logical_pos_size(w: &WebviewWindow) -> Option<((f64, f64), (f64, f64))> {
    let scale = w.scale_factor().unwrap_or(1.0);
    let pos = w.outer_position().ok()?;
    let size = w.inner_size().ok()?;
    Some((
        (pos.x as f64 / scale, pos.y as f64 / scale),
        (size.width as f64 / scale, size.height as f64 / scale),
    ))
}

fn mini_bounds_file(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|d| d.join("mini-bounds.json"))
}

fn load_mini_bounds(app: &AppHandle, shell: &Shell) {
    if let Some(file) = mini_bounds_file(app) {
        if let Ok(text) = std::fs::read_to_string(&file) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                let g = |k: &str| v.get(k).and_then(|x| x.as_f64());
                if let (Some(x), Some(y), Some(w), Some(h)) =
                    (g("x"), g("y"), g("width"), g("height"))
                {
                    if w >= 280.0 && h >= 158.0 {
                        *shell.mini_bounds.lock().unwrap() = Some(((x, y), (w, h)));
                    }
                }
            }
        }
    }
}

fn save_mini_bounds(app: &AppHandle, shell: &Shell) {
    let bounds = *shell.mini_bounds.lock().unwrap();
    if let (Some(((x, y), (w, h))), Some(file)) = (bounds, mini_bounds_file(app)) {
        if let Some(dir) = file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(
            file,
            serde_json::json!({"x":x,"y":y,"width":w,"height":h}).to_string(),
        );
    }
}

fn remember_mini(app: &AppHandle, shell: &Shell, w: &WebviewWindow) {
    if w.is_fullscreen().unwrap_or(false) || w.is_minimized().unwrap_or(false) {
        return;
    }
    if let Some(bounds) = logical_pos_size(w) {
        *shell.mini_bounds.lock().unwrap() = Some(bounds);
        save_mini_bounds(app, shell);
    }
}

/// 界面问 sidecar 端口（没起来返回 null，垫片重试）。
#[tauri::command]
fn sidecar_port(state: State<'_, Sidecar>) -> Option<u16> {
    *state.port.lock().unwrap()
}

#[tauri::command]
fn sidecar_status(state: State<'_, Sidecar>) -> serde_json::Value {
    serde_json::json!({
        "port": *state.port.lock().unwrap(),
        "error": state.error.lock().unwrap().clone(),
        "attempts": *state.attempts.lock().unwrap(),
        "gaveUp": state.gave_up.load(Ordering::SeqCst),
        "stderr": state.stderr_tail.lock().unwrap().join("\n"),
    })
}

fn sidecar_log(app: &AppHandle, msg: &str) {
    eprintln!("[sidecar] {msg}");
    if let Ok(dir) = app.path().app_data_dir() {
        let _ = std::fs::create_dir_all(&dir);
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true).append(true).open(dir.join("sidecar.log"))
        {
            let _ = writeln!(f, "{msg}");
        }
    }
}

/// 浏览窗口目标页参数（view/site/q）。注意：不能把查询串拼进
/// WebviewUrl::App 的路径——Tauri 资源协议按路径找文件，
/// "app/index.html?view=home" 找不到文件，窗口白屏（真机已证）。
/// 改为加载干净路径，再用初始化脚本在页面脚本运行前
/// history.replaceState 把查询串写回地址栏，app.js 照常读 location.search。
fn browse_query(target: &serde_json::Value) -> String {
    let mut qs: Vec<String> = Vec::new();
    for key in ["view", "site", "q"] {
        if let Some(v) = target.get(key).and_then(|x| x.as_str()) {
            if !v.is_empty() {
                qs.push(format!("{key}={}", url_encode(v)));
            }
        }
    }
    qs.join("&")
}

fn url_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// 另一个应用窗口（main/browse 二选一，排除嗅探窗与调用者自己）。
fn other_window(app: &AppHandle, caller: &str) -> Option<WebviewWindow> {
    ["main", "browse"]
        .iter()
        .filter(|l| **l != caller)
        .find_map(|l| app.get_webview_window(l))
}

/// 把窗口停播隐藏待复用，绝不销毁（销毁 main/调用者 = 闪退）。
fn park_window(shell: &Shell, w: &WebviewWindow) {
    set_role(shell, w.label(), Role::Spare);
    let _ = w.set_always_on_top(false);
    if w.is_fullscreen().unwrap_or(false) {
        let _ = w.set_fullscreen(false);
    }
    let _ = w.hide();
}

/// 主播放器直接变小窗：先开浏览窗口占原位置，再把当前窗口缩成
/// 置顶小窗（同一 video 继续播）。对齐正式版 becomeDesktopMini。
/// 必须 async：Windows 上在同步命令里建 WebviewWindow 会死锁/
/// 窗口建出来但页面不加载（白屏），嗅探窗同理已是 async。
#[tauri::command]
async fn become_mini(
    app: AppHandle,
    window: WebviewWindow,
    shell: State<'_, Shell>,
    target: serde_json::Value,
) -> Result<bool, String> {
    let label = window.label().to_string();
    if role_of(&shell, &label) == Role::Mini {
        return Ok(true);
    }
    if shell.transitioning.swap(true, Ordering::SeqCst) {
        return Ok(false);
    }
    let result = become_mini_inner(&app, &window, &shell, &target).await;
    shell.transitioning.store(false, Ordering::SeqCst);
    result
}

async fn become_mini_inner(
    app: &AppHandle,
    window: &WebviewWindow,
    shell: &Shell,
    target: &serde_json::Value,
) -> Result<bool, String> {
    let label = window.label().to_string();
    let saved = logical_pos_size(window);
    let was_maximized = window.is_maximized().unwrap_or(false);
    {
        let mut wins = shell.wins.lock().unwrap();
        let rec = wins.entry(label.clone()).or_insert(WinRec {
            role: Role::Main,
            saved_pos: None,
            saved_size: None,
            was_maximized: false,
            mini_before_fullscreen: None,
            programmatic_close: false,
        });
        rec.saved_pos = saved.map(|(p, _)| p);
        rec.saved_size = saved.map(|(_, s)| s);
        rec.was_maximized = was_maximized;
        rec.role = Role::Mini;
    }
    if window.is_fullscreen().unwrap_or(false) {
        let _ = window.set_fullscreen(false);
    }
    if was_maximized {
        let _ = window.unmaximize();
    }
    // 浏览窗口：复用另一个窗口（可能是隐藏待复用的旧小窗），
    // 绝不销毁——接管播放后调用者本身就是 "browse"，旧逻辑
    // destroy("browse") 等于销毁自己，再点小窗必闪退（真机实测）。
    let (bw, bh) = saved.map(|(_, s)| s).unwrap_or((1280.0, 820.0));
    let query = browse_query(target);
    let browse = match other_window(app, &label) {
        Some(w) => {
            let _ = w.set_always_on_top(false);
            let _ = w.set_title("一个橙子");
            let _ = w.set_min_size(Some(LogicalSize::new(960.0, 600.0)));
            let _ = w.set_max_size::<LogicalSize<f64>>(None);
            if w.is_fullscreen().unwrap_or(false) {
                let _ = w.set_fullscreen(false);
            }
            if was_maximized {
                let _ = w.maximize();
            } else {
                let _ = w.unmaximize();
                let _ = w.set_size(LogicalSize::new(bw.max(960.0), bh.max(600.0)));
                if let Some(((x, y), _)) = saved {
                    let _ = w.set_position(LogicalPosition::new(x, y));
                }
            }
            if w.is_minimized().unwrap_or(false) {
                let _ = w.unminimize();
            }
            // 重载到目标页，清掉旧小窗/播放 UI 状态
            let nav = if query.is_empty() {
                "location.href = location.pathname;".to_string()
            } else {
                format!("location.href = location.pathname + '?{query}';")
            };
            let _ = w.eval(&nav);
            let _ = w.show();
            w
        }
        None => {
            let new_label = if label == "browse" { "main" } else { "browse" };
            let init_script = if query.is_empty() {
                String::new()
            } else {
                format!(
                    "try {{ history.replaceState(null, '', location.pathname + '?{query}'); }} catch (e) {{}}"
                )
            };
            let mut builder = WebviewWindowBuilder::new(
                app,
                new_label,
                WebviewUrl::App("app/index.html".into()),
            )
            .initialization_script(&init_script)
            .title("一个橙子")
            .inner_size(bw.max(960.0), bh.max(600.0))
            .min_inner_size(960.0, 600.0)
            .decorations(false)
            .resizable(true);
            if let Some(((x, y), _)) = saved {
                builder = builder.position(x, y);
            }
            let w = builder.build().map_err(|e| e.to_string())?;
            if was_maximized {
                let _ = w.maximize();
            }
            w
        }
    };
    set_role(shell, browse.label(), Role::Browse);
    // 当前窗口缩成小窗
    let _ = window.set_title("一个橙子小窗");
    let _ = window.set_min_size(Some(LogicalSize::new(280.0, 158.0)));
    let _ = window.set_max_size::<LogicalSize<f64>>(None);
    let bounds = *shell.mini_bounds.lock().unwrap();
    let ((mx, my), (mw, mh)) = match bounds {
        Some(b) => b,
        None => {
            // 默认右下角 440x248（工作区内）
            let (mut x, mut y) = (100.0, 100.0);
            if let Ok(Some(monitor)) = window.current_monitor() {
                let scale = monitor.scale_factor();
                let area = monitor.work_area();
                x = (area.position.x as f64 + area.size.width as f64) / scale - 440.0 - 24.0;
                y = (area.position.y as f64 + area.size.height as f64) / scale - 248.0 - 24.0;
            }
            ((x, y), (440.0, 248.0))
        }
    };
    let _ = window.set_size(LogicalSize::new(mw, mh));
    let _ = window.set_position(LogicalPosition::new(mx, my));
    let _ = window.set_always_on_top(true);
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }
    let _ = window.show();
    let _ = browse.set_focus();
    Ok(true)
}

/// 小窗返回：关浏览窗口，播放窗口恢复原大小/位置/最大化。
#[tauri::command]
fn return_from_mini(
    app: AppHandle,
    window: WebviewWindow,
    shell: State<'_, Shell>,
) -> Result<bool, String> {
    let label = window.label().to_string();
    if role_of(&shell, &label) != Role::Mini {
        return Ok(false);
    }
    remember_mini(&app, &shell, &window);
    if let Some(other) = other_window(&app, &label) {
        park_window(&shell, &other);
    }
    let (saved_pos, saved_size, was_maximized) = {
        let mut wins = shell.wins.lock().unwrap();
        match wins.get_mut(&label) {
            Some(rec) => {
                rec.role = Role::Main;
                rec.mini_before_fullscreen = None;
                (rec.saved_pos, rec.saved_size, rec.was_maximized)
            }
            None => (None, None, false),
        }
    };
    if window.is_fullscreen().unwrap_or(false) {
        let _ = window.set_fullscreen(false);
    }
    let _ = window.set_always_on_top(false);
    let _ = window.set_title("一个橙子");
    let _ = window.set_min_size(Some(LogicalSize::new(960.0, 600.0)));
    let _ = window.set_max_size::<LogicalSize<f64>>(None);
    if let Some((w, h)) = saved_size {
        let _ = window.set_size(LogicalSize::new(w.max(960.0), h.max(600.0)));
    }
    if let Some((x, y)) = saved_pos {
        let _ = window.set_position(LogicalPosition::new(x, y));
    }
    if was_maximized {
        let _ = window.maximize();
    }
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }
    let _ = window.show();
    let _ = window.set_focus();
    Ok(true)
}

#[tauri::command]
fn close_mini_self(
    app: AppHandle,
    window: WebviewWindow,
    shell: State<'_, Shell>,
) -> Result<bool, String> {
    // 只隐藏小窗自己待复用，浏览窗口保留；销毁窗口会闪退
    if role_of(&shell, window.label()) == Role::Mini {
        if other_window(&app, window.label()).is_some() {
            park_window(&shell, &window);
        } else {
            quit_whole_app(&app);
        }
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
fn minimize_mini(window: WebviewWindow) -> Result<bool, String> {
    window.minimize().map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
fn fullscreen_mini(
    window: WebviewWindow,
    shell: State<'_, Shell>,
) -> Result<bool, String> {
    let label = window.label().to_string();
    if window.is_fullscreen().unwrap_or(false) {
        let _ = window.set_fullscreen(false);
        // 退出全屏恢复小窗大小位置
        let bounds = {
            let mut wins = shell.wins.lock().unwrap();
            wins.get_mut(&label)
                .and_then(|r| r.mini_before_fullscreen.take())
        };
        if let Some(((x, y), (w, h))) = bounds {
            let _ = window.set_size(LogicalSize::new(w, h));
            let _ = window.set_position(LogicalPosition::new(x, y));
        }
        let _ = window.set_always_on_top(true);
    } else {
        if let Some(bounds) = logical_pos_size(&window) {
            if let Some(rec) = shell.wins.lock().unwrap().get_mut(&label) {
                rec.mini_before_fullscreen = Some(bounds);
            }
        }
        let _ = window.set_max_size::<LogicalSize<f64>>(None);
        window.set_fullscreen(true).map_err(|e| e.to_string())?;
    }
    Ok(true)
}

/// 主窗口全屏（Gong 2027-01-01 v1.0.4 真机：DOM 全屏下顶部/底部
/// 控制条始终不显示）。不再用 WebView2 的元素全屏（requestFullscreen
/// 进 top layer 后条的显隐/鼠标事件在真机对不上），改壳窗口全屏 +
/// 前端 CSS 把播放器铺满窗口，控制条回到正常 DOM 渲染层。
#[tauri::command]
fn set_window_fullscreen(window: WebviewWindow, on: bool) -> Result<bool, String> {
    if on {
        let _ = window.set_max_size::<LogicalSize<f64>>(None);
    }
    window.set_fullscreen(on).map_err(|e| e.to_string())?;
    Ok(window.is_fullscreen().unwrap_or(on))
}

#[tauri::command]
fn exit_fullscreen_mini(
    window: WebviewWindow,
    shell: State<'_, Shell>,
) -> Result<bool, String> {
    if window.is_fullscreen().unwrap_or(false) {
        return fullscreen_mini(window, shell);
    }
    Ok(true)
}

/// 小窗拖动：渲染层只发信号，壳用光标物理坐标算位移、尺寸钉死，
/// 防 Windows 显示缩放单位误差把小窗越拖越大（正式版同理）。
#[tauri::command]
fn drag_mini_start(
    app: AppHandle,
    window: WebviewWindow,
    shell: State<'_, Shell>,
) -> Result<bool, String> {
    if role_of(&shell, window.label()) != Role::Mini
        || window.is_fullscreen().unwrap_or(false)
    {
        return Ok(false);
    }
    let cursor = app.cursor_position().map_err(|e| e.to_string())?;
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    *shell.drag.lock().unwrap() = Some((cursor, pos));
    Ok(true)
}

#[tauri::command]
fn drag_mini_move(
    app: AppHandle,
    window: WebviewWindow,
    shell: State<'_, Shell>,
) -> Result<bool, String> {
    let drag = *shell.drag.lock().unwrap();
    if let Some((start_cursor, start_pos)) = drag {
        let cursor = app.cursor_position().map_err(|e| e.to_string())?;
        let x = start_pos.x + (cursor.x - start_cursor.x).round() as i32;
        let y = start_pos.y + (cursor.y - start_cursor.y).round() as i32;
        let _ = window.set_position(PhysicalPosition::new(x, y));
    }
    Ok(true)
}

#[tauri::command]
fn drag_mini_end(
    app: AppHandle,
    window: WebviewWindow,
    shell: State<'_, Shell>,
) -> Result<bool, String> {
    *shell.drag.lock().unwrap() = None;
    if role_of(&shell, window.label()) == Role::Mini {
        remember_mini(&app, &shell, &window);
    }
    Ok(true)
}

/// 浏览窗口点新集：先让小窗停播并关掉，再在本窗口播，不双声。
#[tauri::command]
async fn claim_playback(
    app: AppHandle,
    window: WebviewWindow,
    shell: State<'_, Shell>,
) -> Result<bool, String> {
    let caller = window.label().to_string();
    let minis: Vec<String> = shell
        .wins
        .lock()
        .unwrap()
        .iter()
        .filter(|(label, rec)| rec.role == Role::Mini && *label != &caller)
        .map(|(label, _)| label.clone())
        .collect();
    for label in minis {
        shell.claim_acked.store(false, Ordering::SeqCst);
        let _ = app.emit_to(EventTarget::webview_window(&label), "stop-for-claim", ());
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline && !shell.claim_acked.load(Ordering::SeqCst) {
            tokio_sleep(50).await;
        }
        // 隐藏待复用，绝不关闭：小窗多半是 "main"，关掉它
        // 整个 App 跟着闪退（v0.2.9 真机：小窗下点新片播放闪退）
        if let Some(w) = app.get_webview_window(&label) {
            park_window(&shell, &w);
        }
    }
    Ok(true)
}

async fn tokio_sleep(ms: u64) {
    // 无 tokio 依赖：用 std 线程睡在 async 命令里会占线程池一小会，
    // claim/quit 都是低频操作，可接受；换成 future 让出更干净但需引依赖。
    std::thread::sleep(Duration::from_millis(ms));
}

#[tauri::command]
fn claim_ack(shell: State<'_, Shell>) -> bool {
    shell.claim_acked.store(true, Ordering::SeqCst);
    true
}

#[tauri::command]
fn quit_ack(shell: State<'_, Shell>) -> bool {
    shell.quit_acks.fetch_add(1, Ordering::SeqCst);
    true
}

/// 杀 sidecar 整个进程树（node+蜘蛛/转码子进程），不留孤儿。
fn kill_sidecar_tree(app: &AppHandle) {
    let child = {
        let state = app.state::<Sidecar>();
        let taken = state.child.lock().unwrap().take();
        taken
    };
    if let Some(mut child) = child {
        drop(child.stdin.take());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let _ = Command::new("taskkill")
                .args(["/T", "/F", "/PID", &child.id().to_string()])
                .creation_flags(0x0800_0000)
                .output();
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// 关主/浏览窗口 = 立刻退出整个 App（2027-01-01 真机：关不掉要
/// 任务管理器）。通知各窗口存进度停播，最多等 600ms，超时直接
/// 杀进程树+硬退出，不被窗口/事件拦截卡住；第二次点关闭立刻硬退。
fn quit_whole_app(app: &AppHandle) {
    let shell = app.state::<Shell>();
    if shell.quitting.swap(true, Ordering::SeqCst) {
        kill_sidecar_tree(app);
        std::process::exit(0);
    }
    shell.quit_acks.store(0, Ordering::SeqCst);
    let count = app.webview_windows().len() as u32;
    let _ = app.emit("prepare-quit", ());
    let handle = app.clone();
    std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_millis(600);
        while Instant::now() < deadline {
            let shell = handle.state::<Shell>();
            if shell.quit_acks.load(Ordering::SeqCst) >= count {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        kill_sidecar_tree(&handle);
        std::process::exit(0);
    });
}

/// 窗口控制（界面自绘按钮，只作用于自己窗口）：close 走全退逻辑。
#[tauri::command]
fn window_control(
    app: AppHandle,
    window: WebviewWindow,
    shell: State<'_, Shell>,
    action: String,
) -> Result<bool, String> {
    match action.as_str() {
        "minimize" => window.minimize(),
        "maximize" => {
            if window.is_maximized().unwrap_or(false) {
                window.unmaximize()
            } else {
                window.maximize()
            }
        }
        "close" => {
            if role_of(&shell, window.label()) == Role::Mini
                && other_window(&app, window.label()).is_some()
            {
                park_window(&shell, &window);
                Ok(())
            } else {
                quit_whole_app(&app);
                Ok(())
            }
        }
        _ => return Err(format!("unknown action {action}")),
    }
    .map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
fn minimize_window(window: WebviewWindow) -> Result<bool, String> {
    window.minimize().map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
fn restore_window(window: WebviewWindow) -> Result<bool, String> {
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }
    let _ = window.show();
    let _ = window.set_focus();
    Ok(true)
}

#[tauri::command]
fn open_external(url: String) -> Result<bool, String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("只打开 http/https 链接".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        Command::new("cmd")
            .args(["/C", "start", "", &url])
            .creation_flags(0x0800_0000)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(windows))]
    {
        Command::new("xdg-open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(true)
}

/// parse=1 解析页真加载嗅探：隐藏窗口加载播放页，注入脚本钩
/// fetch/XHR/video 与资源列表，发现 m3u8/mp4/flv 写进 document.title，
/// 壳轮询标题拿到直链后立刻毁窗。同时只开一个（省内存），15 秒超时。
#[tauri::command]
async fn sniff_parse(
    app: AppHandle,
    shell: State<'_, Shell>,
    url: String,
    user_agent: Option<String>,
) -> Result<String, String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Ok(String::new());
    }
    if shell.sniffing.swap(true, Ordering::SeqCst) {
        return Ok(String::new()); // 已有嗅探在跑，不叠开窗口吃内存
    }
    let result = sniff_parse_inner(&app, &url, user_agent.as_deref()).await;
    shell.sniffing.store(false, Ordering::SeqCst);
    result
}

const SNIFF_SCRIPT: &str = r#"
(function () {
  if (window.__orangeSniff) return;
  window.__orangeSniff = true;
  var found = '';
  function hit(u) {
    if (found || !u) return;
    try { u = new URL(u, location.href).href; } catch (e) { return; }
    var low = u.toLowerCase();
    if ((low.indexOf('.m3u8') >= 0 || low.indexOf('.mp4') >= 0 || low.indexOf('.flv') >= 0)
        && !/google|baidu|doubleclick|analytics/.test(low)) {
      found = u;
      document.title = 'ORANGE_SNIFF:' + u;
    }
  }
  function scan() {
    try {
      var v = document.querySelector('video');
      if (v) hit(v.currentSrc || v.src);
      document.querySelectorAll('source').forEach(function (s) { hit(s.src); });
      performance.getEntriesByType('resource').forEach(function (r) { hit(r.name); });
    } catch (e) {}
  }
  try {
    var of = window.fetch;
    window.fetch = function () {
      try { hit(typeof arguments[0] === 'string' ? arguments[0] : arguments[0].url); } catch (e) {}
      return of.apply(this, arguments);
    };
    var oo = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (m, u) { hit(u); return oo.apply(this, arguments); };
  } catch (e) {}
  setInterval(scan, 500);
  document.addEventListener('DOMContentLoaded', scan);
})();
"#;

async fn sniff_parse_inner(
    app: &AppHandle,
    url: &str,
    user_agent: Option<&str>,
) -> Result<String, String> {
    if let Some(old) = app.get_webview_window("sniff") {
        let _ = old.destroy();
    }
    let parsed = tauri::Url::parse(url).map_err(|e| e.to_string())?;
    let mut builder = WebviewWindowBuilder::new(app, "sniff", WebviewUrl::External(parsed))
        .title("嗅探")
        .inner_size(960.0, 540.0)
        .visible(false)
        .skip_taskbar(true)
        .decorations(false)
        .initialization_script(SNIFF_SCRIPT);
    if let Some(ua) = user_agent {
        if !ua.is_empty() {
            builder = builder.user_agent(ua);
        }
    }
    let win = builder.build().map_err(|e| e.to_string())?;
    let deadline = Instant::now() + Duration::from_secs(15);
    let mut found = String::new();
    while Instant::now() < deadline {
        tokio_sleep(300).await;
        if let Ok(title) = win.title() {
            if let Some(u) = title.strip_prefix("ORANGE_SNIFF:") {
                found = u.to_string();
                break;
            }
        }
        // 页面可能后加载脚本，定期补注入扫描（幂等）
        let _ = win.eval(SNIFF_SCRIPT);
    }
    let _ = win.destroy();
    Ok(found)
}

/// 找 sidecar bundle：打包后在资源目录 sidecar-bundle/；
/// 开发期在仓库 tauri-spike/sidecar-bundle/（相对 exe 往上找）。
fn find_bundle(app: &AppHandle) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(res) = app.path().resource_dir() {
        candidates.push(res.join("sidecar-bundle"));
        candidates.push(res.join("resources").join("sidecar-bundle"));
        candidates.push(res.clone());
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("resources").join("sidecar-bundle"));
        }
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

/// Tauri resource_dir 在 Windows 返回 \\?\C:\... verbatim 路径。
/// Node 解析入口脚本时对这种路径逐段 realpath，第一段 'C:' 做
/// lstat 直接 EISDIR 退出（真机 v0.2.3 实测）。传给 node 的路径
/// 一律剥掉 \\?\ 前缀（UNC 的 \\?\UNC\ 还原成 \\）。
fn strip_verbatim(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        p
    }
}

fn spawn_sidecar(app: &AppHandle, attempt: u32) {
    let Some(bundle) = find_bundle(app).map(strip_verbatim) else {
        let msg = "未找到 sidecar-bundle：免安装版要先把压缩包完整解压再运行，不能在压缩包里直接双击；或改用安装包".to_string();
        sidecar_log(app, &msg);
        let state = app.state::<Sidecar>();
        *state.error.lock().unwrap() = Some(msg);
        state.gave_up.store(true, Ordering::SeqCst);
        return;
    };
    sidecar_log(app, &format!("bundle={}", bundle.display()));
    let bundled_node = bundle.join(if cfg!(windows) { "node.exe" } else { "node" });
    let node = if bundled_node.exists() {
        bundled_node
    } else {
        PathBuf::from("node")
    };
    let user_data = strip_verbatim(
        app.path()
            .app_data_dir()
            .unwrap_or_else(|_| bundle.join(".orange-data")),
    );
    let _ = std::fs::create_dir_all(&user_data);

    // 清掉旧端口文件，避免读到上次运行的残留端口
    let _ = std::fs::remove_file(user_data.join("sidecar-port.txt"));
    {
        let state = app.state::<Sidecar>();
        *state.attempts.lock().unwrap() = attempt;
        *state.spawned_at.lock().unwrap() = Some(Instant::now());
        state.stderr_tail.lock().unwrap().clear();
    }
    // 预检：先单独跑 node --version。node 本体跑不起来（杀软隔离/
    // 缺运行库/文件损坏）立刻透传真实原因，不再盲重试五轮。
    if attempt == 1 {
        let mut probe = Command::new(&node);
        probe.arg("--version").stdin(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            probe.creation_flags(0x0800_0000);
        }
        match probe.output() {
            Ok(out) if out.status.success() => {
                sidecar_log(app, &format!(
                    "node ok {}", String::from_utf8_lossy(&out.stdout).trim()));
            }
            Ok(out) => {
                let msg = format!(
                    "node.exe 跑不起来（退出码 {}）：{}{}",
                    out.status,
                    String::from_utf8_lossy(&out.stderr).trim(),
                    String::from_utf8_lossy(&out.stdout).trim());
                sidecar_log(app, &msg);
                let state = app.state::<Sidecar>();
                *state.error.lock().unwrap() =
                    Some(format!("{msg}。多半是杀软拦截或隔离了 node.exe，把安装目录加白名单再试"));
                state.gave_up.store(true, Ordering::SeqCst);
                return;
            }
            Err(e) => {
                let msg = format!("node.exe 启动被系统拒绝：{e}（{}）", node.display());
                sidecar_log(app, &msg);
                let state = app.state::<Sidecar>();
                *state.error.lock().unwrap() =
                    Some(format!("{msg}。多半是杀软拦截，把安装目录加白名单再试"));
                state.gave_up.store(true, Ordering::SeqCst);
                return;
            }
        }
    }
    // 策略轮换：真机上 node 曾无声不起来，逐轮排除变量——
    // 1 常规(stdin监听+堆上限+无窗口)；2 去 stdin 监听；
    // 3 再去 NODE_OPTIONS 且工作目录换数据目录(安装目录可能只读)；
    // 4 再不用 CREATE_NO_WINDOW(个别杀软对无窗口子进程更敏感)。
    let mut cmd = Command::new(&node);
    cmd.arg(bundle.join("server.js"))
        .current_dir(if attempt >= 3 { &user_data } else { &bundle })
        .env("ORANGE_USER_DATA", &user_data)
        .env("ORANGE_VERSION", env!("CARGO_PKG_VERSION"))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if attempt < 3 {
        cmd.env("NODE_OPTIONS", "--max-old-space-size=256");
    }
    if attempt == 1 {
        cmd.env("ORANGE_SIDECAR_STDIN_WATCH", "1")
            .stdin(Stdio::piped());
    } else {
        cmd.stdin(Stdio::null());
    }
    #[cfg(windows)]
    {
        if attempt < 4 {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW，不弹黑框
        }
    }
    sidecar_log(app, &format!("spawn attempt={attempt} {} {}", node.display(), bundle.join("server.js").display()));
    match cmd.spawn() {
        Ok(mut child) => {
            if let Some(stderr) = child.stderr.take() {
                let handle = app.clone();
                std::thread::spawn(move || {
                    for line in BufReader::new(stderr).lines() {
                        let Ok(line) = line else { break };
                        {
                            let state = handle.state::<Sidecar>();
                            let mut tail = state.stderr_tail.lock().unwrap();
                            tail.push(line.clone());
                            while tail.len() > 20 { tail.remove(0); }
                        }
                        sidecar_log(&handle, &format!("stderr: {line}"));
                    }
                });
            }
            if let Some(stdout) = child.stdout.take() {
                let handle = app.clone();
                std::thread::spawn(move || {
                    for line in BufReader::new(stdout).lines() {
                        let Ok(line) = line else { break };
                        if let Some(p) = line.strip_prefix("ORANGE_SIDECAR_PORT=") {
                            if let Ok(port) = p.trim().parse::<u16>() {
                                let state = handle.state::<Sidecar>();
                                *state.port.lock().unwrap() = Some(port);
                                *state.error.lock().unwrap() = None;
                                if let Ok(dir) = handle.path().app_data_dir() {
                                    let _ = std::fs::create_dir_all(&dir);
                                    let _ = std::fs::write(dir.join("sidecar-port.txt"), port.to_string());
                                }
                                sidecar_log(&handle, &format!("port {port}"));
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
        Err(e) => {
            let msg = format!("sidecar 启动失败: {e}（node={}）", node.display());
            sidecar_log(app, &msg);
            *app.state::<Sidecar>().error.lock().unwrap() = Some(msg);
        }
    }
}

fn main() {
    let app = tauri::Builder::default()
        .manage(Sidecar::default())
        .manage(Shell::default())
        .manage(mpv::MpvState::default())
        .setup(|app| {
            let shell = app.state::<Shell>();
            load_mini_bounds(app.handle(), &shell);
            set_role(&shell, "main", Role::Main);
            spawn_sidecar(app.handle(), 1);
            // 看门狗：轮询端口文件+TCP 健康检查（不只靠 stdout 一行，
            // stdout 管道被吞/缓冲时也能发现）；子进程早退或 25 秒没起来
            // 就换策略重试，最多 4 次，失败原因（含 stderr 尾巴）透传界面。
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let mut attempt: u32 = 1;
                loop {
                    std::thread::sleep(Duration::from_millis(500));
                    let state = handle.state::<Sidecar>();
                    if state.port.lock().unwrap().is_some() { return; }
                    if state.gave_up.load(Ordering::SeqCst) { return; }
                    // 端口文件通道
                    if let Ok(dir) = handle.path().app_data_dir() {
                        if let Ok(text) = std::fs::read_to_string(dir.join("sidecar-port.txt")) {
                            if let Ok(port) = text.trim().parse::<u16>() {
                                use std::net::TcpStream;
                                let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
                                if TcpStream::connect_timeout(&addr, Duration::from_millis(800)).is_ok() {
                                    *state.port.lock().unwrap() = Some(port);
                                    *state.error.lock().unwrap() = None;
                                    sidecar_log(&handle, &format!("port {port} (port-file)"));
                                    return;
                                }
                            }
                        }
                    }
                    let (exit_status, alive_secs) = {
                        let mut guard = state.child.lock().unwrap();
                        let st = match guard.as_mut() {
                            Some(c) => match c.try_wait() {
                                Ok(Some(s)) => Some(s.to_string()),
                                _ => None,
                            },
                            None => Some("no child".to_string()),
                        };
                        let secs = state.spawned_at.lock().unwrap()
                            .map(|t| t.elapsed().as_secs()).unwrap_or(0);
                        (st, secs)
                    };
                    let hung = exit_status.is_none() && alive_secs >= 12;
                    if exit_status.is_none() && !hung { continue; }
                    let tail = state.stderr_tail.lock().unwrap().join(" | ");
                    let reason = if hung {
                        format!("sidecar 12秒没起来（第{attempt}次）{}", if tail.is_empty() { String::new() } else { format!("：{tail}") })
                    } else {
                        format!("sidecar 已退出（第{attempt}次，{}）{}", exit_status.unwrap_or_default(),
                            if tail.is_empty() { "，无错误输出，可能是杀软拦截了 node.exe".to_string() } else { format!("：{tail}") })
                    };
                    let mut reason = reason;
                    if let Ok(dir) = handle.path().app_data_dir() {
                        if let Ok(err_text) = std::fs::read_to_string(dir.join("sidecar-error.txt")) {
                            let tail: String = err_text.chars().rev().take(400).collect::<String>()
                                .chars().rev().collect();
                            if !tail.trim().is_empty() {
                                reason = format!("{reason}；sidecar 报错：{}", tail.trim());
                            }
                        }
                    }
                    sidecar_log(&handle, &reason);
                    *state.error.lock().unwrap() = Some(reason);
                    if hung {
                        if let Some(mut c) = state.child.lock().unwrap().take() {
                            let _ = c.kill();
                        }
                    }
                    if attempt >= 4 {
                        state.gave_up.store(true, Ordering::SeqCst);
                        return;
                    }
                    attempt += 1;
                    std::thread::sleep(Duration::from_secs(2));
                    spawn_sidecar(&handle, attempt);
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            let app = window.app_handle();
            let shell = app.state::<Shell>();
            let label = window.label().to_string();
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    let (role, programmatic) = shell
                        .wins
                        .lock()
                        .unwrap()
                        .get(&label)
                        .map(|r| (r.role, r.programmatic_close))
                        .unwrap_or((Role::Main, false));
                    if role == Role::Mini || role == Role::Spare {
                        // 小窗被 Alt+F4 等关掉 = 隐藏待复用，销毁会闪退
                        api.prevent_close();
                        if let Some(w) = app.get_webview_window(&label) {
                            let _ = app.emit_to(
                                EventTarget::webview_window(&label),
                                "stop-for-claim",
                                (),
                            );
                            park_window(&shell, &w);
                        }
                    } else if !programmatic
                        && !shell.quitting.load(Ordering::SeqCst)
                    {
                        api.prevent_close();
                        quit_whole_app(&app);
                    }
                }
                WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                    if role_of(&shell, &label) == Role::Mini {
                        if let Some(w) = app.get_webview_window(&label) {
                            remember_mini(&app, &shell, &w);
                        }
                    }
                    let _ = app.emit_to(
                        EventTarget::webview_window(&label),
                        "window-maximized",
                        window.is_maximized().unwrap_or(false),
                    );
                }
                WindowEvent::Destroyed => {
                    shell.wins.lock().unwrap().remove(&label);
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            sidecar_port,
            sidecar_status,
            become_mini,
            return_from_mini,
            close_mini_self,
            minimize_mini,
            fullscreen_mini,
            exit_fullscreen_mini,
            set_window_fullscreen,
            drag_mini_start,
            drag_mini_move,
            drag_mini_end,
            claim_playback,
            claim_ack,
            quit_ack,
            window_control,
            minimize_window,
            restore_window,
            open_external,
            sniff_parse,
            mpv::mpv_load,
            mpv::mpv_set_rect,
            mpv::mpv_pause,
            mpv::mpv_seek,
            mpv::mpv_set_volume,
            mpv::mpv_set_speed,
            mpv::mpv_stop,
            mpv::mpv_status
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri spike");
    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            kill_sidecar_tree(app_handle);
        }
    });
}
