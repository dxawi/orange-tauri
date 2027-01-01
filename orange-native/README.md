# 一个橙子 · 原生播放器版（orange-native）

2027-01-01 Gong 授权开始：不用 WebView 播放，播放走原生内核。
正式版（Tauri 新壳 v1.0.9）不动，本目录独立推进，原型过真机门槛才谈替换。

## 当前阶段

Gong 已确认纯原生预览（深色影院风大横幅），原型已开工：
WinUI 3 + C# + libmpv **D3D11 render API**（mpv 0.42+，比 ANGLE 桥更优，
见 docs/04），代码在 `prototype/`，待 CI 出包真机验门槛。

- [选型报告](docs/01-选型报告.md) — libmpv / libVLC / Media Foundation / ffmpeg 自研渲染四路对比与结论
- [最小可播原型计划](docs/02-最小可播原型计划.md) — 原型范围、真机验收门槛、淘汰条件、后续阶段
- [纯原生界面方案](docs/03-纯原生界面方案.md) — WinUI 3 定版与预览图
- [原型开工记录](docs/04-原型开工记录.md) — D3D11 直通修正、已落地代码、未验项

## 结论一句话

播放内核选 **libmpv（进程内 DLL，LGPL 构建）**，界面先复用现有 Tauri 壳与
renderer 风格（播放区透明、原生子窗口在下、HTML 控制条在上），
配置/蜘蛛/代理继续用现有 Node sidecar。原型真机验证通过后，
再决定是否进一步把界面也换成 WinUI 3 纯原生（零 WebView）。
