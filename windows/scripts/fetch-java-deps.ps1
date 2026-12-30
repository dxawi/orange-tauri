# 下载 jar 宿主依赖到 windows/java/deps（公开仓不存二进制 jar，CI 现场从 Maven Central 拉）。
# 清单与许可证见 windows/java/LICENSES.md。
$ErrorActionPreference = 'Stop'
$depsDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'java\deps'
New-Item -ItemType Directory -Force -Path $depsDir | Out-Null
$base = 'https://repo1.maven.org/maven2'
$jars = @(
  'de/femtopedia/dex2jar/dex-translator/2.4.39/dex-translator-2.4.39.jar',
  'de/femtopedia/dex2jar/dex-reader/2.4.39/dex-reader-2.4.39.jar',
  'de/femtopedia/dex2jar/dex-reader-api/2.4.39/dex-reader-api-2.4.39.jar',
  'de/femtopedia/dex2jar/dex-ir/2.4.39/dex-ir-2.4.39.jar',
  'org/ow2/asm/asm/9.11.1/asm-9.11.1.jar',
  'org/ow2/asm/asm-tree/9.11.1/asm-tree-9.11.1.jar',
  'org/ow2/asm/asm-commons/9.11.1/asm-commons-9.11.1.jar',
  'com/squareup/okhttp3/okhttp/4.12.0/okhttp-4.12.0.jar',
  'com/squareup/okio/okio-jvm/3.6.0/okio-jvm-3.6.0.jar',
  'org/jetbrains/kotlin/kotlin-stdlib/1.9.20/kotlin-stdlib-1.9.20.jar',
  'org/jetbrains/annotations/13.0/annotations-13.0.jar',
  'com/google/code/gson/gson/2.11.0/gson-2.11.0.jar',
  'org/json/json/20240303/json-20240303.jar',
  'org/jsoup/jsoup/1.18.1/jsoup-1.18.1.jar'
)
foreach ($j in $jars) {
  $name = Split-Path $j -Leaf
  $out = Join-Path $depsDir $name
  if (-not (Test-Path $out)) {
    Write-Host "download $name"
    Invoke-WebRequest -Uri "$base/$j" -OutFile $out
  }
}
# 图标：公开仓以 base64 文本存，CI 解码回 png
$iconB64 = Join-Path (Split-Path -Parent $PSScriptRoot) 'assets\icon.png.b64'
$iconPng = Join-Path (Split-Path -Parent $PSScriptRoot) 'assets\icon.png'
if ((Test-Path $iconB64) -and -not (Test-Path $iconPng)) {
  [IO.File]::WriteAllBytes($iconPng, [Convert]::FromBase64String((Get-Content $iconB64 -Raw)))
  Write-Host 'icon.png decoded'
}
Write-Host 'java deps ready'
