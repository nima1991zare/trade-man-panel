# Trade Man watchdog: keeps the panel running. Started at logon by the "TradeMan Panel"
# scheduled task (see install-service.ps1). If the panel stops or crashes, it is started
# again after 10 seconds. Output goes to logs\panel.log (rotated at 20 MB).
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir 'panel.log'
$port = 3000
$envFile = Join-Path $root '.env'
if (Test-Path $envFile) {
  $line = Get-Content $envFile | Where-Object { $_ -match '^\s*PORT\s*=\s*(\d+)' } | Select-Object -First 1
  if ($line -match '(\d+)') { $port = [int]$Matches[1] }
}
function Write-Log($msg) { Add-Content -Path $log -Value ("[{0}] [watchdog] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg) }

Set-Location $root
Write-Log "watchdog started (port $port)"
while ($true) {
  # someone else (e.g. "npm start" in a terminal) already runs the panel: don't start a second one
  $busy = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
  if ($busy) { Start-Sleep -Seconds 30; continue }
  if ((Test-Path $log) -and (Get-Item $log).Length -gt 20MB) { Move-Item -Force $log ($log + '.old') }
  Write-Log 'starting panel'
  & node server.js *>> $log
  Write-Log ("panel stopped (exit code {0}) - restarting in 10 s" -f $LASTEXITCODE)
  Start-Sleep -Seconds 10
}
