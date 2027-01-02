// 原版界面 + 原生 libmpv 播放器（混合版原型）。
// 关键约束 airspace：WebView2 与 mpv 子窗口都是 HWND，mpv 画面层
// 必然盖住同矩形内的 HTML。方案：mpv 子窗口只占播放区中间画面带，
// 原版顶部倍速条/底部控制条留在画面上下黑条里（HTML，不被盖、可点）；
// 全屏选集面板打开时前端收缩 mpv 矩形让出右侧。画面区点击/双击/移动
// 由子窗口过程转发为 Tauri 事件给前端（暂停/全屏/唤醒控制条）。
#![cfg(windows)]

use std::collections::HashMap;
use std::ffi::{c_char, c_int, c_void, CString};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, EventTarget, Manager, WebviewWindow};

// ---------- Win32 FFI（免加依赖） ----------
type Hwnd = *mut c_void;
#[link(name = "user32")]
extern "system" {
    fn RegisterClassW(wc: *const WndClassW) -> u16;
    fn CreateWindowExW(
        ex: u32, class: *const u16, title: *const u16, style: u32,
        x: i32, y: i32, w: i32, h: i32, parent: Hwnd, menu: Hwnd,
        inst: Hwnd, param: *mut c_void,
    ) -> Hwnd;
    fn DefWindowProcW(hwnd: Hwnd, msg: u32, w: usize, l: isize) -> isize;
    fn SetWindowPos(hwnd: Hwnd, after: Hwnd, x: i32, y: i32, w: i32, h: i32, flags: u32) -> i32;
    fn ShowWindow(hwnd: Hwnd, cmd: i32) -> i32;
    fn SetParent(child: Hwnd, parent: Hwnd) -> Hwnd;
    fn GetModuleHandleW(name: *const u16) -> Hwnd;
}
#[link(name = "kernel32")]
extern "system" {
    fn LoadLibraryW(name: *const u16) -> Hwnd;
    fn GetProcAddress(module: Hwnd, name: *const c_char) -> *mut c_void;
    fn GetCurrentProcess() -> Hwnd;
    fn GetProcessTimes(h: Hwnd, c: *mut u64, e: *mut u64, k: *mut u64, u: *mut u64) -> i32;
    fn GetSystemInfo(info: *mut SystemInfo);
}
#[link(name = "psapi")]
extern "system" {
    fn GetProcessMemoryInfo(h: Hwnd, counters: *mut ProcessMemoryCounters, cb: u32) -> i32;
}
#[repr(C)]
struct SystemInfo { _a: [u32; 4], _b: [usize; 3], num_processors: u32, _c: [u32; 3] }
#[repr(C)]
#[derive(Default)]
struct ProcessMemoryCounters {
    cb: u32, page_faults: u32, peak_working_set: usize, working_set: usize,
    quota_peak_paged: usize, quota_paged: usize, quota_peak_nonpaged: usize,
    quota_nonpaged: usize, pagefile: usize, peak_pagefile: usize,
}
fn process_cpu_mem() -> (u64, usize, u32) {
    unsafe {
        let h = GetCurrentProcess();
        let (mut c, mut e, mut k, mut u) = (0u64, 0u64, 0u64, 0u64);
        GetProcessTimes(h, &mut c, &mut e, &mut k, &mut u);
        let mut counters = ProcessMemoryCounters::default();
        counters.cb = std::mem::size_of::<ProcessMemoryCounters>() as u32;
        GetProcessMemoryInfo(h, &mut counters, counters.cb);
        let mut info = SystemInfo { _a: [0;4], _b: [0;3], num_processors: 1, _c: [0;3] };
        GetSystemInfo(&mut info);
        (k + u, counters.working_set, info.num_processors.max(1))
    }
}
#[repr(C)]
struct WndClassW {
    style: u32, wnd_proc: Option<extern "system" fn(Hwnd, u32, usize, isize) -> isize>,
    cls_extra: i32, wnd_extra: i32, instance: Hwnd, icon: Hwnd, cursor: Hwnd,
    background: Hwnd, menu_name: *const u16, class_name: *const u16,
}
const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
const SW_HIDE: i32 = 0;
const SW_SHOW: i32 = 5;
const SWP_NOACTIVATE: u32 = 0x0010;
const WM_LBUTTONDOWN: u32 = 0x0201;
const WM_LBUTTONDBLCLK: u32 = 0x0203;
const WM_MOUSEMOVE: u32 = 0x0200;
const WM_MOUSEWHEEL: u32 = 0x020A;

