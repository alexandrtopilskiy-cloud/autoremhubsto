[Setup]
AppId=AutoRemHubEquipment
AppName=AutoRemHub — подключение оборудования
AppVersion=1.3
SetupLogging=yes
DefaultDirName={autopf}\AutoRemHub\EquipmentAgent
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=admin
OutputBaseFilename=AutoRemHub-Equipment-Setup
OutputDir=dist
Compression=lzma2
SolidCompression=yes
Uninstallable=no
[Languages]
Name: "russian"; MessagesFile: "compiler:Languages\Russian.isl"
[Files]
Source: "AutoRemHub-Equipment.exe"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "install.ps1"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "configure-unattended.ps1"; DestDir: "{tmp}"; Flags: deleteafterinstall
[Code]
var
  ConnectionPage: TInputQueryWizardPage;

procedure InitializeWizard;
begin
  ConnectionPage := CreateInputQueryPage(wpWelcome,
    'Подключение ТехноВектора', 'Введите параметры подключения',
    'Укажите адрес стенда и два токена. Настройки сохраняются на этом компьютере.');
  ConnectionPage.Add('IP-адрес стенда:', False);
  ConnectionPage.Add('Порт:', False);
  ConnectionPage.Add('Токен агента AutoRemHubSTO:', True);
  ConnectionPage.Add('Токен интеграции ТехноВектора:', True);
  ConnectionPage.Values[0] := '192.168.1.53';
  ConnectionPage.Values[1] := '4444';
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Port: Integer;
begin
  Result := True;
  if CurPageID = ConnectionPage.ID then
  begin
    Port := StrToIntDef(ConnectionPage.Values[1], 0);
    if (Trim(ConnectionPage.Values[0]) = '') or (Port < 1) or
       (Port > 65535) or (Length(ConnectionPage.Values[2]) <> 43) or
       (Trim(ConnectionPage.Values[3]) = '') then
    begin
      MsgBox('Проверьте IP, порт и оба токена.', mbError, MB_OK);
      Result := False;
    end;
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ConfigPath: String;
  Lines: TArrayOfString;
  ExitCode: Integer;
  Started: Boolean;
  I: Integer;
begin
  if CurStep = ssPostInstall then
  begin
    WizardForm.StatusLabel.Caption := 'Проверка связи и настройка службы Windows...';
    WizardForm.StatusLabel.Update;
    ConfigPath := ExpandConstant('{tmp}\connection.txt');
    SetArrayLength(Lines, 4);
    for I := 0 to 3 do
      Lines[I] := ConnectionPage.Values[I];
    if not SaveStringsToUTF8File(ConfigPath, Lines, False) then
      RaiseException('Не удалось сохранить временные параметры.');
    try
      Started := Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
        '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' +
        ExpandConstant('{tmp}\configure-unattended.ps1') + '"',
        '', SW_HIDE, ewWaitUntilTerminated, ExitCode);
    finally
      DeleteFile(ConfigPath);
      ConnectionPage.Values[2] := '';
      ConnectionPage.Values[3] := '';
    end;
    if Started and (ExitCode = 2) then
      RaiseException('Сервер отклонил токен агента (401). Проверьте актуальный токен в кабинете.');
    if Started and (ExitCode = 3) then
      RaiseException('Не удалось связаться с сервером AutoRemHubSTO.');
    if Started and (ExitCode = 4) then
      RaiseException('Не удалось проверить стенд. Проверьте IP, порт и токен стенда.');
    if (not Started) or (ExitCode <> 0) then
      RaiseException('Не удалось установить службу. Журнал: %TEMP%\AutoRemHub-Equipment-install.log');
  end;
end;
