[Setup]
AppId=AutoRemHubEquipment
AppName=AutoRemHub — подключение оборудования
AppVersion=1.1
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
Source: "configure-gui.ps1"; DestDir: "{tmp}"; Flags: deleteafterinstall
[Run]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -STA -ExecutionPolicy Bypass -File ""{tmp}\configure-gui.ps1"""; Flags: runhidden waituntilterminated; StatusMsg: "Ожидается ввод параметров в окне подключения ТехноВектора..."