static EVENT_TARGET: Mutex<Option<(AppHandle, String)>> = Mutex::new(None);
static LAST_MOVE_EMIT: Mutex<Option<std::time::Instant>> = Mutex::new(None);

extern "system" fn mpv_wnd_proc(hwnd: Hwnd, msg: u32, w: usize, l: isize) -> isize {
    let kind = match msg {
        WM_LBUTTONDOWN => Some("click"),
        WM_LBUTTONDBLCLK => Some("dblclick"),
        WM_MOUSEWHEEL => Some("wheel"),
        WM_MOUSEMOVE => {
            // 移动节流 200ms，只为唤醒控制条
            let mut last = LAST_MOVE_EMIT.lock().unwrap();
            if last.map(|t| t.elapsed().as_millis() < 200).unwrap_or(false) {
                None
            } else { *last = Some(std::time::Instant::now()); Some("move") }
        }
        _ => None,
    };
    if let Some(kind) = kind {
        if let Some((app, label)) = EVENT_TARGET.lock().unwrap().clone() {
            let _ = app.emit_to(EventTarget::webview_window(&label), "mpv-pointer", kind);
        }
        if msg != WM_MOUSEMOVE { return 0; }
    }
    unsafe { DefWindowProcW(hwnd, msg, w, l) }
}

// ---------- libmpv 动态加载 ----------
type MpvCreate = unsafe extern "C" fn() -> *mut c_void;
type MpvInit = unsafe extern "C" fn(*mut c_void) -> c_int;
type MpvSetOpt = unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> c_int;
type MpvSetPropStr = MpvSetOpt;
type MpvGetProp = unsafe extern "C" fn(*mut c_void, *const c_char, c_int, *mut c_void) -> c_int;
type MpvSetProp = unsafe extern "C" fn(*mut c_void, *const c_char, c_int, *mut c_void) -> c_int;
type MpvCommand = unsafe extern "C" fn(*mut c_void, *const *const c_char) -> c_int;
type MpvWaitEvent = unsafe extern "C" fn(*mut c_void, f64) -> *mut MpvEvent;
type MpvDestroy = unsafe extern "C" fn(*mut c_void);
type MpvFree = unsafe extern "C" fn(*mut c_void);

#[repr(C)]
struct MpvEvent { event_id: c_int, error: c_int, reply: u64, data: *mut c_void }
#[repr(C)]
struct MpvNode { u: MpvNodeUnion, format: c_int }
#[repr(C)]
union MpvNodeUnion { string: *mut c_char, flag: c_int, int64: i64, double_: f64, list: *mut MpvNodeList }
#[repr(C)]
struct MpvNodeList { num: c_int, values: *mut MpvNode, keys: *mut *mut c_char }

struct Lib {
    create: MpvCreate, initialize: MpvInit, set_option: MpvSetOpt,
    set_prop_str: MpvSetPropStr, get_prop: MpvGetProp, set_prop: MpvSetProp,
    command: MpvCommand, wait_event: MpvWaitEvent, destroy: MpvDestroy, free: MpvFree,
}
unsafe impl Send for Lib {}

#[derive(Default)]
pub struct MpvState {
    inner: Mutex<MpvInner>,
}
#[derive(Default)]
struct MpvInner {
    lib: Option<Lib>,
    ctx: usize,
    child: usize,
    parent_label: String,
    ended: bool,
    error: String,
    loaded: bool,
    last_rect: (i32, i32, i32, i32, bool),
    last_rect_at: Option<std::time::Instant>,
    watchdog_on: bool,
}

fn wide(s: &str) -> Vec<u16> { s.encode_utf16().chain([0]).collect() }
fn cstr(s: &str) -> CString { CString::new(s.replace('\0', "")).unwrap() }

