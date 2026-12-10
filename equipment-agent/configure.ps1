#Requires -RunAsAdministrator
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$name = 'AutoRemHubEquipment'
$service = Get-Service -Name $name
if ($service.Status -ne 'Stopped') { throw 'Stop the service before configuring it.' }
$dir = Join-Path $env:ProgramData 'AutoRemHub\EquipmentAgent'
$hostAddress = Read-Host 'Stand IPv4 address (default 192.168.1.53)'
if (-not $hostAddress) { $hostAddress = '192.168.1.53' }
$port = Read-Host 'Stand port (default 4444)'
if (-not $port) { $port = 4444 }
function Read-Secret([string]$prompt) {
 $secret = Read-Host $prompt -AsSecureString
 $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
 try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
 finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr); $secret.Dispose() }
}
$agent = Read-Secret 'Cloud agent token'
$stand = Read-Secret 'Stand authorization token'
if ($agent -notmatch '^[A-Za-z0-9_-]{43}$' -or -not $stand) { throw 'Invalid credentials' }
$json = @{Server='https://sto.autoremhub.ru';AgentToken=$agent;StandHost=$hostAddress;StandPort=[int]$port;StandToken=$stand} | ConvertTo-Json -Compress
$bytes = [Text.Encoding]::UTF8.GetBytes($json)
try {
 $encrypted = [Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::LocalMachine)
 [IO.File]::WriteAllText((Join-Path $dir 'config.json'),[Convert]::ToBase64String($encrypted))
} finally { [Array]::Clear($bytes,0,$bytes.Length); $agent=$null; $stand=$null; $json=$null }
Set-Service -Name $name -StartupType Automatic
Start-Service -Name $name
Write-Host 'Service configured and started. Check logs for connectivity.'
