# 准备内置 Java 运行时 + jar 宿主（构建 exe 前在 Windows 上跑，CI 自动执行）。
# 用构建机 JDK（CI setup-java Temurin 17）：
# 1) 编译 java/host-src 宿主源码 + deps 打成 java-host/host.jar（deps 一并带上）；
# 2) jlink 生成精简 JRE 到 java-runtime（只带蜘蛛用得到的模块，压缩+去调试）。
# 打包时 electron-builder extraResources 把两者带进 exe，用户不用自己装 Java。
# 普通 dex jar 由宿主 dex2jar 转 class 后跑；加固 jar 检测屏蔽，不解密。
$ErrorActionPreference = 'Stop'
$stage = 'start'
trap { Write-Host "::error::prepare-java failed at stage=$stage : $($_.Exception.Message)"; exit 1 }
$root = Split-Path -Parent $PSScriptRoot
$javaDir = Join-Path $root 'java'
$hostOut = Join-Path $root 'java-host'
$runtime = Join-Path $root 'java-runtime'

$stage = 'find-jdk'
$javac = (Get-Command javac -ErrorAction Stop).Source
$jarTool = (Get-Command jar -ErrorAction Stop).Source
$jlink = (Get-Command jlink -ErrorAction Stop).Source
Write-Host "JDK: $javac"
& java -version 2>&1 | Out-Host

$stage = 'fetch-deps'
# 公开仓不存二进制 jar，deps 缺失时现场从 Maven Central 拉（fetch-java-deps.ps1）。
# 此前 workflow 只跑 prepare-java 没跑 fetch，CI 上 deps 不存在，
# javac classpath 为空报 okhttp3 包不存在、java-runtime 没生成。
$depsDir = Join-Path $javaDir 'deps'
if (-not (Test-Path (Join-Path $depsDir 'okhttp-4.12.0.jar'))) {
  Write-Host 'java deps missing, fetching from Maven Central...'
  & (Join-Path $PSScriptRoot 'fetch-java-deps.ps1')
  if (-not (Test-Path (Join-Path $depsDir 'okhttp-4.12.0.jar'))) {
    throw 'java deps fetch failed: okhttp jar still missing'
  }
}

$stage = 'compile'
# ---- 编译宿主 ----
if (Test-Path $hostOut) { Remove-Item $hostOut -Recurse -Force }
$classes = Join-Path $env:TEMP 'orange-jarhost-classes'
if (Test-Path $classes) { Remove-Item $classes -Recurse -Force }
New-Item -ItemType Directory -Force -Path $classes | Out-Null
$sources = Get-ChildItem (Join-Path $javaDir 'host-src') -Recurse -Filter '*.java' |
  ForEach-Object { $_.FullName }
if (-not $sources) { throw 'java/host-src has no sources' }
$depsGlob = Join-Path $javaDir 'deps\*'
# 119 个源码全路径直接拼命令行会超 Windows 上限，走 javac argfile
$argFile = Join-Path $env:TEMP 'orange-jarhost-sources.txt'
$sources | ForEach-Object { '"' + ($_ -replace '\\', '/') + '"' } |
  Set-Content -Path $argFile -Encoding ascii
& $javac -encoding UTF-8 -cp $depsGlob -d $classes "@$argFile"
if ($LASTEXITCODE -ne 0) { throw 'jar host compile failed' }

