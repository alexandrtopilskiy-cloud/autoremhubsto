$ErrorActionPreference='Stop'
$inputFile=Join-Path $PSScriptRoot 'connection.txt'
$log=Join-Path $env:TEMP 'AutoRemHub-Equipment-install.log'
function Stage($message){Add-Content -LiteralPath $log -Value ((Get-Date -Format s)+' '+$message) -Encoding UTF8}
$created=$false
$changed=$false
$backup=$null
$failure=1
$dir=Join-Path $env:ProgramData 'AutoRemHub\EquipmentAgent'
$config=Join-Path $dir 'config.json'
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
 Stage 'Checking cloud authorization'
 try {
  $response=Invoke-WebRequest -UseBasicParsing -Uri 'https://sto.autoremhub.ru/api/equipment/agent/health' -Method Post -Headers @{Authorization=('Bearer '+$lines[2])} -ContentType 'application/json' -Body '{"status":"TRANSPORT"}' -TimeoutSec 15 -MaximumRedirection 0
 } catch {
  if($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 401){$failure=2}
  else{$failure=3}
  throw
 }
 Stage 'Checking stand'
 try {
  $response=Invoke-WebRequest -UseBasicParsing -Uri ('http://'+$ip.ToString()+':'+$port+'/Test') -Method Post -Headers @{Authorization=$lines[3]} -TimeoutSec 15 -MaximumRedirection 0
  if($response.StatusCode -ne 200){throw 'Stand check failed'}
 } catch {$failure=4;throw}
 Stage 'Reporting successful stand check'
 try {
  $response=Invoke-WebRequest -UseBasicParsing -Uri 'https://sto.autoremhub.ru/api/equipment/agent/health' -Method Post -Headers @{Authorization=('Bearer '+$lines[2])} -ContentType 'application/json' -Body '{"status":"OK"}' -TimeoutSec 15 -MaximumRedirection 0
 } catch {$failure=3;throw}

 Add-Type -AssemblyName System.Security
 $json=@{Server='https://sto.autoremhub.ru';AgentToken=$lines[2];StandHost=$ip.ToString();StandPort=$port;StandToken=$lines[3]}|ConvertTo-Json -Compress
 $bytes=[Text.Encoding]::UTF8.GetBytes($json)
 try{$encrypted=[Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::LocalMachine)}finally{[Array]::Clear($bytes,0,$bytes.Length);$json=$null}
 Remove-Item -LiteralPath $inputFile -Force
 Stage 'Installing service'
 if(Get-Service AutoRemHubEquipment -ErrorAction SilentlyContinue){
  $backup=[IO.File]::ReadAllBytes($config)
  Stop-Service AutoRemHubEquipment
  (Get-Service AutoRemHubEquipment).WaitForStatus('Stopped',[TimeSpan]::FromSeconds(75))
  $changed=$true
 } else {
  & (Join-Path $PSScriptRoot 'install.ps1') -Executable (Join-Path $PSScriptRoot 'AutoRemHub-Equipment.exe')
  $created=$true
 }
 [IO.File]::WriteAllText($config,[Convert]::ToBase64String($encrypted))
 Stage 'Starting service'
 Set-Service AutoRemHubEquipment -StartupType Automatic
 Start-Service AutoRemHubEquipment
 Stage 'Service started'
 exit 0
} catch {
 Stage ('Installation failed: '+$_.Exception.GetType().Name)
 if($created){Stop-Service AutoRemHubEquipment -ErrorAction SilentlyContinue; & sc.exe delete AutoRemHubEquipment | Out-Null}
 if($changed -and $backup){try{[IO.File]::WriteAllBytes($config,$backup);Start-Service AutoRemHubEquipment}catch{Stage 'Rollback failed'}}
 exit $failure
} finally {
 Remove-Item -LiteralPath $inputFile -Force -ErrorAction SilentlyContinue
}
