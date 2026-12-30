# 准备内置 Python 运行时（构建 exe 前在 Windows 上跑，CI 自动执行）。
# 下载 python.org 官方 embeddable 包解压到 windows/python-runtime，
# 再用构建机 Python 的 pip 把蜘蛛常用包装进它的 Lib/site-packages。
# 打包时 electron-builder extraResources 把 python-runtime 带进 exe，
# 用户不用自己装 Python。包清单与手机版 Chaquopy 一致。
$ErrorActionPreference = 'Stop'
$version = '3.12.10'
$url = "https://www.python.org/ftp/python/$version/python-$version-embed-amd64.zip"
$root = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $root 'python-runtime'
$zip = Join-Path $env:TEMP "python-$version-embed-amd64.zip"

if (Test-Path $runtime) { Remove-Item $runtime -Recurse -Force }
Write-Host "Downloading $url"
Invoke-WebRequest -Uri $url -OutFile $zip
Expand-Archive -Path $zip -DestinationPath $runtime -Force

# embeddable 包的 ._pth 限定 sys.path：加上 site-packages 才能 import 第三方包
$pth = Join-Path $runtime 'python312._pth'
@"
python312.zip
.
Lib\site-packages
"@ | Set-Content -Path $pth -Encoding ascii

$sitePackages = Join-Path $runtime 'Lib\site-packages'
New-Item -ItemType Directory -Force -Path $sitePackages | Out-Null
python -m pip install --no-cache-dir --target $sitePackages `
  requests beautifulsoup4 lxml pycryptodome
if ($LASTEXITCODE -ne 0) { throw 'pip install failed' }

# 瘦身：删缓存/测试/自检（蜘蛛用不到），exe 更小、免安装版每次启动解压更快
Get-ChildItem $runtime -Recurse -Directory -Filter '__pycache__' |
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
foreach ($junk in @('Lib\site-packages\Crypto\SelfTest',
                    'Lib\site-packages\bs4\tests',
                    'Lib\site-packages\lxml\tests')) {
  $junkPath = Join-Path $runtime $junk
  if (Test-Path $junkPath) { Remove-Item $junkPath -Recurse -Force }
}
Get-ChildItem $runtime -Recurse -Filter '*.pyc' |
  Remove-Item -Force -ErrorAction SilentlyContinue

# 验活：内置运行时能 import 蜘蛛常用包
& (Join-Path $runtime 'python.exe') -c "import requests, bs4, lxml, Crypto; print('python runtime ok')"
if ($LASTEXITCODE -ne 0) { throw 'bundled python import check failed' }
Write-Host "Python runtime ready: $runtime"
