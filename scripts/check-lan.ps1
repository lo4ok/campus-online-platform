$ErrorActionPreference = 'Continue'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Root

function Read-EnvFile {
    $values = @{}
    if (Test-Path '.env') {
        foreach ($line in Get-Content '.env') {
            if ($line.TrimStart().StartsWith('#')) { continue }
            if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$') {
                $value = $matches[2].Trim()
                if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))) {
                    $value = $value.Substring(1, $value.Length - 2)
                }
                $values[$matches[1]] = $value
            }
        }
    }
    return $values
}

function Test-LocalTcpPort([int]$Port) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $async = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
        if (-not $async.AsyncWaitHandle.WaitOne(900)) { return $false }
        $client.EndConnect($async)
        return $true
    } catch { return $false }
    finally { $client.Close() }
}

$envValues = Read-EnvFile
$lanIp = $envValues['LAN_IP']
if (-not $lanIp) {
    $candidate = Get-NetIPConfiguration | Where-Object { $_.NetAdapter.Status -eq 'Up' -and $_.IPv4DefaultGateway } |
        ForEach-Object { $_.IPv4Address.IPAddress } |
        Where-Object { $_ -and $_ -notlike '127.*' -and $_ -notlike '169.254.*' } |
        Select-Object -First 1
    $lanIp = $candidate
}

Write-Host ''
Write-Host '=== CAMPUS LAN CHECK ===' -ForegroundColor Cyan
Write-Host "Project: $Root"
Write-Host "HTTPS_ENABLED: $($envValues['HTTPS_ENABLED'])"
Write-Host "LAN_IP in .env: $($envValues['LAN_IP'])"
if ($lanIp) {
    Write-Host "LAN URL: https://${lanIp}:8443" -ForegroundColor Green
    Write-Host "API check on phone: https://${lanIp}:8443/api/me"
} else {
    Write-Warning 'No LAN IPv4 address detected. Run ipconfig and setup-lan-https.bat with the correct IPv4.'
}

Write-Host ''
Write-Host 'Active network profiles:' -ForegroundColor Cyan
try {
    Get-NetConnectionProfile | Select-Object InterfaceAlias, NetworkCategory, IPv4Connectivity | Format-Table -AutoSize
} catch { Write-Warning 'Could not read Windows network profiles.' }

Write-Host 'Local TCP listeners:' -ForegroundColor Cyan
$ports = @(
    @{ Name = 'Express backend (internal)'; Port = 3000 },
    @{ Name = 'LiveKit API (internal)'; Port = 7880 },
    @{ Name = 'LiveKit TCP media fallback'; Port = 7881 },
    @{ Name = 'Caddy HTTPS/WSS'; Port = 8443 }
)
foreach ($item in $ports) {
    $ok = Test-LocalTcpPort $item.Port
    $label = if ($ok) { 'LISTENING' } else { 'NOT LISTENING' }
    $color = if ($ok) { 'Green' } else { 'Yellow' }
    Write-Host (('{0,-34} TCP {1,-5} {2}' -f $item.Name, $item.Port, $label)) -ForegroundColor $color
}

Write-Host ''
Write-Host 'Firewall rules:' -ForegroundColor Cyan
foreach ($ruleName in @('Campus HTTPS LAN 8443', 'Campus LiveKit TCP fallback LAN', 'Campus LiveKit media UDP LAN')) {
    $rule = Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Where-Object { $_.Enabled -eq 'True' } | Select-Object -First 1
    $label = if ($rule) { 'ENABLED' } else { 'NOT FOUND / DISABLED' }
    $color = if ($rule) { 'Green' } else { 'Yellow' }
    Write-Host (('{0,-38} {1}' -f $ruleName, $label)) -ForegroundColor $color
}

if ($lanIp -and $envValues['HTTPS_ENABLED'] -eq 'true') {
    Write-Host ''
    Write-Host 'HTTPS API self-test:' -ForegroundColor Cyan
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri "https://${lanIp}:8443/api/me" -TimeoutSec 5
        Write-Host "HTTP $($response.StatusCode) from Caddy/Express" -ForegroundColor Green
    } catch {
        Write-Warning "HTTPS API self-test failed: $($_.Exception.Message)"
    }
}

Write-Host ''
Write-Host 'Required files:' -ForegroundColor Cyan
foreach ($file in @('Caddyfile', 'tools/caddy.exe', 'tools/mkcert.exe', 'certs/campus.pem', 'certs/campus-key.pem', 'certs/rootCA.crt')) {
    $exists = Test-Path (Join-Path $Root $file)
    $label = if ($exists) { 'OK' } else { 'MISSING' }
    $color = if ($exists) { 'Green' } else { 'Yellow' }
    Write-Host (('{0,-28} {1}' -f $file, $label)) -ForegroundColor $color
}

Write-Host ''
Write-Host 'Next checks from each client device:' -ForegroundColor Cyan
Write-Host '1. The device must be on the same trusted LAN/Wi-Fi (not Guest Wi-Fi).'
Write-Host '2. Open the LAN URL printed above; install certs/rootCA.crt on Android first.'
Write-Host '3. In browser console check: window.isSecureContext and typeof navigator.mediaDevices?.getUserMedia'
Write-Host '4. For media, allow TCP 7881 and UDP 50000-60000 from LocalSubnet.'
Write-Host ''
