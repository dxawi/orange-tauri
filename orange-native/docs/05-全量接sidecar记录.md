# 全量接 sidecar 记录（2027-01-01）

## 阶段

原生版从原型进入全量：新 app 在 `orange-native/app/OrangeNative/`
（WinUI 3 unpackaged、net8 self-contained，csproj 参照原型：
WindowsAppSDKSelfContained、EnableMsixTooling=true 防 PriGen MSB4062、
Content `..\lib\*.dll` 带 libmpv）。数据层不重写，复用正式版已验证的
Node sidecar（`tauri-spike/sidecar/server.js` + `windows/src/` 核心与
蜘蛛），原生壳负责拉起/回收 sidecar、界面与 libmpv 播放。

本阶段只准备 CI 打包（`.github/workflows/orange-native.yml`），
不动正式 Tauri workflow 与其 Release 资产（tauri-spike-test /
windows-latest 均不碰），原生包发独立 prerelease
`orange-native-test`、资产 `orange-native.zip`。

## CI 打包要点（orange-native.yml）

- 触发：push 路径 `orange-native/app/**`（另含 workflow 自身）+
  `workflow_dispatch` 手动。改 `windows/`、`tauri-spike/` 正式代码
  不触发原生构建，避免与正式版互相打扰；sidecar 变更需手动跑一次。
- 环境：windows-latest，setup-dotnet 8.0.404（与原型一致）、
  Node 22、Python 3.12、Temurin JDK 17（后三者为 sidecar 运行时
  生成脚本所需，与 Tauri workflow 同口径）。
- libmpv：复用 `orange-native/prototype/fetch-libmpv.ps1`
  （mpv 官方 v0.42.0 LGPL 包）。注意脚本实际输出到
  `orange-native/prototype/lib`（脚本内写死），而 app csproj 要
  `orange-native/app/lib`，workflow 桥接拷贝全部 DLL 到 app/lib，
  publish 后再兜底拷一份到 exe 同级，双保险。
- sidecar bundle：先跑 `windows/scripts/prepare-{python,java,ffmpeg}.ps1`
  生成 python-runtime / java-runtime / java-host / ffmpeg-runtime，
  `windows/` 下 npm install 后跑 `tauri-spike/scripts/prepare-sidecar.mjs`
  组 `tauri-spike/sidecar-bundle`（server.js、src/、assets/crypto-js.js、
  python/、java/、cheerio/acorn 传递依赖、四个运行时），
  node.exe 拷 runner 的 Node 22。整套与 Tauri 正式包同一来源、同一脚本。
- 组包布局：`dotnet publish` 到 `orange-native/app/publish`，
  bundle 整目录拷为 `publish/sidecar/`（原生壳按 exe 同级 sidecar/
  找 node.exe + server.js；与 Tauri 的 sidecar-bundle 命名不同，
  是原生版自己的约定）。全量校验 11 个关键文件
  （OrangeNative.exe、libmpv-2.dll、sidecar/node.exe、server.js、
  src/core.js、crypto-js.js、cheerio、python.exe、java.exe、
  host.jar、ffmpeg.exe），任一缺失构建失败，不出半残包——
  prepare-sidecar.mjs 本身对缺运行时只跳过不报错，这层校验补上。
- 冒烟：用包内 node.exe 真启动 `publish/sidecar/server.js`
  （ORANGE_USER_DATA 指向临时目录），等 sidecar-port.txt 后查
  `/health`，不过构建失败；结束杀包内进程树。GUI 本体不在
  runner 上启动，不冒充真机通过。
- 发布：zip 发 prerelease `orange-native-test` 的
  `orange-native.zip`（`gh release upload --clobber` 覆盖），
  permissions contents: write，不用 artifact（配额已满）。

## 未验项（不宣称已好）

- workflow 尚未进远程仓、未真跑：Muse GitHub App 无 workflows
  权限，需经浏览器把 `orange-native.yml` 加入 dxawi/orange-tauri
  的 `.github/workflows/`（与此前 Tauri/原型 workflow 同路），
  加入前本地文件不生效。
- 远程仓 `orange-native/app/` 代码与本地是否同步、csproj 程序集名
  是否为 OrangeNative（校验与 zip 内 exe 名按此假设），首跑时核对。
- 本机 Linux 无 Windows/WinUI 工具链，app 未本地编译；Vortice API、
  XAML、PriGen 等问题靠首跑 CI 暴露后逐项修。
- sidecar 冒烟只验启动 + health；配置加载、站点列表、详情、搜索、
  jar/Python/JS 蜘蛛、转码、代理播放全链未验，靠真机正常打开试。
- libmpv D3D11 render、硬解、内存、全屏/小窗、关闭全退、
  sidecar 孤儿进程回收，未验（原型门槛延续）。
- 包体积未测：self-contained WinUI + libmpv + 四个运行时 + node，
  预计明显大于 Tauri 包，真机下载/解压体验待看。

## 风险

- 远程 workflow 加入需浏览器操作（Gong 手机点确认登录），
  连接器推不了 workflows；push 触发在加入前不会发生，别误判为已自动构建。
- prepare-java.ps1 依赖仓库 `windows/java/deps/`，本地公开仓副本
  无此目录（远程仓有，Tauri CI 一直在用）；若远程缺失，jar 宿主
  编译会在 CI 明确失败，不会出坏包。
- Node 22 拷 runner 版本：sidecar 与正式版同口径，但 runner 镜像
  升级可能悄悄换 Node 小版本，冒烟 health 只能挡启动级问题。
- zip 免安装需完整解压再运行（sidecar/ 与 DLL 必须与 exe 同级），
  在压缩包里直接双击会找不到 sidecar，发布说明已写明。
