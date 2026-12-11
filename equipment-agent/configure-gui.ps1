$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing,System.Security
[Windows.Forms.Application]::EnableVisualStyles()
$form=New-Object Windows.Forms.Form
$form.Text='Подключение ТехноВектора'
$form.ClientSize=New-Object Drawing.Size(490,330)
$form.StartPosition='CenterScreen'
$form.FormBorderStyle='FixedDialog'
$form.MaximizeBox=$false
$fields=@()
$labels=@('IP-адрес стенда','Порт','Токен агента из AutoRemHubSTO','Токен интеграции ТехноВектора')
$defaults=@('192.168.1.53','4444','','')
for($i=0;$i -lt 4;$i++){
 $label=New-Object Windows.Forms.Label
 $label.Text=$labels[$i];$label.SetBounds(20,(15+65*$i),450,22)
 $form.Controls.Add($label)
 $field=New-Object Windows.Forms.TextBox
 $field.SetBounds(20,(38+65*$i),450,25);$field.Text=$defaults[$i]
 if($i -ge 2){$field.UseSystemPasswordChar=$true}
 $form.Controls.Add($field);$fields+= $field
}
$button=New-Object Windows.Forms.Button
$button.Text='Подключить';$button.SetBounds(300,285,170,32)
$form.Controls.Add($button);$form.AcceptButton=$button
$button.Add_Click({
 $button.Enabled=$false
 try {
  $ip=$null;$port=0
  if(-not [Net.IPAddress]::TryParse($fields[0].Text,[ref]$ip) -or $ip.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork){throw 'Проверьте IP-адрес.'}
  $octets=$ip.GetAddressBytes()
  if(-not ($octets[0] -eq 10 -or ($octets[0] -eq 172 -and $octets[1] -ge 16 -and $octets[1] -le 31) -or ($octets[0] -eq 192 -and $octets[1] -eq 168))){throw 'Нужен локальный IP-адрес стенда.'}
  if(-not [int]::TryParse($fields[1].Text,[ref]$port) -or $port -lt 1 -or $port -gt 65535){throw 'Проверьте порт.'}
  if($fields[2].Text -notmatch '^[A-Za-z0-9_-]{43}$' -or [string]::IsNullOrWhiteSpace($fields[3].Text)){throw 'Проверьте оба токена.'}
  if(Get-Service AutoRemHubEquipment -ErrorAction SilentlyContinue){throw 'Агент уже установлен. Обратитесь к администратору для обновления.'}
  $json=@{Server='https://sto.autoremhub.ru';AgentToken=$fields[2].Text;StandHost=$ip.ToString();StandPort=$port;StandToken=$fields[3].Text}|ConvertTo-Json -Compress
  $bytes=[Text.Encoding]::UTF8.GetBytes($json)
  try{$encrypted=[Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::LocalMachine)}finally{[Array]::Clear($bytes,0,$bytes.Length);$json=$null}
  & (Join-Path $PSScriptRoot 'install.ps1') -Executable (Join-Path $PSScriptRoot 'AutoRemHub-Equipment.exe')
  $dir=Join-Path $env:ProgramData 'AutoRemHub\EquipmentAgent'
  [IO.File]::WriteAllText((Join-Path $dir 'config.json'),[Convert]::ToBase64String($encrypted))
  Set-Service AutoRemHubEquipment -StartupType Automatic
  Start-Service AutoRemHubEquipment
  $fields[2].Clear();$fields[3].Clear()
  [void][Windows.Forms.MessageBox]::Show('Служба запущена. Проверьте связь в настройках AutoRemHubSTO.','Установка завершена')
  $form.DialogResult=[Windows.Forms.DialogResult]::OK;$form.Close()
 } catch {
  [void][Windows.Forms.MessageBox]::Show($_.Exception.Message,'Не удалось подключить оборудование')
 } finally {$button.Enabled=$true}
})
[void]$form.ShowDialog()
if($form.DialogResult -ne [Windows.Forms.DialogResult]::OK){exit 1}
