#Requires -RunAsAdministrator
param(
 [Parameter(Mandatory=$true)][string]$Executable
)
$ErrorActionPreference = 'Stop'
$name = 'AutoRemHubEquipment'
$bin = Join-Path $env:ProgramFiles 'AutoRemHub\EquipmentAgent'
$data = Join-Path $env:ProgramData 'AutoRemHub\EquipmentAgent'
if (Get-Service -Name $name -ErrorAction SilentlyContinue) {
 throw 'Service already exists. Stop and upgrade it explicitly.'
}
if (-not (Test-Path -LiteralPath $Executable -PathType Leaf)) { throw 'Executable not found' }
New-Item -ItemType Directory -Force -Path $bin,$data | Out-Null
foreach ($dir in @($bin,$data)) {
 & icacls.exe $dir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
 if ($LASTEXITCODE -ne 0) { throw 'Cannot secure installation directory' }
}
$exe = Join-Path $bin 'AutoRemHub-Equipment.exe'
Copy-Item -LiteralPath $Executable -Destination $exe
$config = Join-Path $data 'config.json'
if (-not (Test-Path -LiteralPath $config)) {
 $json = @{Server='https://sto.autoremhub.ru';AgentToken='';StandHost='192.168.1.53';StandPort=4444;StandToken=''} | ConvertTo-Json
 [IO.File]::WriteAllText($config,$json,(New-Object System.Text.UTF8Encoding($false)))
}
New-Service -Name $name -BinaryPathName ('"{0}" "{1}"' -f $exe,$config) -DisplayName 'AutoRemHub Equipment Agent' -StartupType Manual | Out-Null
Write-Host "Service registered but not started. Configure credentials securely before enabling automatic startup."
Write-Host "Configuration: $config"
Write-Host "Logs: $(Join-Path $data 'logs\agent.log')"
