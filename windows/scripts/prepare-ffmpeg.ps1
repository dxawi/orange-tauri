# 准备内置 ffmpeg（构建 exe 前在 Windows 上跑，CI 自动执行）。
# 网盘 4K 文件多为 MKV/HEVC，Chromium 解不了，靠它转 H264 HLS 兜底。
# 用 gyan.dev essentials 静态构建（GPLv3，含 libx264），只取 ffmpeg.exe
# 和 LICENSE，electron-builder extraResources 带进 exe。
$ErrorActionPreference = 'Stop'
$url = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip'
$root = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $root 'ffmpeg-runtime'
$zip = Join-Path $env:TEMP 'ffmpeg-release-essentials.zip'
$extract = Join-Path $env:TEMP 'ffmpeg-extract'

if (Test-Path $runtime) { Remove-Item $runtime -Recurse -Force }
if (Test-Path $extract) { Remove-Item $extract -Recurse -Force }
Write-Host "Downloading $url"
Invoke-WebRequest -Uri $url -OutFile $zip
Expand-Archive -Path $zip -DestinationPath $extract -Force

$exe = Get-ChildItem $extract -Recurse -Filter 'ffmpeg.exe' | Select-Object -First 1
if (-not $exe) { throw 'ffmpeg.exe not found in archive' }
New-Item -ItemType Directory -Force -Path $runtime | Out-Null
Copy-Item $exe.FullName (Join-Path $runtime 'ffmpeg.exe')
$license = Get-ChildItem $extract -Recurse -Filter 'LICENSE' | Select-Object -First 1
if ($license) { Copy-Item $license.FullName (Join-Path $runtime 'LICENSE') }

# 验活：能跑且带 libx264（转码兜底靠它）
$encoders = & (Join-Path $runtime 'ffmpeg.exe') -hide_banner -encoders
if ($LASTEXITCODE -ne 0) { throw 'bundled ffmpeg run check failed' }
if (-not ($encoders -match 'libx264')) { throw 'bundled ffmpeg missing libx264' }
Write-Host "FFmpeg runtime ready: $runtime"
