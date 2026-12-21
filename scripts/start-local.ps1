$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Root

function Write-Section([string]$Text) {
    Write-Host ''
    Write-Host ("=== {0} ===" -f $Text) -ForegroundColor Cyan
}

function Test-TcpPort([string]$HostName = '127.0.0.1', [int]$Port = 3000) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $async = $client.BeginConnect($HostName, $Port, $null, $null)
        if (-not $async.AsyncWaitHandle.WaitOne(900)) { return $false }
        $client.EndConnect($async)
        return $true
    } catch { return $false }
    finally { $client.Close() }
}

function Get-PortOwner([int]$Port) {
    try {
        $connection = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $connection) { return $null }
        return Get-CimInstance Win32_Process -Filter ("ProcessId = {0}" -f $connection.OwningProcess) -ErrorAction SilentlyContinue
    } catch { return $null }
}

function Get-EnvValue([string]$Name) {
    $line = Select-String -LiteralPath '.env' -Pattern (('^\s*' + [regex]::Escape($Name) + '\s*=') ) | Select-Object -First 1
    if (-not $line) { return '' }
    $value = ($line.Line -split '=', 2)[1].Trim()
    if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))) {
        $value = $value.Substring(1, $value.Length - 2)
    }
    return $value
}

function Read-EnvFile {
    $values = @{}
    foreach ($line in Get-Content -LiteralPath '.env') {
        if ($line.TrimStart().StartsWith('#')) { continue }
        if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$') {
            $value = $matches[2].Trim()
            if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))) {
                $value = $value.Substring(1, $value.Length - 2)
            }
            $values[$matches[1]] = $value
        }
    }
    return $values
}

function Invoke-SetupLanHttps {
    Write-Section 'HTTPS setup for local network'
    Write-Host 'The setup script will install Caddy/mkcert if necessary, create a local certificate and update .env.'
    & powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'setup-lan-https.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'HTTPS setup failed. Read the setup error above.' }
}

function Ensure-FirewallRules {
    $names = @('Campus HTTPS LAN 8443', 'Campus LiveKit TCP fallback LAN', 'Campus LiveKit media UDP LAN')
    $missing = @()
    foreach ($name in $names) {
        $rule = Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue | Where-Object { $_.Enabled -eq 'True' } | Select-Object -First 1
        if (-not $rule) { $missing += $name }
    }
    if ($missing.Count -eq 0) {
        Write-Host 'Firewall rules are already enabled for the private LAN.' -ForegroundColor Green
        return
    }

    Write-Host 'Firewall rules are missing. Windows will ask for administrator approval (UAC).' -ForegroundColor Yellow
    $firewallScript = Join-Path $PSScriptRoot 'allow-lan-https-firewall.ps1'
    try {
        $argumentLine = '-NoLogo -NoProfile -ExecutionPolicy Bypass -File "' + $firewallScript + '"'
        $elevated = Start-Process -FilePath 'powershell.exe' -ArgumentList $argumentLine -Verb RunAs -Wait -PassThru
        if ($elevated.ExitCode -ne 0) {
            Write-Warning 'Firewall rules were not created. You can run scripts\allow-lan-https-firewall.ps1 as Administrator later.'
        }
    } catch {
        Write-Warning 'Administrator approval was not granted. The site can run locally, but other LAN devices may not connect.'
    }
}

function Set-LiveKitLanIp([string]$LanIp) {
    if (-not $LanIp) { return }
    $yamlPath = Join-Path $Root 'config\livekit.yaml'
    if (-not (Test-Path -LiteralPath $yamlPath)) { throw 'config\livekit.yaml was not found.' }
    $yaml = [System.IO.File]::ReadAllText($yamlPath, [System.Text.Encoding]::UTF8)
    $originalYaml = $yaml
    if ([regex]::IsMatch($yaml, '(?m)^\s*node_ip\s*:')) {
        $yaml = [regex]::Replace($yaml, '(?m)^\s*node_ip\s*:.*$', "  node_ip: $LanIp")
    } else {
        $yaml = [regex]::Replace($yaml, '(?m)^(\s*use_external_ip\s*:\s*false\s*)$', "`$1`r`n  node_ip: $LanIp")
        if (-not $yaml.Contains("node_ip: $LanIp")) {
            $yaml += "`r`nrtc:`r`n  node_ip: $LanIp`r`n"
        }
    }
    if ($yaml -ne $originalYaml) {
        [System.IO.File]::WriteAllText($yamlPath, $yaml, [System.Text.UTF8Encoding]::new($false))
        Write-Host "LiveKit ICE address updated to $LanIp."
    } else {
        Write-Host "LiveKit ICE address already matches $LanIp."
    }
}

