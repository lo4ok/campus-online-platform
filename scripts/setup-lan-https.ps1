param([string]$LanIp = "")
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Root

function Set-EnvValue([string]$Text, [string]$Name, [string]$Value) {
    $Pattern = "(?m)^\s*" + [regex]::Escape($Name) + "=.*$"
    $Replacement = "$Name=$Value"
    if ([regex]::IsMatch($Text, $Pattern)) { return [regex]::Replace($Text, $Pattern, [System.Text.RegularExpressions.MatchEvaluator]{ param($m) $Replacement }) }
    return ($Text.TrimEnd() + "`r`n" + $Replacement + "`r`n")
}

try {
    if (-not (Test-Path ".env")) { Copy-Item ".env.example" ".env" }
    $EnvText = [System.IO.File]::ReadAllText((Join-Path $Root ".env"), [System.Text.Encoding]::UTF8)

    if ([string]::IsNullOrWhiteSpace($LanIp)) {
        $Candidates = Get-NetIPConfiguration | Where-Object { $_.NetAdapter.Status -eq "Up" -and $_.IPv4DefaultGateway } |
            ForEach-Object { $_.IPv4Address.IPAddress } |
            Where-Object { $_ -and $_ -notlike "127.*" -and $_ -notlike "169.254.*" } |
            Select-Object -Unique
        if (-not $Candidates) { throw "No active LAN IPv4 address was found. Pass it as -LanIp, e.g. -LanIp 192.168.1.72." }
        Write-Host "Detected LAN IPv4 address(es): $($Candidates -join ', ')"
        $LanIp = Read-Host "Enter the IPv4 address this phone will use (default $($Candidates[0]))"
        if ([string]::IsNullOrWhiteSpace($LanIp)) { $LanIp = $Candidates[0] }
    }
    $ParsedIp = [System.Net.IPAddress]::Any
    if (-not [System.Net.IPAddress]::TryParse($LanIp, [ref]$ParsedIp) -or $ParsedIp.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) {
        throw "LAN_IP must be a valid IPv4 address. Received: $LanIp"
    }

    $Caddy = Join-Path $Root "tools\caddy.exe"
    $Mkcert = Join-Path $Root "tools\mkcert.exe"
    if (-not (Test-Path $Caddy) -or -not (Test-Path $Mkcert)) {
        Write-Host "Caddy or mkcert is missing. Downloading the official Windows AMD64 builds..."
        & (Join-Path $PSScriptRoot "install-https-tools.ps1")
        if ($LASTEXITCODE -ne 0) { throw "Could not install Caddy/mkcert tools." }
    }
    if (-not (Test-Path $Caddy) -or -not (Test-Path $Mkcert)) { throw "Place caddy.exe and mkcert.exe in the tools folder, then run setup again." }

    New-Item -ItemType Directory -Force -Path "certs", "logs" | Out-Null
    Write-Host "Installing a local development CA in the Windows user trust store..."
    & $Mkcert -install
    if ($LASTEXITCODE -ne 0) { throw "mkcert -install failed. Run this script as the current Windows user; if needed, try PowerShell as Administrator." }

    $CertFile = Join-Path $Root "certs\campus.pem"
    $KeyFile = Join-Path $Root "certs\campus-key.pem"
    & $Mkcert -cert-file $CertFile -key-file $KeyFile $LanIp "localhost" "127.0.0.1"
    if ($LASTEXITCODE -ne 0) { throw "mkcert could not generate a certificate for $LanIp." }

    $CaRoot = (& $Mkcert -CAROOT).Trim()
    $RootCa = Join-Path $CaRoot "rootCA.pem"
    if (-not (Test-Path $RootCa)) { throw "mkcert rootCA.pem was not found at $RootCa." }
    Copy-Item $RootCa (Join-Path $Root "certs\rootCA.pem") -Force
    Copy-Item $RootCa (Join-Path $Root "certs\rootCA.crt") -Force

    $CertCaddy = $CertFile.Replace('\','/')
    $KeyCaddy = $KeyFile.Replace('\','/')
    $Caddyfile = @"
https://${LanIp}:8443, https://localhost:8443 {
    tls "$CertCaddy" "$KeyCaddy"

    # LiveKit JS SDK 2.x can use /rtc, /rtc/v1 and /twirp endpoints.
    # Caddy reverse_proxy preserves WebSocket upgrades automatically.
    route {
        @livekit path /rtc /rtc/* /twirp /twirp/*
        reverse_proxy @livekit 127.0.0.1:7880
        # Website pages and REST API are served by Express.
        reverse_proxy 127.0.0.1:3000
    }
}
"@
    [System.IO.File]::WriteAllText((Join-Path $Root "Caddyfile"), $Caddyfile, [System.Text.UTF8Encoding]::new($false))

    $EnvText = Set-EnvValue $EnvText "HOST" "127.0.0.1"
    $EnvText = Set-EnvValue $EnvText "PORT" "3000"
    $EnvText = Set-EnvValue $EnvText "HTTPS_ENABLED" "true"
    $EnvText = Set-EnvValue $EnvText "LAN_IP" $LanIp
    $EnvText = Set-EnvValue $EnvText "COOKIE_SECURE" "true"
    $EnvText = Set-EnvValue $EnvText "TRUST_PROXY" "true"
    $EnvText = Set-EnvValue $EnvText "LIVEKIT_URL" "wss://${LanIp}:8443"
    $EnvText = Set-EnvValue $EnvText "LIVEKIT_INTERNAL_URL" "http://127.0.0.1:7880"
    [System.IO.File]::WriteAllText((Join-Path $Root ".env"), $EnvText, [System.Text.UTF8Encoding]::new($false))

    # Tell LiveKit which LAN interface address to advertise in ICE candidates.
    $LiveKitYamlPath = Join-Path $Root "config\livekit.yaml"
    $LiveKitYaml = [System.IO.File]::ReadAllText($LiveKitYamlPath, [System.Text.Encoding]::UTF8)
    if ([regex]::IsMatch($LiveKitYaml, '(?m)^\s*node_ip\s*:')) {
        $LiveKitYaml = [regex]::Replace($LiveKitYaml, '(?m)^\s*node_ip\s*:.*$', "  node_ip: $LanIp")
    }
    else {
        $LiveKitYaml = [regex]::Replace($LiveKitYaml, '(?m)^(\s*use_external_ip\s*:\s*false\s*)$', "`$1`r`n  node_ip: $LanIp")
    }
    [System.IO.File]::WriteAllText($LiveKitYamlPath, $LiveKitYaml, [System.Text.UTF8Encoding]::new($false))

    Write-Host "Validating Caddy configuration..."
    & $Caddy validate --config (Join-Path $Root "Caddyfile") --adapter caddyfile
    if ($LASTEXITCODE -ne 0) { throw "Caddyfile validation failed." }

    Write-Host "" 
    Write-Host "HTTPS configuration created successfully." -ForegroundColor Green
    Write-Host "Website: https://${LanIp}:8443"
    Write-Host "LiveKit WSS: wss://${LanIp}:8443"
    Write-Host "Android CA certificate: $Root\certs\rootCA.crt"
    Write-Host "IMPORTANT: Copy only rootCA.crt to Android. NEVER copy rootCA-key.pem."
    Write-Host "Next run scripts\allow-lan-https-firewall.ps1 as Administrator, then start-local.bat."
}
catch {
    Write-Host "HTTPS SETUP ERROR: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
