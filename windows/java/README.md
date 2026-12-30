# jar 爬虫 Java 宿主（Windows 版）

让电脑版跑普通（未加固）jar 爬虫：原始 jar 是安卓 dex，
宿主用 dex2jar 转成 class jar 后在 JVM 里加载，
并提供 android.* / com.github.catvod.* 兼容桩。
加固 jar（条目含 `.guard`，或 `assets/`、`lib/` 下含 `.so`）直接拒绝，不解密。

## 构建与运行

```bash
JAVA_HOME=/path/to/jdk17 ./build-host.sh   # 产出 host.jar（不进仓库，CI 现场编译）
ORANGE_JAR_DATA=/path/to/userData/jarhost \
  java -cp "host.jar:deps/*" orange.jarhost.JarHost
```

Windows 下 classpath 分隔符换 `;`。`ORANGE_JAR_DATA` 是宿主数据目录
（SharedPreferences、爬虫 token/缓存、下载都落这里），不设则用系统临时目录，
Electron 侧应传 userData 下的目录以便跨启动保留。

## 协议（stdin/stdout，一行一个 JSON，UTF-8）

请求：

```json
{"id":1,"type":"init","siteKey":"咕噜","jarFile":"C:\\...\\fm.jar","classJarFile":"C:\\...\\fm-class.jar","api":"csp_Gulu","ext":"","proxyUrl":"http://127.0.0.1:9978/proxy?do=jar&site=咕噜"}
{"id":2,"type":"call","siteKey":"咕噜","method":"homeContent","args":[true]}
{"id":3,"type":"call","siteKey":"咕噜","method":"searchContent","args":["牧神记",false,"1"]}
{"id":4,"type":"proxy","siteKey":"咕噜","params":{"do":"jar","url":"..."}}
{"id":5,"type":"ping"}
```

响应：

```json
{"id":2,"ok":true,"result":"{...蜘蛛返回的字符串...}"}
{"id":1,"ok":false,"error":"加固 jar（assets/ftyguard_v7.so）电脑版不支持，请换普通 jar 配置","guarded":true}
```

约定：

- `id` 原样回显（数字或字符串均可）；响应顺序不保证与请求一致，按 `id` 对应。
  不同站并行执行，同一 `siteKey` 串行。
- `init` 幂等：同站同 api 同 jar 重复 init 直接回 ok，只刷新 `proxyUrl`。
  `ext` 传字符串（配置里是对象时 JS 侧先 JSON.stringify）。
  `classJarFile` 不存在或为空时宿主转换并原子写入（临时文件 + 改名），
  已有则直接用，缓存失效由 JS 侧删文件触发重转。
  同一 class jar 多站共享一个类加载器；原始 jar 同时挂在加载器上供读 assets。
- `call` 的 `method`：`homeContent([filter])`、`homeVideoContent([])`、
  `categoryContent([tid,pg,filter,extend对象])`、`detailContent([[id,...]])`、
  `searchContent([key,quick,pg])`（三参优先，只重写两参的蜘蛛由基类委托）、
  `playerContent([flag,id,[vipFlag,...]])`、`action([action字符串])`。
  调用前宿主把该站 `proxyUrl` 注入 `Proxy` 桩的 ThreadLocal，
  蜘蛛拼 `Proxy.getUrl() + "&..."` 即指向 JS 侧代理；`call`/`proxy` 也可带
  `proxyUrl` 刷新（端口变化时）。
- `proxy` 调蜘蛛 `proxy(Map)`（实例或静态方法都试），`result` 是 JSON 字符串
  `"[code,\"type\",\"body\"]"`。body 为非 UTF-8 的 byte[]/流时 base64 编码，
  并追加第 4 个元素 `"base64"` 标记，JS 侧据此解码；文本 body 不带标记。
- 错误响应 `guarded` 仅加固 jar 为 true，其余 false；`error` 为根因异常简述。
- stdout 只写协议行，日志走 stderr；stdin 关闭（EOF）进程退出。

## 已知限制

- 加固 jar（饭太硬、王二小等）不支持，init 回 `guarded:true`，JS 侧应屏蔽这类站。
- UI 类（AlertDialog、Toast、View 树等）是空桩：不弹窗、不崩。
- WebView 无引擎：`loadUrl` 空操作，`evaluateJavascript` 回调 null。
  靠 WebView 嗅探/过验证的蜘蛛在电脑版跑不了。
- 剪贴板只存进程内，不动系统剪贴板；`FileUtil.openFile` 只记日志，不拉安装器。
- 宿主 OkHttp 桩放宽 TLS 校验（爬虫站证书普遍不规范，与手机版宿主一致）。
- 单次 call 无超时：蜘蛛卡死会占住该站的串行锁，JS 侧应设超时并可重启宿主进程。
