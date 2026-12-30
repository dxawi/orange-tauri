# 一个橙子 Tauri 新壳

「一个橙子」Windows 版 Tauri 新壳（省内存、流畅优先），替代 Electron 壳。

- `tauri-spike/`：Tauri 壳 + Node sidecar + 前端垫片
- `windows/`：新壳复用的界面与核心逻辑子集（renderer / src / 蜘蛛宿主）
- 构建：把 `tauri-spike/ci/tauri-spike.yml` 复制为 `.github/workflows/tauri-spike.yml`，在 Actions 页手动 Run workflow，产物发本仓 prerelease `tauri-spike-test`。

填配置看点播，不内置任何配置地址。
