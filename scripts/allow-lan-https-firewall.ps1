$ErrorActionPreference = "Stop"
$Identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$Principal = [Security.Principal.WindowsPrincipal]::new($Identity)
if (-not $Principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "Run PowerShell as Administrator, then execute this script again."
}
$Rules = @(
    @{ Name = "Campus HTTPS LAN 8443"; Protocol = "TCP"; Ports = "8443" },
    @{ Name = "Campus LiveKit TCP fallback LAN"; Protocol = "TCP"; Ports = "7881" },
    @{ Name = "Campus LiveKit media UDP LAN"; Protocol = "UDP"; Ports = "50000-60000" }
)
foreach ($Rule in $Rules) {
    Get-NetFirewallRule -DisplayName $Rule.Name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    New-NetFirewallRule -DisplayName $Rule.Name -Direction Inbound -Action Allow `
        -Protocol $Rule.Protocol -LocalPort $Rule.Ports -Profile Private `
        -RemoteAddress LocalSubnet | Out-Null
}
Write-Host "Firewall rules created for private local networks only." -ForegroundColor Green
