# What the installer and the uninstaller do to a HOST's services and maintenance lock.
#
# One owner: whoever creates the lock (the installer for an update, the uninstaller for a removal) keeps it
# from before the first service is stopped until its work is over, and is the only one that removes it.
# Programs it starts on the way (the older version's uninstaller, the host's set-up) are given the lock's
# token in the environment variable AM_LOCK_TOKEN: they check it, and never remove the lock.
#
#   acquire         creates the lock, and fails if one is already there. Records in it, BEFORE anything is
#                   stopped, which services were running. Prints their names, separated by commas.
#   stop            stops the services, last-started first, confirming each.
#   recover         starts again the services the lock says were running, confirming each, then gives up the lock.
#   release         removes the lock, if it is this owner's.
#   verify          succeeds only if the lock is this owner's and no service is running. Changes nothing.
#   close-launcher  closes the launcher's window (the program given by -Launcher), and nothing else.
#
# Ends with 0 when done. Anything else: not done, and the first line printed says why.
param(
  [Parameter(Mandatory = $true)][ValidateSet('acquire', 'stop', 'recover', 'release', 'verify', 'close-launcher')][string]$Do,
  [string]$DataDir = (Join-Path $env:ProgramData 'AssetManagement'),
  [string]$Token = $env:AM_LOCK_TOKEN,
  [string]$What = 'an update by the installer',
  [string]$Launcher = '',
  [string]$ScExe = (Join-Path $env:SystemRoot 'System32\sc.exe'),
  [int]$WaitSeconds = 90
)
$ErrorActionPreference = 'Stop'
$lock = Join-Path $DataDir 'secrets\maintenance.lock'
$startOrder = 'AssetManagementDatabase', 'AssetManagementApp', 'AssetManagementGateway'
$stopOrder = 'AssetManagementGateway', 'AssetManagementApp', 'AssetManagementDatabase'

function Fail([int]$code, [string]$why) {
  [Console]::Out.Write($why)
  exit $code
}

# absent, stopped, running or changing. A question Windows could not answer is an error, never "absent".
function State([string]$name) {
  $said = & $ScExe query $name
  $code = $LASTEXITCODE
  if ($code -eq 1060) { return 'absent' }
  if ($code -ne 0) { throw "Windows could not say what state the service $name is in (code $code)." }
  $state = [regex]::Match(($said -join ' '), 'STATE\s*:\s*(\d+)').Groups[1].Value
  if ($state -eq '4') { return 'running' }
  if ($state -eq '1') { return 'stopped' }
  return 'changing'
}

function WaitFor([string]$name, [string]$wanted) {
  $until = (Get-Date).AddSeconds($WaitSeconds)
  while ($true) {
    if ((State $name) -eq $wanted) { return $true }
    if ((Get-Date) -gt $until) { return $false }
    Start-Sleep -Milliseconds 500
  }
}

function ReadLock {
  if (-not (Test-Path -LiteralPath $lock)) { return $null }
  try { return (Get-Content -LiteralPath $lock -Raw | ConvertFrom-Json) } catch { return @{ token = $null } }
}

function Owned {
  if (-not $Token) { return $false }
  $held = ReadLock
  return ($null -ne $held -and $held.token -eq $Token)
}

try {
  switch ($Do) {
    'acquire' {
      if (-not $Token) { Fail 3 'No token was given for the lock.' }
      # What was running, asked before anything is stopped. If Windows cannot say, nothing has been touched.
      $before = @($startOrder | Where-Object { (State $_) -eq 'running' })
      $text = @{ what = $What; token = $Token; since = (Get-Date).ToUniversalTime().ToString('o'); wasRunning = $before } | ConvertTo-Json -Compress
      $bytes = [Text.Encoding]::UTF8.GetBytes($text)
      try {
        # Creates the file only if it is not there: two programs can never both succeed, and a lock that
        # exists is never written over.
        $stream = [IO.File]::Open($lock, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
      } catch [IO.IOException] {
        if (Test-Path -LiteralPath $lock) {
          $held = ReadLock
          Fail 2 ("A backup, a restore, a set-up or another update is running on this host" + $(if ($held.what) { " ($($held.what))" } else { '' }) + '.')
        }
        throw
      }
      $written = $false
      try {
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush($true)
        $written = $true
      } finally {
        $stream.Dispose()
        # A lock this call created but could not finish writing is taken away again: it is ours and says nothing.
        if (-not $written) { [IO.File]::Delete($lock) }
      }
      [Console]::Out.Write(($before -join ','))
      exit 0
    }
    'stop' {
      if (-not (Owned)) { Fail 4 'The maintenance lock is not this installer''s, so no service was stopped.' }
      foreach ($name in $stopOrder) {
        $state = State $name
        if ($state -eq 'absent' -or $state -eq 'stopped') { continue }
        & $ScExe stop $name | Out-Null
        if (-not (WaitFor $name 'stopped')) { Fail 5 "The service $name did not stop." }
      }
      exit 0
    }
    'recover' {
      if (-not (Owned)) { Fail 4 'The maintenance lock is not this installer''s, so nothing was started.' }
      $wanted = @((ReadLock).wasRunning)
      $failed = @()
      foreach ($name in $startOrder) {
        if ($wanted -notcontains $name) { continue }
        try {
          if ((State $name) -ne 'running') {
            & $ScExe start $name | Out-Null
            if (-not (WaitFor $name 'running')) { $failed += $name }
          }
        } catch { $failed += $name }
      }
      if ($failed.Count -gt 0) {
        # Said plainly, where the launcher's "Repair" and a person can find it; the lock is then given up so that repair can run.
        $note = "The installer stopped this host's services and could not start these again: $($failed -join ', '). Open Asset Management and choose 'Repair or update the host's services'."
        try { Set-Content -LiteralPath (Join-Path $DataDir 'config\repair-required.txt') -Value $note -Encoding UTF8 } catch { }
        [IO.File]::Delete($lock)
        Fail 6 $note
      }
      [IO.File]::Delete($lock)
      exit 0
    }
    'release' {
      if (-not (Test-Path -LiteralPath $lock)) { exit 0 }
      if (-not (Owned)) { Fail 4 'The maintenance lock belongs to something else and was left alone.' }
      [IO.File]::Delete($lock)
      exit 0
    }
    'verify' {
      if (-not (Owned)) { Fail 4 'This is not part of an update that holds this host''s maintenance lock.' }
      foreach ($name in $stopOrder) {
        $state = State $name
        if ($state -ne 'absent' -and $state -ne 'stopped') { Fail 5 "The service $name is not stopped." }
      }
      exit 0
    }
    'close-launcher' {
      if (-not $Launcher) { exit 0 }
      $mine = { @(Get-Process | Where-Object { try { $_.Path -eq $Launcher } catch { $false } }) }
      $running = & $mine
      if ($running.Count -eq 0) { exit 0 }
      foreach ($process in $running) { try { [void]$process.CloseMainWindow() } catch { } }
      $until = (Get-Date).AddSeconds(8)
      while ((& $mine).Count -gt 0 -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 400 }
      foreach ($process in (& $mine)) { try { Stop-Process -Id $process.Id -Force } catch { } }
      $until = (Get-Date).AddSeconds(8)
      while ((& $mine).Count -gt 0 -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 400 }
      if ((& $mine).Count -gt 0) { Fail 7 'Asset Management is open and could not be closed.' }
      exit 0
    }
  }
} catch {
  Fail 1 $_.Exception.Message
}
