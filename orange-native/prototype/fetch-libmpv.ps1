# 获取钉版本 LGPL libmpv（zhongfly/mpv-winbuild），校验含 D3D11 render 头文件。
# 用法：pwsh prototype/fetch-libmpv.ps1 [-Tag 2026-12-31-26d96d4092]
param([string]$Tag = "2026-12-31-26d96d4092")
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$libDir = Join-Path $root "prototype/lib"
New-Item -ItemType Directory -Force $libDir | Out-Null

$api = "https://api.github.com/repos/zhongfly/mpv-winbuild/releases/tags/$Tag"
$release = Invoke-RestMethod -Uri $api -Headers @{ "User-Agent" = "orange-native" }
$asset = $release.assets | Where-Object { $_.name -match '^mpv-dev-lgpl-x86_64-.*\.7z$' } | Select-Object -First 1
if (-not $asset) {
    $names = ($release.assets | ForEach-Object name) -join ", "
    throw "该版本没有 mpv-dev-lgpl 资产（LGPL 构建可能未随每日版发布）。资产列表：$names"
}
Write-Host "下载 $($asset.name)"
$archive = Join-Path $libDir $asset.name
Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $archive
$hash = (Get-FileHash $archive -Algorithm SHA256).Hash.ToLower()
Write-Host "sha256=$hash"
"$hash  $($asset.name)" | Set-Content (Join-Path $libDir "libmpv.sha256")

$extract = Join-Path $libDir "extract"
if (Test-Path $extract) { Remove-Item -Recurse -Force $extract }
# GitHub windows runner 自带 7z
& 7z x $archive "-o$extract" -y | Out-Null
$dll = Get-ChildItem -Recurse $extract -Filter "libmpv-2.dll" | Select-Object -First 1
if (-not $dll) { throw "包里没有 libmpv-2.dll" }
$header = Get-ChildItem -Recurse $extract -Filter "render_d3d11.h" | Select-Object -First 1
if (-not $header) { throw "包里没有 render_d3d11.h：此构建无 D3D11 render API（需 mpv 0.42+），原型门槛不通过，停。" }
Copy-Item $dll.FullName (Join-Path $libDir "libmpv-2.dll") -Force
Write-Host "libmpv-2.dll 就绪，含 render_d3d11.h"