fn dll_candidates(app: &AppHandle) -> Vec<std::path::PathBuf> {
    let mut v = Vec::new();
    if let Ok(res) = app.path().resource_dir() {
        v.push(res.join("sidecar-bundle").join("libmpv-2.dll"));
        v.push(res.join("libmpv-2.dll"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            v.push(dir.join("sidecar-bundle").join("libmpv-2.dll"));
            v.push(dir.join("libmpv-2.dll"));
            let mut d = dir.to_path_buf();
            for _ in 0..4 {
                v.push(d.join("sidecar-bundle").join("libmpv-2.dll"));
                if !d.pop() { break; }
            }
        }
    }
    v
}

fn load_lib(app: &AppHandle) -> Result<Lib, String> {
    for cand in dll_candidates(app) {
        if !cand.exists() { continue; }
        let path = cand.to_string_lossy().replace(r"\\?\", "");
        let module = unsafe { LoadLibraryW(wide(&path).as_ptr()) };
        if module.is_null() { continue; }
        macro_rules! sym {
            ($name:literal, $t:ty) => {{
                let p = unsafe { GetProcAddress(module, concat!($name, "\0").as_ptr() as *const c_char) };
                if p.is_null() { return Err(format!("libmpv 缺符号 {}", $name)); }
                unsafe { std::mem::transmute::<*mut c_void, $t>(p) }
            }};
        }
        return Ok(Lib {
            create: sym!("mpv_create", MpvCreate),
            initialize: sym!("mpv_initialize", MpvInit),
            set_option: sym!("mpv_set_option_string", MpvSetOpt),
            set_prop_str: sym!("mpv_set_property_string", MpvSetPropStr),
            get_prop: sym!("mpv_get_property", MpvGetProp),
            set_prop: sym!("mpv_set_property", MpvSetProp),
            command: sym!("mpv_command", MpvCommand),
            wait_event: sym!("mpv_wait_event", MpvWaitEvent),
            destroy: sym!("mpv_terminate_destroy", MpvDestroy),
            free: sym!("mpv_free", MpvFree),
        });
    }
    Err("未找到 libmpv-2.dll（包不完整，免安装版要完整解压）".into())
}

fn ensure_child(inner: &mut MpvInner, window: &WebviewWindow) -> Result<Hwnd, String> {
    let parent = window.hwnd().map_err(|e| e.to_string())?.0 as Hwnd;
    if inner.child != 0 {
        if inner.parent_label != window.label() {
            unsafe { SetParent(inner.child as Hwnd, parent); }
            inner.parent_label = window.label().to_string();
        }
        return Ok(inner.child as Hwnd);
    }
    static CLASS_ONCE: std::sync::Once = std::sync::Once::new();
    let class_name = wide("OrangeMpvChild");
    CLASS_ONCE.call_once(|| unsafe {
        let wc = WndClassW {
            style: 0x0008, // CS_DBLCLKS
            wnd_proc: Some(mpv_wnd_proc),
            cls_extra: 0, wnd_extra: 0,
            instance: GetModuleHandleW(std::ptr::null()),
            icon: std::ptr::null_mut(), cursor: std::ptr::null_mut(),
            background: 6 as Hwnd, // COLOR_WINDOW+1 黑色近似由 mpv 覆盖
            menu_name: std::ptr::null(), class_name: class_name.as_ptr(),
        };
        RegisterClassW(&wc);
    });
    let child = unsafe {
        CreateWindowExW(0, class_name.as_ptr(), wide("").as_ptr(),
            WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
            0, 0, 320, 180, parent, std::ptr::null_mut(),
            GetModuleHandleW(std::ptr::null()), std::ptr::null_mut())
    };
    if child.is_null() { return Err("创建 mpv 子窗口失败".into()); }
    inner.child = child as usize;
    inner.parent_label = window.label().to_string();
    Ok(child)
}

fn ensure_ctx(app: &AppHandle, inner: &mut MpvInner, child: Hwnd) -> Result<(), String> {
    if inner.ctx != 0 { return Ok(()); }
    if inner.lib.is_none() { inner.lib = Some(load_lib(app)?); }
    let lib = inner.lib.as_ref().unwrap();
    let ctx = unsafe { (lib.create)() };
    if ctx.is_null() { return Err("mpv_create 失败".into()); }
    let opt = |k: &str, v: &str| unsafe {
        (lib.set_option)(ctx, cstr(k).as_ptr(), cstr(v).as_ptr())
    };
    opt("wid", &(child as usize).to_string());
    opt("vo", "gpu");
    opt("gpu-api", "d3d11");
    opt("hwdec", "no"); // 保守：RTX3050 wid+硬解曾拖满系统中断，软解1080p足够
    opt("cache", "yes");
    opt("cache-secs", "45");
    opt("demuxer-max-bytes", "67108864"); // 64MiB 硬封顶
    opt("demuxer-max-back-bytes", "16777216");
    opt("network-timeout", "30");
    opt("ytdl", "no");
    opt("osc", "no");
    opt("input-default-bindings", "no");
    opt("input-vo-keyboard", "no");
    opt("keep-open", "yes");
    opt("d3d11-flip", "no");
    opt("video-sync", "audio");
    opt("interpolation", "no");
    opt("vd-lavc-threads", "4");
    let r = unsafe { (lib.initialize)(ctx) };
    if r < 0 { unsafe { (lib.destroy)(ctx) }; return Err(format!("mpv_initialize 失败 {r}")); }
    inner.ctx = ctx as usize;
    Ok(())
}

fn set_headers(lib: &Lib, ctx: *mut c_void, headers: &HashMap<String, String>) {
    let mut fields: Vec<String> = Vec::new();
    for (k, v) in headers {
        if k.eq_ignore_ascii_case("user-agent") {
            unsafe { (lib.set_prop_str)(ctx, cstr("user-agent").as_ptr(), cstr(v).as_ptr()); }
        } else if !v.contains(['\r', '\n']) {
            fields.push(format!("{k}: {v}"));
        }
    }
    // mpv node 数组设 http-header-fields，避免逗号拆坏 Cookie/Accept
    let cfields: Vec<CString> = fields.iter().map(|f| cstr(f)).collect();
    let mut nodes: Vec<MpvNode> = cfields.iter().map(|f| MpvNode {
        u: MpvNodeUnion { string: f.as_ptr() as *mut c_char }, format: 1,
    }).collect();
    let mut list = MpvNodeList {
        num: nodes.len() as c_int,
        values: if nodes.is_empty() { std::ptr::null_mut() } else { nodes.as_mut_ptr() },
        keys: std::ptr::null_mut(),
    };
    let mut node = MpvNode { u: MpvNodeUnion { list: &mut list }, format: 7 }; // NODE_ARRAY
    unsafe {
        (lib.set_prop)(ctx, cstr("http-header-fields").as_ptr(), 7, &mut node as *mut _ as *mut c_void);
    }
}

fn command(lib: &Lib, ctx: *mut c_void, args: &[&str]) -> i32 {
    let cargs: Vec<CString> = args.iter().map(|a| cstr(a)).collect();
    let mut ptrs: Vec<*const c_char> = cargs.iter().map(|a| a.as_ptr()).collect();
    ptrs.push(std::ptr::null());
    unsafe { (lib.command)(ctx, ptrs.as_ptr()) }
}
fn get_double(lib: &Lib, ctx: *mut c_void, name: &str) -> f64 {
    let mut v = 0f64;
    let r = unsafe { (lib.get_prop)(ctx, cstr(name).as_ptr(), 5, &mut v as *mut _ as *mut c_void) };
    if r < 0 { 0.0 } else { v }
}
fn get_flag(lib: &Lib, ctx: *mut c_void, name: &str) -> bool {
    let mut v: c_int = 0;
    let r = unsafe { (lib.get_prop)(ctx, cstr(name).as_ptr(), 3, &mut v as *mut _ as *mut c_void) };
    r >= 0 && v != 0
}
fn get_i64(lib: &Lib, ctx: *mut c_void, name: &str) -> i64 {
    let mut v: i64 = 0;
    let r = unsafe { (lib.get_prop)(ctx, cstr(name).as_ptr(), 4, &mut v as *mut _ as *mut c_void) };
    if r < 0 { 0 } else { v }
}

#[tauri::command]
pub fn mpv_load(
    app: AppHandle, window: WebviewWindow, state: tauri::State<MpvState>,
    url: String, headers: HashMap<String, String>, start_at: f64,
) -> Result<bool, String> {
    let mut inner = state.inner.lock().unwrap();
    let child = ensure_child(&mut inner, &window)?;
    ensure_ctx(&app, &mut inner, child)?;
    *EVENT_TARGET.lock().unwrap() = Some((app.clone(), window.label().to_string()));
    let lib = inner.lib.as_ref().unwrap();
    let ctx = inner.ctx as *mut c_void;
    set_headers(lib, ctx, &headers);
    unsafe {
        (lib.set_prop_str)(ctx, cstr("pause").as_ptr(), cstr("no").as_ptr());
    }
    let start = if start_at > 1.0 { format!("start={start_at}") } else { String::new() };
    let r = if start.is_empty() {
        command(lib, ctx, &["loadfile", &url, "replace"])
    } else {
        command(lib, ctx, &["loadfile", &url, "replace", "-1", &start])
    };
    if r < 0 { return Err(format!("mpv loadfile 失败 {r}")); }
    inner.ended = false;
    inner.error.clear();
    inner.loaded = true;
    unsafe { ShowWindow(child, SW_SHOW); }
    if !inner.watchdog_on {
        inner.watchdog_on = true;
        let app2 = app.clone();
        std::thread::spawn(move || {
            let mut prev_cpu = process_cpu_mem().0;
            let mut over = 0;
            loop {
                std::thread::sleep(std::time::Duration::from_secs(2));
                let state = app2.state::<MpvState>();
                let loaded = { state.inner.lock().unwrap().loaded };
                if !loaded { over = 0; prev_cpu = process_cpu_mem().0; continue; }
                let (cpu, mem, cores) = process_cpu_mem();
                // cpu 时间单位 100ns；2 秒窗口内占总 CPU 比例
                let ratio = (cpu.saturating_sub(prev_cpu)) as f64
                    / (2.0e7 * cores as f64);
                prev_cpu = cpu;
                if ratio > 0.85 || mem > 1_200_000_000 { over += 1; } else { over = 0; }
                if over >= 3 {
                    let mut inner = state.inner.lock().unwrap();
                    if inner.ctx != 0 {
                        let lib = inner.lib.as_ref().unwrap();
                        command(lib, inner.ctx as *mut c_void, &["stop"]);
                    }
                    inner.loaded = false;
                    inner.error = "资源占用过高，已自动停播保护电脑".into();
                    if inner.child != 0 {
                        unsafe { ShowWindow(inner.child as Hwnd, SW_HIDE); }
                    }
                    over = 0;
                }
            }
        });
    }
    Ok(true)
}

#[tauri::command]
pub fn mpv_set_rect(
    window: WebviewWindow, state: tauri::State<MpvState>,
    x: f64, y: f64, w: f64, h: f64, visible: bool,
) -> Result<bool, String> {
    let mut inner = state.inner.lock().unwrap();
    if inner.child == 0 {
        if !visible { return Ok(true); }
        ensure_child(&mut inner, &window)?;
    } else if inner.parent_label != window.label() {
        ensure_child(&mut inner, &window)?;
    }
    let child = inner.child as Hwnd;
    if !visible || w < 10.0 || h < 10.0 {
        if inner.last_rect.4 { unsafe { ShowWindow(child, SW_HIDE); } }
        inner.last_rect.4 = false;
        return Ok(true);
    }
    let scale = window.scale_factor().unwrap_or(1.0);
    let rect = ((x * scale).round() as i32, (y * scale).round() as i32,
        (w * scale).round() as i32, (h * scale).round() as i32, true);
    let (lx, ly, lw, lh, lv) = inner.last_rect;
    if lv && (rect.0-lx).abs() < 2 && (rect.1-ly).abs() < 2
        && (rect.2-lw).abs() < 2 && (rect.3-lh).abs() < 2 { return Ok(true); }
    if inner.last_rect_at.map(|t| t.elapsed().as_millis() < 50).unwrap_or(false) {
        return Ok(true); // 矩形同步节流，防 SetWindowPos 高频触发 swapchain 重建
    }
    inner.last_rect = rect;
    inner.last_rect_at = Some(std::time::Instant::now());
    unsafe {
        if !lv { ShowWindow(child, SW_SHOW); }
        SetWindowPos(child, std::ptr::null_mut(), rect.0, rect.1, rect.2, rect.3,
            SWP_NOACTIVATE);
    }
    Ok(true)
}

#[tauri::command]
pub fn mpv_pause(state: tauri::State<MpvState>, paused: bool) -> Result<bool, String> {
    let inner = state.inner.lock().unwrap();
    if inner.ctx == 0 { return Ok(false); }
    let lib = inner.lib.as_ref().unwrap();
    unsafe {
        (lib.set_prop_str)(inner.ctx as *mut c_void, cstr("pause").as_ptr(),
            cstr(if paused { "yes" } else { "no" }).as_ptr());
    }
    Ok(true)
}

#[tauri::command]
pub fn mpv_seek(state: tauri::State<MpvState>, seconds: f64) -> Result<bool, String> {
    let inner = state.inner.lock().unwrap();
    if inner.ctx == 0 { return Ok(false); }
    let lib = inner.lib.as_ref().unwrap();
    command(lib, inner.ctx as *mut c_void,
        &["seek", &seconds.to_string(), "absolute+exact"]);
    Ok(true)
}

#[tauri::command]
pub fn mpv_set_volume(state: tauri::State<MpvState>, volume: f64, muted: bool) -> Result<bool, String> {
    let inner = state.inner.lock().unwrap();
    if inner.ctx == 0 { return Ok(false); }
    let lib = inner.lib.as_ref().unwrap();
    let ctx = inner.ctx as *mut c_void;
    unsafe {
        (lib.set_prop_str)(ctx, cstr("volume").as_ptr(),
            cstr(&(volume.clamp(0.0, 1.0) * 100.0).to_string()).as_ptr());
        (lib.set_prop_str)(ctx, cstr("mute").as_ptr(),
            cstr(if muted { "yes" } else { "no" }).as_ptr());
    }
    Ok(true)
}

#[tauri::command]
pub fn mpv_set_speed(state: tauri::State<MpvState>, speed: f64) -> Result<bool, String> {
    let inner = state.inner.lock().unwrap();
    if inner.ctx == 0 { return Ok(false); }
    let lib = inner.lib.as_ref().unwrap();
    unsafe {
        (lib.set_prop_str)(inner.ctx as *mut c_void, cstr("speed").as_ptr(),
            cstr(&speed.to_string()).as_ptr());
    }
    Ok(true)
}

#[tauri::command]
pub fn mpv_stop(state: tauri::State<MpvState>) -> Result<bool, String> {
    let mut inner = state.inner.lock().unwrap();
    if inner.ctx != 0 {
        let lib = inner.lib.as_ref().unwrap();
        command(lib, inner.ctx as *mut c_void, &["stop"]);
    }
    inner.loaded = false;
    inner.ended = false;
    if inner.child != 0 {
        unsafe { ShowWindow(inner.child as Hwnd, SW_HIDE); }
    }
    Ok(true)
}

#[tauri::command]
pub fn mpv_status(state: tauri::State<MpvState>) -> Result<serde_json::Value, String> {
    let mut inner = state.inner.lock().unwrap();
    if inner.ctx == 0 {
        return Ok(serde_json::json!({"loaded": false}));
    }
    let ctx = inner.ctx as *mut c_void;
    let wait_event = inner.lib.as_ref().unwrap().wait_event;
    // 排空事件：END_FILE(7) reason 0=EOF 4=error
    loop {
        let ev = unsafe { wait_event(ctx, 0.0) };
        if ev.is_null() { break; }
        let (id, err, data) = unsafe { ((*ev).event_id, (*ev).error, (*ev).data) };
        if id == 0 { break; } // NONE
        if id == 7 {
            let reason = if data.is_null() { 0 } else { unsafe { *(data as *const c_int) } };
            if reason == 0 { inner.ended = true; }
            else if reason == 4 {
                inner.error = format!("播放失败（mpv {err}）");
            }
        }
    }
    let lib = inner.lib.as_ref().unwrap();
    Ok(serde_json::json!({
        "loaded": inner.loaded,
        "position": get_double(lib, ctx, "time-pos"),
        "duration": get_double(lib, ctx, "duration"),
        "paused": get_flag(lib, ctx, "pause"),
        "pausedForCache": get_flag(lib, ctx, "paused-for-cache"),
        "ended": inner.ended,
        "error": inner.error,
        "width": get_i64(lib, ctx, "width"),
        "height": get_i64(lib, ctx, "height"),
        "cacheSeconds": get_double(lib, ctx, "demuxer-cache-time"),
    }))
}
