# Installs the "TradeMan Panel" scheduled task: starts the panel watchdog when you log in
# to Windows and keeps it running (restarts the panel after a crash). Run once:
#   powershell -ExecutionPolicy Bypass -File service\install-service.ps1
# Remove with service\uninstall-service.ps1
$ErrorActionPreference = 'Stop'
$name = 'TradeMan Panel'
$script = Join-Path $PSScriptRoot 'run-panel.ps1'
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name   # e.g. PC-NAME\user
$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`"" `
  -WorkingDirectory (Split-Path -Parent $PSScriptRoot)
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $me
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive -RunLevel Limited
try {
  Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
    -Description 'Trade Man / Nobitex panel watchdog: starts the panel at logon and restarts it if it stops.' -Force -ErrorAction Stop | Out-Null
} catch {
  Write-Output "FAILED to install '$name': $($_.Exception.Message)"
  exit 1
}
Write-Output "Installed scheduled task '$name' for $me. It starts at your next logon; start it now with:"
Write-Output "  Start-ScheduledTask -TaskName '$name'"
