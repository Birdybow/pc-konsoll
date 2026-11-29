# Oppretter en snarvei "PC Konsoll.lnk" på Skrivebordet som kobler et ekte Windows Terminal-vindu
# til pågående økter fra PC Konsoll på telefonen.
$ErrorActionPreference = 'Stop'

$ProjectDir = Split-Path -Parent $PSScriptRoot
$AttachJs = Join-Path $ProjectDir 'scripts\attach.js'
$NodeExe = (Get-Command node.exe).Source
$WtExe = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\wt.exe'
$DesktopDir = [Environment]::GetFolderPath('Desktop')
$ShortcutPath = Join-Path $DesktopDir 'PC Konsoll.lnk'

$Wsh = New-Object -ComObject WScript.Shell
$Sc = $Wsh.CreateShortcut($ShortcutPath)
$Sc.WorkingDirectory = $ProjectDir
$Sc.Description = 'Åpne aktiv økt fra PC Konsoll i Windows Terminal'

if (Test-Path $WtExe) {
    $Sc.TargetPath = $WtExe
    $Sc.Arguments = "-w new --title `"PC Konsoll`" -- `"$NodeExe`" `"$AttachJs`""
    $Sc.IconLocation = "$WtExe,0"
} else {
    $Sc.TargetPath = $NodeExe
    $Sc.Arguments = "`"$AttachJs`""
}

$Sc.Save()
Write-Host "Opprettet snarvei: $ShortcutPath"