$stage = 'patch-org-json'
# org.json getString 改安卓宽松语义（数字转字符串，金牌影视 vodId 数字报错
# JSONObject["vodId"] is not a string），补丁类进 host.jar 覆盖 deps 上游类；
# 工具自带断言自检（数字/布尔/字符串），失败构建停下。
$toolsClasses = Join-Path $env:TEMP 'orange-jarhost-tools'
if (Test-Path $toolsClasses) { Remove-Item $toolsClasses -Recurse -Force }
New-Item -ItemType Directory -Force -Path $toolsClasses | Out-Null
$patchSrc = Join-Path $javaDir 'tools-src\orange\tools\PatchOrgJson.java'
& $javac -encoding UTF-8 -cp $depsGlob -d $toolsClasses $patchSrc
if ($LASTEXITCODE -ne 0) { throw 'PatchOrgJson compile failed' }
$javaBuild = (Get-Command java -ErrorAction Stop).Source
$jsonJar = Get-ChildItem (Join-Path $javaDir 'deps') -Filter 'json-*.jar' | Select-Object -First 1
if (-not $jsonJar) { throw 'org.json dep jar not found in deps' }
& $javaBuild -cp "$toolsClasses;$(Join-Path $javaDir 'deps')\*" orange.tools.PatchOrgJson $jsonJar.FullName $classes
if ($LASTEXITCODE -ne 0) { throw 'org.json getString patch failed' }
Remove-Item $toolsClasses -Recurse -Force

$stage = 'pack-host'
New-Item -ItemType Directory -Force -Path $hostOut | Out-Null
& $jarTool --create --file (Join-Path $hostOut 'host.jar') -C $classes .
if ($LASTEXITCODE -ne 0) { throw 'host.jar pack failed' }
Copy-Item (Join-Path $javaDir 'deps') (Join-Path $hostOut 'deps') -Recurse
if (Test-Path (Join-Path $javaDir 'LICENSES.md')) {
  Copy-Item (Join-Path $javaDir 'LICENSES.md') (Join-Path $hostOut 'LICENSES.md')
}

$stage = 'jlink'
# ---- jlink 精简运行时 ----
# 模块按蜘蛛实际引用选：desktop 给 AWT/ImageIO（验证码/图片处理），
# sql/xml/naming/scripting/net.http 是常见蜘蛛依赖，crypto.ec 给 https 椭圆曲线。
# jdk.zipfs 是 jar: 文件系统提供者，肥猫等爬虫会用 FileSystems 打开 jar，
# 缺了真机报 IOException: cant find zipfs support（2026-12-25 真机确认）。
if (Test-Path $runtime) { Remove-Item $runtime -Recurse -Force }
$modules = 'java.base,java.desktop,java.logging,java.management,java.naming,' +
  'java.net.http,java.scripting,java.security.jgss,java.sql,java.xml,' +
  'jdk.crypto.ec,jdk.unsupported,jdk.naming.dns,jdk.zipfs'
& $jlink --add-modules $modules --strip-debug --no-header-files --no-man-pages `
  --compress=2 --output $runtime
if ($LASTEXITCODE -ne 0) { throw 'jlink failed' }

$stage = 'ping'
# 验活：精简运行时能起宿主并回 ping
$javaExe = Join-Path $runtime 'bin\java.exe'
$moduleList = (& $javaExe --list-modules) -join "`n"
if ($moduleList -notmatch '(?m)^jdk\.zipfs@') { throw 'jdk.zipfs missing from jlink runtime' }
Write-Host 'jdk.zipfs present'
$cp = "$(Join-Path $hostOut 'host.jar');$(Join-Path $hostOut 'deps')\*"
$psi = [System.Diagnostics.ProcessStartInfo]::new()
$psi.FileName = $javaExe
$psi.Arguments = "-Dfile.encoding=UTF-8 -cp `"$cp`" orange.jarhost.JarHost"
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.UseShellExecute = $false
$proc = [System.Diagnostics.Process]::Start($psi)
$proc.StandardInput.WriteLine('{"id":1,"type":"ping"}')
$proc.StandardInput.Close()
$out = $proc.StandardOutput.ReadToEnd()
$err = $proc.StandardError.ReadToEnd()
$proc.WaitForExit(30000) | Out-Null
Write-Host "jar host ping: $out $err"
if ($out -notmatch '"ok":true') { throw "jar host ping check failed out=[$out] err=[$err] exit=$($proc.ExitCode)" }

$size = (Get-ChildItem $runtime -Recurse -File | Measure-Object Length -Sum).Sum
Write-Host ("Java runtime ready: {0} ({1:N1} MB)" -f $runtime, ($size / 1MB))
