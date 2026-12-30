# 第三方 jar 清单（windows/java/deps）

宿主运行时依赖，全部来自 Maven Central，随 exe 一起打包。合计约 4.3 MB。
只带转换与爬虫运行必需的 jar：dex2jar 的 dex-tools / d2j-smali / d2j-jasmin /
d2j-base-cmd / d2j-external（dx、antlr 等）与 asm-util / asm-analysis 都没带，
实测 dex→class 转换不需要。

| jar | 版本 | 用途 | 许可证 | 来源 |
| --- | --- | --- | --- | --- |
| dex-translator-2.4.39.jar | 2.4.39 | dex 转 class 主入口（Dex2jar API） | Apache-2.0 | https://repo1.maven.org/maven2/de/femtopedia/dex2jar/dex-translator/2.4.39/dex-translator-2.4.39.jar |
| dex-reader-2.4.39.jar | 2.4.39 | dex 文件读取 | Apache-2.0 | https://repo1.maven.org/maven2/de/femtopedia/dex2jar/dex-reader/2.4.39/dex-reader-2.4.39.jar |
| dex-reader-api-2.4.39.jar | 2.4.39 | dex 读取 API / 节点模型 | Apache-2.0 | https://repo1.maven.org/maven2/de/femtopedia/dex2jar/dex-reader-api/2.4.39/dex-reader-api-2.4.39.jar |
| dex-ir-2.4.39.jar | 2.4.39 | dex 中间表示与优化 | Apache-2.0 | https://repo1.maven.org/maven2/de/femtopedia/dex2jar/dex-ir/2.4.39/dex-ir-2.4.39.jar |
| asm-9.11.1.jar | 9.11.1 | class 文件读写（dex-translator 依赖） | BSD-3-Clause | https://repo1.maven.org/maven2/org/ow2/asm/asm/9.11.1/asm-9.11.1.jar |
| asm-tree-9.11.1.jar | 9.11.1 | class 树模型（dex-translator 依赖） | BSD-3-Clause | https://repo1.maven.org/maven2/org/ow2/asm/asm-tree/9.11.1/asm-tree-9.11.1.jar |
| asm-commons-9.11.1.jar | 9.11.1 | ClassRemapper 等（dex-translator 依赖） | BSD-3-Clause | https://repo1.maven.org/maven2/org/ow2/asm/asm-commons/9.11.1/asm-commons-9.11.1.jar |
| okhttp-4.12.0.jar | 4.12.0 | 爬虫网络请求（宿主 OkHttp 桩与爬虫共用） | Apache-2.0 | https://repo1.maven.org/maven2/com/squareup/okhttp3/okhttp/4.12.0/okhttp-4.12.0.jar |
| okio-jvm-3.6.0.jar | 3.6.0 | OkHttp 依赖 | Apache-2.0 | https://repo1.maven.org/maven2/com/squareup/okio/okio-jvm/3.6.0/okio-jvm-3.6.0.jar |
| kotlin-stdlib-1.9.20.jar | 1.9.20 | OkHttp 运行时依赖 | Apache-2.0 | https://repo1.maven.org/maven2/org/jetbrains/kotlin/kotlin-stdlib/1.9.20/kotlin-stdlib-1.9.20.jar |
| annotations-13.0.jar | 13.0 | OkHttp / Kotlin 注解 | Apache-2.0 | https://repo1.maven.org/maven2/org/jetbrains/annotations/13.0/annotations-13.0.jar |
| gson-2.11.0.jar | 2.11.0 | 爬虫常用 JSON 库 | Apache-2.0 | https://repo1.maven.org/maven2/com/google/code/gson/gson/2.11.0/gson-2.11.0.jar |
| json-20240303.jar | 20240303 | org.json：宿主协议与爬虫共用 | JSON License（见下） | https://repo1.maven.org/maven2/org/json/json/20240303/json-20240303.jar |
| jsoup-1.18.1.jar | 1.18.1 | 爬虫常用 HTML 解析 | MIT | https://repo1.maven.org/maven2/org/jsoup/jsoup/1.18.1/jsoup-1.18.1.jar |

说明：

- dex2jar 原项目（pxb1988/dex2jar）不在 Maven Central 发布，
  `de.femtopedia.dex2jar` 是其维护分支（ThexXTURBOXx/dex2jar）的 Central 发布，
  版本号 2.4.x 对应 dex2jar 2.4 系列，许可证同为 Apache-2.0。
- org.json 的 JSON License 与 MIT 相近，但有一条著名附加条款
  “The Software shall be used for Good, not Evil.”（须用于善、不得用于恶）。
  安卓系统与手机版宿主本身就带 org.json，爬虫普遍依赖它，故保留并在此注明。
- 宿主源码（host-src/）为一个橙子自行编写的兼容桩与协议实现，
  不含猫窝 / FongMi 代码；android.* 与 com.github.catvod.* 仅为接口形状兼容。
