# Tauri 尖峰验证报告（2026-12-30）

方向（Gong 定）：怎么省内存怎么流畅怎么做，省内存+流畅第一原则，
见 DESIGN.md。本尖峰只验壳子，不动正式 Electron 代码。

## 已验证（本地实测）

1. **renderer 复用**：`scripts/prepare-frontend.mjs` 复制正式 renderer
   并注入 `frontend/shim.js` 垫片。垫片覆盖 preload 全部 43 个
   `window.orange` 方法（脚本核对，缺失 0）。无头 Chromium 加载
   界面正常初始化：顶栏、首页/收藏/历史/设置导航都在，数据类方法
   返回空数据不崩（TMDB 区显示加载失败是尖峰空实现预期）。
2. **HLS 播放**：spike.html 用现有 vendor/hls.min.js 播本地生成的
   HLS 流，readyState 4、640×360、进度推进到 7.8s 正常播放。
   （Apple 公开测试流在 VM 里因代理/CORS 拉不到，改本地流验证同一链路；
   真机 WebView2 播公开流待 CI 包验证。）
3. **Rust 壳代码**：装 Rust 后 `cargo check --target x86_64-pc-windows-msvc`
   通过（补了 icon.ico；Linux 上需 llvm-rc 才能过 winres，CI 的
   windows-latest 无此问题）。小窗命令（无边框/置顶/拖动区）、
   窗口控制命令已写好，未真机验手感。
4. **内存基线**（Linux 无头 Chromium，PSS 口径，含全部子进程）：
   - 空壳 about:blank：273MB
   - 加载 renderer 界面：299MB（界面本身只 +26MB）
   - 播 HLS 中：344MB（解码缓冲 +45MB）
   说明：壳+Chromium 内核是基线大头，界面轻；Gong 真机 562MB 的
   差额在海报缓存/预取/双窗口/子进程（JVM/Python/ffmpeg），
   正是 DESIGN.md 要收敛的部分。WebView2 与 Chromium 同内核，
   量级可比，但真机数以 CI 包在 Gong 电脑实测为准，不宣称已省。

## 包体积估算

- 现 Electron 安装包 147.8MB（壳约 65MB 压缩后，electron 二进制
  本体 178MB 未压缩）。
- Tauri 壳约 3–5MB；但 Node sidecar + ffmpeg/JRE/Python 运行时
  还得带，预计安装包 105–115MB（评估报告口径，未实测）。

## Windows 测试包：走 CI

本地 Linux 出不了可靠的 Windows Tauri 包（需 MSVC+WebView2）。
`ci/tauri-spike.yml` 已备好：复制到仓库根 `.github/workflows/`
后手动 Run workflow，windows-latest 构建，产物 exe+NSIS 上传
artifact 并打印体积，不发 Release、不碰正式通道。
本次未推送（正式代码另有任务在改，避免冲突），等主 agent 决定。

## 下一步（按省内存+流畅原则）

1. 推 CI 出测试包，Gong 真机量三档内存+小窗手感+HLS 公开流。
2. 数据确认后平行分支做功能对齐：Node sidecar 接数据类方法，
   同时按 DESIGN.md 落缓存上限/预取收敛/子进程回收。
3. 对齐且真机验收前，正式包继续 Electron 双线维护。
