$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Root

function Get-EnvValue([string]$Name) {
    $line = Select-String -LiteralPath '.env' -Pattern (('^\s*' + [regex]::Escape($Name) + '\s*=') ) | Select-Object -First 1
    if (-not $line) { return '' }
    $value = ($line.Line -split '=', 2)[1].Trim()
    if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))) {
        $value = $value.Substring(1, $value.Length - 2)
    }
    return $value
}

$LanIp = Get-EnvValue 'LAN_IP'
if (-not $LanIp) { throw 'LAN_IP is empty in .env. Run setup-lan-https.bat.' }
$ParsedIp = [System.Net.IPAddress]::Any
if (-not [System.Net.IPAddress]::TryParse($LanIp, [ref]$ParsedIp) -or $ParsedIp.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) {
    throw "LAN_IP is not a valid IPv4 address: $LanIp"
}

$Caddy = Join-Path $Root 'tools\caddy.exe'
$Cert = Join-Path $Root 'certs\campus.pem'
$Key = Join-Path $Root 'certs\campus-key.pem'
$CaddyfilePath = Join-Path $Root 'Caddyfile'
foreach ($file in @($Caddy, $Cert, $Key)) {
    if (-not (Test-Path -LiteralPath $file)) { throw "Required HTTPS file is missing: $file. Run setup-lan-https.bat." }
}

$CertCaddy = $Cert.Replace('\', '/')
$KeyCaddy = $Key.Replace('\', '/')
$Content = @"
https://${LanIp}:8443, https://localhost:8443 {
    tls "$CertCaddy" "$KeyCaddy"

    # LiveKit JS SDK 2.x uses /rtc or /rtc/v1 and may call /twirp endpoints.
    # Caddy reverse_proxy supports WebSocket upgrades automatically.
    route {
        @livekit path /rtc /rtc/* /twirp /twirp/*
        reverse_proxy @livekit 127.0.0.1:7880
        reverse_proxy 127.0.0.1:3000
    }
}
"@

$OldContent = if (Test-Path -LiteralPath $CaddyfilePath) { [System.IO.File]::ReadAllText($CaddyfilePath) } else { '' }
if ($OldContent -ne $Content) {
    if ($OldContent) {
        $Backup = "$CaddyfilePath.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
        Copy-Item -LiteralPath $CaddyfilePath -Destination $Backup -Force
        Write-Host "Previous Caddyfile backed up: $Backup"
    }
    [System.IO.File]::WriteAllText($CaddyfilePath, $Content, [System.Text.UTF8Encoding]::new($false))
    Write-Host 'Caddyfile updated with the complete LiveKit WebSocket routes.'
} else {
    Write-Host 'Caddyfile already contains the required LiveKit routes.'
}

& $Caddy validate --config $CaddyfilePath --adapter caddyfile
if ($LASTEXITCODE -ne 0) { throw 'Caddyfile validation failed.' }
