$ErrorActionPreference = 'Continue'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Root

function Stop-ManagedProcess([string]$PidFile, [string]$ExpectedName, [string]$FriendlyName) {
    if (-not (Test-Path -LiteralPath $PidFile)) { return }
    $pidText = (Get-Content -LiteralPath $PidFile -Raw).Trim()
    $managedPid = 0
    if ([int]::TryParse($pidText, [ref]$managedPid) -and $managedPid -gt 0) {
        $target = Get-Process -Id $managedPid -ErrorAction SilentlyContinue
        if ($target -and $target.ProcessName -like $ExpectedName) {
            Stop-Process -Id $managedPid -Force -ErrorAction SilentlyContinue
            Write-Host "$FriendlyName stopped."
        } elseif (-not $target) {
            Write-Host "$FriendlyName is already stopped."
        } else {
            Write-Warning "PID $managedPid is not a $FriendlyName process; it was not stopped."
        }
    }
    Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
}


$nodePidFile = Join-Path $Root 'logs\node.pid'
if (Test-Path -LiteralPath $nodePidFile) {
    $nodePid = 0
    $nodePidText = (Get-Content -LiteralPath $nodePidFile -Raw).Trim()
    if ([int]::TryParse($nodePidText, [ref]$nodePid) -and $nodePid -gt 0) {
        $nodeInfo = Get-CimInstance Win32_Process -Filter ("ProcessId = {0}" -f $nodePid) -ErrorAction SilentlyContinue
        $expectedServer = (Join-Path $Root 'src\server.js').Replace('/', '\')
        $nodeCommand = if ($nodeInfo) { ([string]$nodeInfo.CommandLine).Replace('/', '\') } else { '' }
        if ($nodeInfo -and $nodeInfo.Name -eq 'node.exe' -and $nodeCommand.IndexOf($expectedServer, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
            Stop-Process -Id $nodePid -Force -ErrorAction SilentlyContinue
            Write-Host 'Campus Node.js server stopped.'
        }
    }
    Remove-Item -LiteralPath $nodePidFile -Force -ErrorAction SilentlyContinue
}

# Stop only the Node process whose command line points to this exact project's src/server.js.
try {
    $connections = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue
    foreach ($connection in $connections) {
        $processInfo = Get-CimInstance Win32_Process -Filter ("ProcessId = {0}" -f $connection.OwningProcess) -ErrorAction SilentlyContinue
        if ($processInfo -and $processInfo.Name -eq 'node.exe') {
            $expectedServer = (Join-Path $Root 'src\server.js').Replace('/', '\')
            $command = ([string]$processInfo.CommandLine).Replace('/', '\')
            if ($command.IndexOf($expectedServer, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
                Stop-Process -Id $processInfo.ProcessId -Force -ErrorAction SilentlyContinue
                Write-Host 'Campus Node.js server stopped.'
            }
        }
    }
} catch { Write-Warning 'Could not inspect the listener on port 3000.' }

Stop-ManagedProcess (Join-Path $Root 'logs\livekit.pid') 'livekit-server*' 'LiveKit Server'
Stop-ManagedProcess (Join-Path $Root 'logs\caddy.pid') 'caddy' 'Caddy HTTPS proxy'
Write-Host 'Stop routine completed.'
