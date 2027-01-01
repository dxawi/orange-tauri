# 获取钉版本 LGPL libmpv：mpv 官方 v0.42.0 发布资产（x86_64 LGPL）。
# 官方发布说明：libmpv-2.dll + import library + headers，LGPLv3（-Dgpl=false），
# 且 0.42 新增 D3D11 render API backend。zhongfly 每日包的头文件清单未跟上
# （缺 render_d3d11.h）且只保留 30 天，不再用。
# 用法：pwsh prototype/fetch-libmpv.ps1 [-Version v0.42.0]
param([string]$Version = "v0.42.0")
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$libDir = Join-Path $root "prototype/lib"
New-Item -ItemType Directory -Force $libDir | Out-Null

$name = "libmpv-$Version-x86_64-w64-mingw32-lgpl.zip"
$url = "https://github.com/mpv-player/mpv/releases/download/$Version/$name"
Write-Host "下载 $url"
$archive = Join-Path $libDir $name
Invoke-WebRequest -Uri $url -OutFile $archive
$hash = (Get-FileHash $archive -Algorithm SHA256).Hash.ToLower()
Write-Host "sha256=$hash"
"$hash  $name" | Set-Content (Join-Path $libDir "libmpv.sha256")

$extract = Join-Path $libDir "extract"
if (Test-Path $extract) { Remove-Item -Recurse -Force $extract }
Expand-Archive -Path $archive -DestinationPath $extract -Force

$dlls = Get-ChildItem -Recurse $extract -Filter "*.dll"
$dll = $dlls | Where-Object { $_.Name -eq "libmpv-2.dll" } | Select-Object -First 1
if (-not $dll) {
    $names = (Get-ChildItem -Recurse $extract | ForEach-Object FullName) -join "`n"
    throw "官方包里没有 libmpv-2.dll。包内容：`n$names"
}
# 头文件只作核查记录：C# P/Invoke 常量手写，不依赖头文件编译；
# D3D11 后端是否编入由运行时 mpv_render_context_create(d3d11) 判定，
# 缺头文件不再误杀构建（zhongfly 包就是这样误杀的）。
$headers = Get-ChildItem -Recurse $extract -Filter "*.h" | ForEach-Object Name
Write-Host "包内头文件：$($headers -join ', ')"
if ($headers -contains "render_d3d11.h") {
    Write-Host "含 render_d3d11.h，D3D11 render API 头文件就绪"
} else {
    Write-Warning "包内无 render_d3d11.h；继续，运行时校验 API>=2.6 与 d3d11 render context"
}
foreach ($d in $dlls) { Copy-Item $d.FullName (Join-Path $libDir $d.Name) -Force }
Write-Host "libmpv 就绪：$(($dlls | ForEach-Object Name) -join ', ')"
