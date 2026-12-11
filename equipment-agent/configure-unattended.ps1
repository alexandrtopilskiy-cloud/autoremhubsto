$ErrorActionPreference='Stop'
$inputFile=Join-Path $PSScriptRoot 'connection.txt'
$log=Join-Path $env:TEMP 'AutoRemHub-Equipment-install.log'
function Stage($message){Add-Content -LiteralPath $log -Value ((Get-Date -Format s)+' '+$message) -Encoding UTF8}
$created=$false
try {
 Stage 'Validating configuration'
 $lines=[IO.File]::ReadAllLines($inputFile,[Text.Encoding]::UTF8)
 if($lines.Length -ne 4){throw 'Invalid configuration'}
 $ip=$null;$port=0
 if(-not [Net.IPAddress]::TryParse($lines[0],[ref]$ip) -or $ip.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork){throw 'Invalid IPv4'}
 $o=$ip.GetAddressBytes()
 if(-not ($o[0] -eq 10 -or ($o[0] -eq 172 -and $o[1] -ge 16 -and $o[1] -le 31) -or ($o[0] -eq 192 -and $o[1] -eq 168))){throw 'Invalid private IPv4'}
 if(-not [int]::TryParse($lines[1],[ref]$port) -or $port -lt 1 -or $port -gt 65535){throw 'Invalid port'}
 if($lines[2] -notmatch '^[A-Za-z0-9_-]{43}$' -or [string]::IsNullOrWhiteSpace($lines[3])){throw 'Invalid credentials'}
 if(Get-Service AutoRemHubEquipment -ErrorAction SilentlyContinue){throw 'Service already exists'}
 Add-Type -AssemblyName System.Security
 $json=@{Server='https://sto.autoremhub.ru';AgentToken=$lines[2];StandHost=$ip.ToString();StandPort=$port;StandToken=$lines[3]}|ConvertTo-Json -Compress
 $bytes=[Text.Encoding]::UTF8.GetBytes($json)
 try{$encrypted=[Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::LocalMachine)}finally{[Array]::Clear($bytes,0,$bytes.Length);$json=$null}
 Remove-Item -LiteralPath $inputFile -Force
 Stage 'Installing service'
 & (Join-Path $PSScriptRoot 'install.ps1') -Executable (Join-Path $PSScriptRoot 'AutoRemHub-Equipment.exe')
 $created=$true
 $dir=Join-Path $env:ProgramData 'AutoRemHub\EquipmentAgent'
 [IO.File]::WriteAllText((Join-Path $dir 'config.json'),[Convert]::ToBase64String($encrypted))
 Stage 'Starting service'
 Set-Service AutoRemHubEquipment -StartupType Automatic
 Start-Service AutoRemHubEquipment
 Stage 'Service started'
 exit 0
} catch {
 Stage ('Installation failed: '+$_.Exception.GetType().Name)
 if($created){Stop-Service AutoRemHubEquipment -ErrorAction SilentlyContinue; & sc.exe delete AutoRemHubEquipment | Out-Null}
 exit 1
} finally {
 Remove-Item -LiteralPath $inputFile -Force -ErrorAction SilentlyContinue
}
