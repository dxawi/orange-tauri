# 一个橙子 Tauri 尖峰验证（spike）

平行目录，不动正式 Electron 代码（`../windows/`）。目的：验证换壳三件事——
现有 renderer 能否在 Tauri/WebView2 里跑、HLS 能否播、小窗（无边框/拖动/置顶）手感。

## 结构

- `src-tauri/` — Tauri 2 壳（Rust）。主窗口无边框加载现有 renderer；
  `mini` 命令开小窗原型（无边框、置顶、可拖动、播同一条 HLS 测试流）。
- `frontend/shim.js` — `window.orange` 垫片：窗口类方法走 Tauri invoke，
  数据类方法（配置/站点/搜索…）尖峰期返回空数据让界面能打开；
  正式迁移时这些改走 Node sidecar（见评估报告）。
- `frontend/spike.html` — HLS 测试页（用现有 vendor/hls.min.js 播公开测试流）。
- `scripts/prepare-frontend.mjs` — 构建前把 `../windows/renderer` 复制到
  `frontend/app/` 并注入 shim（复制而非引用，避免改正式文件；`frontend/app/` 不入仓）。
- `.github/workflows/tauri-spike.yml` — Windows CI 构建（见下）。

## 为什么本地出不了 Windows 包

Tauri Windows 包依赖 MSVC 工具链 + WebView2，Linux 上交叉编译不可靠
（官方推荐在目标系统构建）。本机（Linux VM）也没有 Rust 工具链与
webkit2gtk 开发库。所以：

- **Windows 测试包走 GitHub Actions `windows-latest`**：workflow 已备好，
  手动触发（workflow_dispatch），产物 `orange-tauri-spike.exe` 上传为
  artifact，不发 Release、不碰正式包通道。推到仓库后在 Actions 页点
  Run workflow 即可；本次尖峰未推送（正式代码另有任务在改，避免冲突），
  由主 agent 决定何时推。
- 本地已验证的部分见 `SPIKE-REPORT.md`（垫片覆盖全部 36 个 orange 方法、
  renderer 在垫片下能初始化、HLS 测试页逻辑）。

## 本地跑（有 Rust 的机器）

```sh
node scripts/prepare-frontend.mjs
cd src-tauri && cargo tauri dev   # 需先 cargo install tauri-cli --version ^2
```

## 尖峰期已知不做

配置加载、蜘蛛（jar/Python/JS）、转码、更新下载、空格主进程拦截——
这些是功能对齐阶段的事，尖峰只量壳子本身：包体积、内存、手感。

## 第二阶段：Node sidecar（2026-12-30）

- `sidecar/server.js`：数据层服务，复用正式版 `windows/src` 核心
  （core/proxy/JS-Py-jar 蜘蛛/search/transcode），逻辑对齐 main.js 但收敛：
  不全站预取、不预热蜘蛛、只预取当前站前 2 分类；结果/搜索/落盘缓存
  封顶 200 条；蜘蛛闲置 10 分钟回收；sidecar 堆上限 256MB。
- 协议：`POST /rpc {method,args}`、`/events?since=` 事件轮询、
  `/stream` `/proxy` `/transcode` 流代理同端口。垫片 shim.js 数据类
  方法改走 RPC，返回形状与正式 preload 一致，renderer 不改。
- `scripts/prepare-sidecar.mjs`：组 `sidecar-bundle/`（server+src+
  crypto-js+python/java 宿主+cheerio/acorn 依赖+CI 生成的运行时），
  Tauri resources 随包分发；壳启动拉起 bundle/node.exe，退出回收。
- 本地已验（模拟 CMS）：loadConfig/home/detail/searchAll/play HLS/
  流代理 m3u8 重写/事件队列全通，sidecar RSS 约 83MB。
- 已知缺口：parse=1 解析页嗅探（需 WebView）、小窗全套、空格拦截、
  在线更新——功能对齐阶段补。TMDB 改直抓公开页+落盘缓存回退。
- 免安装版改 zip 便携包（exe+sidecar-bundle 解压运行），
  安装包 NSIS 自带资源。
