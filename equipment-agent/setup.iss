[Setup]
AppId=AutoRemHubEquipment
AppName=AutoRemHub — оборудование
AppVersion=1.0
DefaultDirName={autopf}\AutoRemHub\EquipmentAgent
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=admin
OutputBaseFilename=AutoRemHub-Equipment-Setup
Uninstallable=no
WizardStyle=modern
[Languages]
Name: "russian"; MessagesFile: "compiler:Languages\Russian.isl"
[Files]
Source: "AutoRemHub-Equipment.exe"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "install.ps1"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "configure-gui.ps1"; DestDir: "{tmp}"; Flags: deleteafterinstall
[Code]
function InitializeSetup(): Boolean;
begin
  Result := not RegKeyExists(HKLM, 'SYSTEM\CurrentControlSet\Services\AutoRemHubEquipment');
  if not Result then MsgBox('Оборудование уже установлено. Обратитесь к администратору для обновления.', mbInformation, MB_OK);
end;
procedure CurStepChanged(CurStep: TSetupStep);
var Code: Integer;
begin
  if CurStep = ssPostInstall then begin
    if not Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{tmp}\install.ps1') + '" -Executable "' + ExpandConstant('{tmp}\AutoRemHub-Equipment.exe') + '"', '', SW_HIDE, ewWaitUntilTerminated, Code) or (Code <> 0) then
      RaiseException('Не удалось установить службу оборудования.');
    if not Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), '-NoProfile -STA -ExecutionPolicy Bypass -File "' + ExpandConstant('{tmp}\configure-gui.ps1') + '"', '', SW_HIDE, ewWaitUntilTerminated, Code) or (Code <> 0) then
      RaiseException('Настройка не завершена. Обратитесь к администратору.');
  end;
end;