try {
    Write-Section 'Node.js'
    $nodeCommand = Get-Command 'node.exe' -ErrorAction SilentlyContinue
    if (-not $nodeCommand) { $nodeCommand = Get-Command 'node' -ErrorAction SilentlyContinue }
    if (-not $nodeCommand) { throw 'Node.js is not installed. Install Node.js 22.13 or newer from https://nodejs.org/.' }
    $nodeExe = $nodeCommand.Source
    $nodeVersionText = (& $nodeExe -p 'process.versions.node').Trim()
    if ($LASTEXITCODE -ne 0) { throw 'Unable to read the Node.js version.' }
    if ([version]$nodeVersionText -lt [version]'22.13.0') { throw "Node.js 22.13 or newer is required. Installed: $nodeVersionText" }
    Write-Host "Node.js $nodeVersionText detected." -ForegroundColor Green

    Write-Section 'Project files and environment'
    if (-not (Test-Path -LiteralPath '.env')) {
        Copy-Item -LiteralPath '.env.example' -Destination '.env'
        Write-Host 'Created .env from .env.example.'
    }
    $envPath = Join-Path $Root '.env'
    $envText = [System.IO.File]::ReadAllText($envPath, [System.Text.Encoding]::UTF8)
    $placeholder = 'CHANGE_ME_GENERATE_A_RANDOM_SECRET_AT_LEAST_32_CHARACTERS'
    if ($envText.Contains($placeholder)) {
        $secret = (& $nodeExe -p "require('node:crypto').randomBytes(48).toString('hex')").Trim()
        if ($LASTEXITCODE -ne 0 -or $secret.Length -lt 32) { throw 'Could not generate SESSION_SECRET.' }
        $envText = $envText.Replace($placeholder, $secret)
        [System.IO.File]::WriteAllText($envPath, $envText, [System.Text.UTF8Encoding]::new($false))
        Write-Host 'A private SESSION_SECRET was generated in .env.' -ForegroundColor Green
    }
    New-Item -ItemType Directory -Force -Path 'data', 'uploads', 'logs', 'tools', 'certs', 'config' | Out-Null

    Write-Section 'HTTPS / LAN mode'
    $httpsEnabled = (Get-EnvValue 'HTTPS_ENABLED') -eq 'true'
    if (-not $httpsEnabled) {
        Write-Host 'HTTPS is not configured. Without HTTPS, browsers block camera/microphone on a LAN IP.' -ForegroundColor Yellow
        $choice = Read-Host 'Configure HTTPS for this local network now? [Y/n]'
        if ($choice -notmatch '^(n|no)$') {
            Invoke-SetupLanHttps
            $httpsEnabled = (Get-EnvValue 'HTTPS_ENABLED') -eq 'true'
        }
    }
    if ($httpsEnabled) {
        $requiredHttpsFiles = @('tools\caddy.exe', 'tools\mkcert.exe', 'Caddyfile', 'certs\campus.pem', 'certs\campus-key.pem', 'certs\rootCA.crt')
        $missingHttpsFiles = @($requiredHttpsFiles | Where-Object { -not (Test-Path -LiteralPath $_) })
        if ($missingHttpsFiles.Count -gt 0) {
            Write-Host ('HTTPS setup files are missing: ' + ($missingHttpsFiles -join ', ')) -ForegroundColor Yellow
            Invoke-SetupLanHttps
        }
        $envValues = Read-EnvFile
        $lanIp = $envValues['LAN_IP']
        if (-not $lanIp) { throw 'LAN_IP is empty. HTTPS setup did not save the local IP.' }
        $activeIpv4 = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
            Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
            Select-Object -ExpandProperty IPAddress -Unique)
        if ($activeIpv4 -notcontains $lanIp) {
            Write-Warning "LAN_IP in .env ($lanIp) is not assigned to this computer. Active IPv4: $($activeIpv4 -join ', ')."
            $reconfigure = Read-Host 'Regenerate HTTPS certificate and LiveKit LAN address for this computer? [Y/n]'
            if ($reconfigure -match '^(n|no)$') { throw 'LAN_IP does not match an active network adapter. Re-run setup-lan-https.bat and choose the current IPv4.' }
            Invoke-SetupLanHttps
            $envValues = Read-EnvFile
            $lanIp = $envValues['LAN_IP']
            if (-not $lanIp) { throw 'HTTPS setup did not save LAN_IP.' }
        }
        Set-LiveKitLanIp $lanIp

        Write-Host 'Applying the automatic LiveKit WebSocket proxy fix...'
        & powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'fix-livekit-proxy.ps1')
        if ($LASTEXITCODE -ne 0) { throw 'Could not validate/update the Caddyfile for LiveKit WebSocket routes.' }

        Ensure-FirewallRules
        try {
            $profiles = Get-NetConnectionProfile -ErrorAction Stop
            $publicProfiles = @($profiles | Where-Object { $_.NetworkCategory -eq 'Public' })
            if ($publicProfiles.Count -gt 0) {
                Write-Warning ('Some active networks are Public: ' + (($publicProfiles | ForEach-Object { $_.InterfaceAlias }) -join ', ') + '. Firewall rules apply to Private networks only. Set only your trusted home network to Private in Windows Settings.')
            }
        } catch { Write-Warning 'Could not read Windows network profiles.' }
    } else {
        $lanIp = ''
        Write-Warning 'Starting HTTP-only localhost mode. Camera/microphone from a LAN IP will not work without HTTPS.'
    }

    Write-Section 'Dependencies and static checks'
    if (-not (Test-Path -LiteralPath 'node_modules')) {
        Write-Host 'Installing npm dependencies. First run requires an internet connection...'
        & npm.cmd install
        if ($LASTEXITCODE -ne 0) { throw "npm install failed with exit code $LASTEXITCODE." }
    } else {
        Write-Host 'node_modules already exists; dependency installation skipped.'
    }
    & npm.cmd run check
    if ($LASTEXITCODE -ne 0) { throw 'JavaScript syntax check failed (npm run check).' }
    & npm.cmd run check:config
    if ($LASTEXITCODE -ne 0) { throw 'Project configuration check failed.' }

    Write-Section 'LiveKit server'
    $livekitListener = Get-PortOwner 7880
    $livekitConfig = Join-Path $Root 'config\livekit.yaml'
    $livekitPath = Join-Path $Root 'tools\livekit-server.exe'
    if ($livekitListener) {
        if ($livekitListener.Name -notlike 'livekit-server.exe') {
            throw ("Port 7880 is occupied by PID {0} ({1}), not LiveKit. Stop that process or change the port." -f $livekitListener.ProcessId, $livekitListener.Name)
        }
        $managedLiveKitPid = 0
        $pidFile = Join-Path $Root 'logs\livekit.pid'
        if (Test-Path -LiteralPath $pidFile) { [void][int]::TryParse((Get-Content -LiteralPath $pidFile -Raw).Trim(), [ref]$managedLiveKitPid) }
        $configFileInfo = Get-Item -LiteralPath $livekitConfig
        $livekitProcessInfo = Get-Process -Id $livekitListener.ProcessId -ErrorAction SilentlyContinue
        $configIsNewer = $livekitProcessInfo -and $configFileInfo.LastWriteTimeUtc -gt $livekitProcessInfo.StartTime.ToUniversalTime().AddSeconds(2)
        if ($configIsNewer -and $managedLiveKitPid -eq $livekitListener.ProcessId) {
            Write-Host 'LiveKit config changed since the managed process started. Restarting LiveKit to apply node_ip/RTC settings...'
            Stop-Process -Id $livekitListener.ProcessId -Force
            Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
            Start-Sleep -Seconds 2
            $livekitListener = $null
        } elseif ($configIsNewer) {
            throw 'LiveKit config is newer than the running unmanaged LiveKit process. Stop that LiveKit instance manually, then run start-local.bat again.'
        } else {
            Write-Host ("LiveKit is already listening on port 7880 (PID {0}); duplicate startup skipped." -f $livekitListener.ProcessId) -ForegroundColor Green
        }
    }
    if (-not $livekitListener) {
        if (-not (Test-Path -LiteralPath $livekitPath)) {
            throw 'LiveKit Server is missing. Download the Windows livekit-server.exe release and place it in tools\livekit-server.exe.'
        }
        $livekitOut = Join-Path $Root 'logs\livekit.log'
        $livekitErr = Join-Path $Root 'logs\livekit-error.log'
        Write-Host 'Starting LiveKit Server...'
        $lk = Start-Process -FilePath $livekitPath -ArgumentList ('--config "' + $livekitConfig + '" --bind 0.0.0.0') -WorkingDirectory $Root -WindowStyle Hidden -PassThru -RedirectStandardOutput $livekitOut -RedirectStandardError $livekitErr
        Set-Content -LiteralPath 'logs\livekit.pid' -Value $lk.Id -Encoding ASCII
        $ready = $false
        for ($i = 0; $i -lt 25; $i++) {
            Start-Sleep -Seconds 1
            if (Test-TcpPort '127.0.0.1' 7880) { $ready = $true; break }
            if ($lk.HasExited) { break }
        }
        if (-not $ready) { throw 'LiveKit did not start on TCP 7880. See logs\livekit-error.log.' }
        Write-Host 'LiveKit is ready.' -ForegroundColor Green
    }

    Write-Section 'Caddy HTTPS / WSS proxy'
    if ($httpsEnabled) {
        $caddyPath = Join-Path $Root 'tools\caddy.exe'
        $caddyfile = Join-Path $Root 'Caddyfile'
        $caddyListener = Get-PortOwner 8443
        if ($caddyListener) {
            if ($caddyListener.Name -notlike 'caddy.exe') {
                throw ("Port 8443 is occupied by PID {0} ({1}), not Caddy. Stop that process before starting Campus." -f $caddyListener.ProcessId, $caddyListener.Name)
            }
            $managedCaddyPid = 0
            $caddyPidFile = Join-Path $Root 'logs\caddy.pid'
            if (Test-Path -LiteralPath $caddyPidFile) { [void][int]::TryParse((Get-Content -LiteralPath $caddyPidFile -Raw).Trim(), [ref]$managedCaddyPid) }
            if ($managedCaddyPid -ne $caddyListener.ProcessId) {
                throw 'Port 8443 is occupied by a Caddy process that is not managed by this project. Close that Caddy instance first to avoid changing another site configuration.'
            }
            Write-Host 'Caddy is already listening. Reloading the current Caddyfile...'
            & $caddyPath reload --config $caddyfile --adapter caddyfile
            if ($LASTEXITCODE -ne 0) {
                Write-Warning 'Caddy reload failed; restarting the Caddy process previously started by this project.'
                Stop-Process -Id $managedCaddyPid -Force -ErrorAction SilentlyContinue
                Remove-Item -LiteralPath $caddyPidFile -Force -ErrorAction SilentlyContinue
                Start-Sleep -Seconds 2
                $caddyListener = $null
            }
        }
        if (-not $caddyListener) {
            & $caddyPath validate --config $caddyfile --adapter caddyfile
            if ($LASTEXITCODE -ne 0) { throw 'Caddy configuration validation failed.' }
            $caddyOut = Join-Path $Root 'logs\caddy.log'
            $caddyErr = Join-Path $Root 'logs\caddy-error.log'
            Write-Host 'Starting Caddy...'
            $caddyProc = Start-Process -FilePath $caddyPath -ArgumentList ('run --config "' + $caddyfile + '" --adapter caddyfile') -WorkingDirectory $Root -WindowStyle Hidden -PassThru -RedirectStandardOutput $caddyOut -RedirectStandardError $caddyErr
            Set-Content -LiteralPath 'logs\caddy.pid' -Value $caddyProc.Id -Encoding ASCII
            $ready = $false
            for ($i = 0; $i -lt 25; $i++) {
                Start-Sleep -Seconds 1
                if (Test-TcpPort '127.0.0.1' 8443) { $ready = $true; break }
                if ($caddyProc.HasExited) { break }
            }
            if (-not $ready) { throw 'Caddy did not start on TCP 8443. See logs\caddy-error.log.' }
        }
        Write-Host ("HTTPS URL: https://{0}:8443" -f $lanIp) -ForegroundColor Green
        Write-Host 'Copy certs\rootCA.crt to Android and install it as a CA certificate if not already trusted.' -ForegroundColor Yellow
    } else {
        Write-Host 'Caddy is not started because HTTPS is disabled.'
        Write-Host 'Local website: http://localhost:3000'
    }

    Write-Section 'Start website backend'
    $backendOwner = Get-PortOwner 3000
    if ($backendOwner) {
        $commandLine = [string]$backendOwner.CommandLine
        $serverPath = (Join-Path $Root 'src\server.js').Replace('/', '\')
        $normalizedCommandLine = $commandLine.Replace('/', '\')
        $sameProjectByAbsolutePath = $normalizedCommandLine.IndexOf($serverPath, [StringComparison]::OrdinalIgnoreCase) -ge 0
        # Older Campus launches used `node src/server.js` via npm and did not include an absolute script path.
        $sameProjectByLegacyCommand = $normalizedCommandLine -match '(?i)(^|\s)src[\\/]server\.js(\s|$)'
        $isCampusNode = $backendOwner.Name -eq 'node.exe' -and ($sameProjectByAbsolutePath -or $sameProjectByLegacyCommand)
        if (-not $isCampusNode) {
            throw ("Port 3000 is already occupied by PID {0} ({1}). To avoid EADDRINUSE, stop that process first. Command: {2}" -f $backendOwner.ProcessId, $backendOwner.Name, $backendOwner.CommandLine)
        }

        $serverFileInfo = Get-Item -LiteralPath (Join-Path $Root 'src\server.js')
        $backendProcessInfo = Get-Process -Id $backendOwner.ProcessId -ErrorAction SilentlyContinue
        $serverCodeIsNewer = $backendProcessInfo -and $serverFileInfo.LastWriteTimeUtc -gt $backendProcessInfo.StartTime.ToUniversalTime().AddSeconds(2)
        $managedNodePid = 0
        $nodePidFile = Join-Path $Root 'logs\node.pid'
        if (Test-Path -LiteralPath $nodePidFile) { [void][int]::TryParse((Get-Content -LiteralPath $nodePidFile -Raw).Trim(), [ref]$managedNodePid) }
        if ($serverCodeIsNewer -and $managedNodePid -eq $backendOwner.ProcessId) {
            Write-Host 'Campus server code changed since the managed Node.js process started. Restarting it...'
            Stop-Process -Id $backendOwner.ProcessId -Force -ErrorAction SilentlyContinue
            Remove-Item -LiteralPath $nodePidFile -Force -ErrorAction SilentlyContinue
            for ($attempt = 0; $attempt -lt 10; $attempt++) {
                Start-Sleep -Milliseconds 500
                if (-not (Test-TcpPort '127.0.0.1' 3000)) { break }
            }
            if (Test-TcpPort '127.0.0.1' 3000) { throw 'The previous Campus process did not release port 3000. Close its terminal and try again.' }
        } elseif ($serverCodeIsNewer) {
            throw 'The running Campus server uses an older version of src/server.js. Close its previous terminal (Ctrl+C), then run start-local.bat again.'
        } else {
            Write-Host 'This Campus backend is already running on port 3000. No second instance was started.' -ForegroundColor Green
            if ($httpsEnabled) { Write-Host ("Open https://{0}:8443" -f $lanIp) }
            else { Write-Host 'Open http://localhost:3000' }
            exit 0
        }
    }

    if ($httpsEnabled) { Write-Host ("Open the site on this computer and phones: https://{0}:8443" -f $lanIp) }
    else { Write-Host 'Open the site: http://localhost:3000' }
    Write-Host 'Press Ctrl+C to stop the website. Then run stop-local.bat to stop LiveKit and Caddy.'
    $serverEntry = Join-Path $Root 'src\server.js'
    $nodeProcess = Start-Process -FilePath $nodeExe -ArgumentList ('"' + $serverEntry + '"') -WorkingDirectory $Root -NoNewWindow -PassThru
    Set-Content -LiteralPath 'logs\node.pid' -Value $nodeProcess.Id -Encoding ASCII
    try {
        $backendReady = $false
        for ($attempt = 0; $attempt -lt 20; $attempt++) {
            Start-Sleep -Seconds 1
            if (Test-TcpPort '127.0.0.1' 3000) { $backendReady = $true; break }
            $nodeProcess.Refresh()
            if ($nodeProcess.HasExited) { break }
        }
        if (-not $backendReady) {
            $nodeProcess.Refresh()
            throw ("Express did not start on TCP 3000. Node exit code: {0}. See the server error in this window." -f $nodeProcess.ExitCode)
        }

        Write-Section 'Automatic LAN diagnostics'
        & powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'check-lan.ps1')
        if ($LASTEXITCODE -ne 0) { Write-Warning 'LAN diagnostics returned a non-zero status; review the messages above.' }

        Wait-Process -Id $nodeProcess.Id
        $nodeProcess.Refresh()
        $nodeExitCode = $nodeProcess.ExitCode
        if ($null -eq $nodeExitCode) { $nodeExitCode = 0 }
    } finally {
        $nodeProcess.Refresh()
        if (-not $nodeProcess.HasExited) { Stop-Process -Id $nodeProcess.Id -Force -ErrorAction SilentlyContinue }
        Remove-Item -LiteralPath 'logs\node.pid' -Force -ErrorAction SilentlyContinue
    }
    exit $nodeExitCode
}
catch {
    Write-Host ''
    Write-Host ("STARTUP ERROR: " + $_.Exception.Message) -ForegroundColor Red
    Write-Host 'No database or upload files were changed by the startup checks.' -ForegroundColor Yellow
    exit 1
}
