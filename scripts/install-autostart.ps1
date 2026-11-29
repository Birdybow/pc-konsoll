# Installer eller avinstaller autostart for PC Konsoll (kjører skjult i din brukerøkt ved innlogging)
param(
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$ProjectDir = Split-Path -Parent $PSScriptRoot
$TaskName = 'RemoteKonsoll'
$WscriptExe = Join-Path $env:SystemRoot 'System32\wscript.exe'
$LauncherVbs = Join-Path $PSScriptRoot 'start-hidden.vbs'

if ($Uninstall) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "Fjernet oppstartsoppgave '$TaskName'."
    exit 0
}

$Action = New-ScheduledTaskAction -Execute $WscriptExe -Argument "//B //Nologo `"$LauncherVbs`"" -WorkingDirectory $ProjectDir
$Trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$Settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Days 0) `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $Action `
    -Trigger $Trigger `
    -Settings $Settings `
    -Description 'PC Konsoll (ConPTY + xterm.js PWA på 127.0.0.1:7779)' `
    -Force | Out-Null

Write-Host "Oppstartsoppgave '$TaskName' er registrert (starter skjult ved innlogging)."
