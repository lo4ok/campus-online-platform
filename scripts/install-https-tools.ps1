$ErrorActionPreference = "Stop"
# Windows PowerShell 5.1 needs TLS 1.2 for GitHub HTTPS downloads.
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Root = Split-Path -Parent $PSScriptRoot
$Tools = Join-Path $Root "tools"
New-Item -ItemType Directory -Force -Path $Tools | Out-Null
$Headers = @{ "User-Agent" = "Campus-Local-HTTPS-Setup"; "Accept" = "application/vnd.github+json" }

function Get-LatestAssetUrl([string]$Repo, [string]$Pattern) {
    $Release = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers $Headers
    $Asset = $Release.assets | Where-Object { $_.name -match $Pattern } | Select-Object -First 1
    if (-not $Asset) { throw "Could not find a matching Windows AMD64 release asset for $Repo." }
    return $Asset.browser_download_url
}

Write-Host "Downloading Caddy (official GitHub release)..."
$CaddyUrl = Get-LatestAssetUrl "caddyserver/caddy" "windows_amd64\.zip$"
$CaddyZip = Join-Path $env:TEMP "campus-caddy.zip"
$CaddyTemp = Join-Path $env:TEMP "campus-caddy-extract"
Invoke-WebRequest -UseBasicParsing -Uri $CaddyUrl -OutFile $CaddyZip
if (Test-Path $CaddyTemp) { Remove-Item $CaddyTemp -Recurse -Force }
Expand-Archive -LiteralPath $CaddyZip -DestinationPath $CaddyTemp -Force
$CaddyExe = Get-ChildItem -LiteralPath $CaddyTemp -Filter "caddy.exe" -Recurse | Select-Object -First 1
if (-not $CaddyExe) { throw "caddy.exe was not found in the downloaded archive." }
Copy-Item -LiteralPath $CaddyExe.FullName -Destination (Join-Path $Tools "caddy.exe") -Force

Write-Host "Downloading mkcert (official GitHub release)..."
$MkcertUrl = Get-LatestAssetUrl "FiloSottile/mkcert" "windows-amd64\.exe$"
Invoke-WebRequest -UseBasicParsing -Uri $MkcertUrl -OutFile (Join-Path $Tools "mkcert.exe")

Write-Host "Tools installed:" -ForegroundColor Green
& (Join-Path $Tools "caddy.exe") version
& (Join-Path $Tools "mkcert.exe") -version
