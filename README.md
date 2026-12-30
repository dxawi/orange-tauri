# 一个橙子 Tauri 新壳

「一个橙子」Windows 版 Tauri 新壳（省内存、流畅优先），替代 Electron 壳。

- `tauri-spike/`：Tauri 壳 + Node sidecar + 前端垫片
- `windows/`：新壳复用的界面与核心逻辑子集（renderer / src / 蜘蛛宿主）
- 构建：把 `tauri-spike/ci/tauri-spike.yml` 复制为 `.github/workflows/tauri-spike.yml`，在 Actions 页手动 Run workflow，产物发本仓 prerelease `tauri-spike-test`。

填配置看点播，不内置任何配置地址。

## 功能对齐（2026-12-31，v0.2.0 测试版）

- 小窗全套：播放中离开播放页主播放器直接缩成置顶小窗续播，另开浏览窗口；返回恢复原大小位置、最小化只收小窗、关闭只关小窗、全屏/Esc、拖动钉死尺寸、记住上次位置；浏览窗口点新集先停关小窗不双声；关主窗口退出整个 App（先存进度）。
- parse=1 解析嗅探：静态嗅探/解析接口没拿到直链时，隐藏窗口真加载解析页钩 fetch/XHR/video 抓 m3u8/mp4/flv，同时只开一个、用完即毁。
- 空格拦截：捕获阶段拦 keydown/keyup，只切暂停/继续，按钮聚焦不误触，输入框打字不受影响。
- 在线更新（测试版策略）：检查/下载指向本仓 prerelease `tauri-spike-test`，多通道测速分段下载、断点续传、大小+sha256 校验，进度显示在设置页；安装包下完自动打开，免安装 zip 在下载文件夹定位。不碰正式版更新通道。
- 省内存：缓存封顶、预取只当前站、蜘蛛闲置回收、sidecar 堆上限 256MB（同第二阶段）。
