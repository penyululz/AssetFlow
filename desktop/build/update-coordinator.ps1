# What the installer and the uninstaller do to a HOST's services and maintenance lock.
#
# One owner: whoever creates the lock (the installer for an update, the uninstaller for a removal) keeps it
# from before the first service is stopped until its work is over, and is the only one that removes it.
# Programs it starts on the way (the older version's uninstaller, the host's set-up) are given the lock's
# token in the environment variable AM_LOCK_TOKEN: they check it, and never remove the lock.
#
# The lock says what its owner needs to finish or undo the work, also after being interrupted:
#   wasRunning  the services that should be running when the work is over;
#   phase       "prepared" (no program has been touched), then "programs-changing", "programs-replaced"
#               or "removing" (some have);
#   owner       the installer's process, so that a later run can tell an interrupted one from a live one.
#
# When the work cannot be finished or undone, what should be running is written to config\repair-state.json
# BEFORE the lock is given up. Set-up ("Repair") and the next installer read it, so the intention is never
# guessed from whatever happens to be running after a failure.
#
#   acquire         creates the lock, and fails if one is there. THEN records which services are running
#                   (or, after a failure, which should be). Prints their names, separated by commas.
#                   With -Resume: takes over the lock of an installer that is no longer running.
#   stop            stops the services, last-started first, confirming each.
#   phase           records how far the work has got (-Phase).
#   recover         "prepared": starts again what was running, confirming each. Any later phase: starts
#                   nothing, because the programs may be a mixture. Either way gives up the lock, leaving a
#                   repair record if the host is not as it was.
#   release         removes the lock, if it is this owner's.
#   verify          succeeds only if the lock is this owner's and no service is running. Changes nothing.
#   keep-file       copies -File to "<file>.before-update" and checks the copy (never over an existing copy).
#   restore-file    puts that copy back, checks it, and removes the copy.
#   close-launcher  closes the launcher's window (the program given by -Launcher), and nothing else.
#
# Ends with 0 when done. Anything else: not done, and what is printed says why.
#   2 a lock is held by something else   9 a lock was left by an installer that is no longer running
#   6 could not start a service again    8 stopped part-way through the programs: run the installer again
param(
  [Parameter(Mandatory = $true)][ValidateSet('acquire', 'stop', 'phase', 'recover', 'release', 'verify', 'keep-file', 'restore-file', 'close-launcher')][string]$Do,
  [string]$DataDir = (Join-Path $env:ProgramData 'AssetManagement'),
  [string]$Token = $env:AM_LOCK_TOKEN,
  [string]$What = 'an update by the installer',
  [string]$Phase = '',
  [string]$File = '',
  [int]$OwnerPid = 0,
  [switch]$Resume,
  [string]$Launcher = '',
  [string]$ScExe = (Join-Path $env:SystemRoot 'System32\sc.exe'),
  [int]$WaitSeconds = 90
)
$ErrorActionPreference = 'Stop'
$lock = Join-Path $DataDir 'secrets\maintenance.lock'
$repairFile = Join-Path $DataDir 'config\repair-state.json'
$startOrder = 'AssetManagementDatabase', 'AssetManagementApp', 'AssetManagementGateway'
$stopOrder = 'AssetManagementGateway', 'AssetManagementApp', 'AssetManagementDatabase'
$phases = 'prepared', 'programs-changing', 'programs-replaced', 'removing'
# Phases a repair record may name: the installer's own, and those of the host's set-up (hosting/services.ts REPAIR_PHASES).
$knownPhases = $phases + 'setting-up', 'starting'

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

# Only names of this host's services, in starting order. Anything else in a record makes it unusable.
function Services($names, [string]$from) {
  # An empty list means "none". No list at all, or one name on its own, is a record that cannot be trusted.
  if ($null -eq $names -or $names -isnot [array]) { throw "$from does not say, as a list, which services were running." }
  $list = @($names | Where-Object { $null -ne $_ })
  foreach ($name in $list) { if ($startOrder -notcontains $name) { throw "$from names something that is not one of this host's services." } }
  return @($startOrder | Where-Object { $list -contains $_ })
}

function ReadJson([string]$path) {
  if (-not (Test-Path -LiteralPath $path)) { return $null }
  try { return (Get-Content -LiteralPath $path -Raw | ConvertFrom-Json) } catch { return [pscustomobject]@{ unreadable = $true } }
}

function Owned {
  if (-not $Token) { return $false }
  $held = ReadJson $lock
  return ($null -ne $held -and $held.token -eq $Token)
}

# Whether the lock was left by an installer or uninstaller whose process has gone. A lock that does not name
# its process (a backup's, a restore's, a set-up's) is never treated as left behind.
function LeftBehind($held) {
  if ($null -eq $held -or $null -eq $held.owner -or -not $held.owner.pid) { return $false }
  $process = Get-Process -Id ([int]$held.owner.pid) -ErrorAction SilentlyContinue
  if ($null -eq $process) { return $true }
  try { return ($process.StartTime.ToFileTimeUtc() -ne [long]$held.owner.started) } catch { return $false }
}

# Written beside the record and swapped in, so a failure part-way leaves the old record whole.
function Publish([string]$path, [string]$text) {
  $next = "$path.next"
  [IO.File]::WriteAllText($next, $text, (New-Object Text.UTF8Encoding($false)))
  if (Test-Path -LiteralPath $path) { [IO.File]::Replace($next, $path, [NullString]::Value) } else { [IO.File]::Move($next, $path) }
}

function WriteLock($record) {
  Publish $lock ($record | ConvertTo-Json -Compress -Depth 4)
}

function WriteRepair($wasRunning, $failed, [string]$phase, [string]$what, [string]$note) {
  $record = @{ wasRunning = @($wasRunning); failed = @($failed); phase = $phase; what = $what; since = (Get-Date).ToUniversalTime().ToString('o'); note = $note }
  Publish $repairFile ($record | ConvertTo-Json -Compress -Depth 4)
}

function Hash([string]$path) { return (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash }

try {
  switch ($Do) {
    'acquire' {
      if (-not $Token) { Fail 3 'No token was given for the lock.' }
      $aside = $null
      $inherited = $null
      # A lock that is there is never taken over by a program, however sure it is that the owner has gone:
      # two programs deciding that at once could both go ahead. A person checks and removes it.
      if ($Resume) { Fail 2 'Automatic takeover is unavailable. The existing lock and recovery state were left intact.' }
      try {
        # Creates the file only if it is not there: two programs can never both succeed, and a lock that
        # exists is never written over. Everything else is asked and recorded while it is held.
        $stream = [IO.File]::Open($lock, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
      } catch [IO.IOException] {
        if ($aside) { try { [IO.File]::Move($aside, $lock) } catch { } }
        if (Test-Path -LiteralPath $lock) {
          $held = ReadJson $lock
          $about = $(if ($held.what) { " ($($held.what))" } else { '' })
          if (LeftBehind $held) { Fail 9 "An earlier task on this host$about did not finish." }
          Fail 2 "A backup, a restore, a set-up or another update is running on this host$about."
        }
        throw
      }
      $written = $false
      try {
        $repair = ReadJson $repairFile
        if ($null -ne $inherited -and -not $inherited.unreadable) {
          # Continuing an interrupted update: what should run, and how far it had got, are the interrupted one's.
          $before = Services $inherited.wasRunning 'The interrupted update''s lock'
          $phase = $(if ($phases -contains $inherited.phase) { $inherited.phase } else { 'programs-changing' })
        } elseif ($null -ne $repair) {
          # After a failure, what is running now is not what was meant to be running.
          if ($repair.unreadable) { throw "The repair record ($repairFile) cannot be read." }
          if ($repair.phase -isnot [string] -or $knownPhases -notcontains $repair.phase) { throw "The repair record ($repairFile) does not say how far the earlier work had got." }
          $before = Services $repair.wasRunning 'The repair record'
          # How far the failed work had got is kept. It becomes "prepared" again only by the work being done, never by asking twice.
          # A record from set-up itself means the programs are whole and only set-up was unfinished: that is "programs-replaced".
          $phase = $(if ($phases -contains $repair.phase) { $repair.phase } else { 'programs-replaced' })
        } else {
          $before = @($startOrder | Where-Object { (State $_) -eq 'running' })
          $phase = 'prepared'
        }
        $owner = $null
        if ($OwnerPid -gt 0) { $owner = @{ pid = $OwnerPid; started = (Get-Process -Id $OwnerPid).StartTime.ToFileTimeUtc() } }
        $record = @{ what = $What; token = $Token; since = (Get-Date).ToUniversalTime().ToString('o'); wasRunning = @($before); phase = $phase; owner = $owner }
        $bytes = [Text.Encoding]::UTF8.GetBytes(($record | ConvertTo-Json -Compress -Depth 4))
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush($true)
        $written = $true
      } finally {
        $stream.Dispose()
        if ($written) {
          if ($aside) { [IO.File]::Delete($aside) }
        } else {
          # A lock this call created but could not complete is taken away again, and an interrupted one put back.
          [IO.File]::Delete($lock)
          if ($aside) { try { [IO.File]::Move($aside, $lock) } catch { } }
        }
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
    'phase' {
      if (-not (Owned)) { Fail 4 'The maintenance lock is not this installer''s.' }
      if ($phases -notcontains $Phase) { Fail 3 "Not a phase: $Phase" }
      $held = ReadJson $lock
      WriteLock @{ what = $held.what; token = $held.token; since = $held.since; wasRunning = @(Services $held.wasRunning 'The lock'); phase = $Phase; owner = $held.owner }
      exit 0
    }
    'recover' {
      if (-not (Owned)) { Fail 4 'The maintenance lock is not this installer''s, so nothing was started.' }
      $held = ReadJson $lock
      $wanted = Services $held.wasRunning 'The lock'
      if ($held.phase -ne 'prepared') {
        # Some programs have been taken away or replaced. Starting services on a mixture is not attempted:
        # what should run is written down, and running the installer again finishes the work.
        $note = $(if ($held.phase -eq 'programs-replaced') { 'The programs were replaced but this host was not brought up to date, so its services were not started. Open Asset Management and choose Repair or update the host''s services, or run the installer again.' } else { 'The work on this host stopped part-way through its programs, so its services were not started. Run the Asset Management installer again to finish.' })
        WriteRepair $wanted @() $held.phase $held.what $note
        [IO.File]::Delete($lock)
        Fail 8 $note
      }
      $failed = @()
      foreach ($name in $wanted) {
        try {
          if ((State $name) -ne 'running') {
            & $ScExe start $name | Out-Null
            if (-not (WaitFor $name 'running')) { $failed += $name }
          }
        } catch { $failed += $name }
      }
      if ($failed.Count -gt 0) {
        # Written down BEFORE the lock is given up, so that repair starts what was meant to run, not what happens to.
        $note = "This host's services were stopped and these could not be started again: $($failed -join ', '). Open Asset Management and choose 'Repair or update the host's services'."
        WriteRepair $wanted $failed 'prepared' $held.what $note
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
      if (Test-Path -LiteralPath $lock) { Fail 1 "The maintenance lock ($lock) could not be removed." }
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
    'keep-file' {
      if (-not (Owned)) { Fail 4 'The maintenance lock is not this installer''s.' }
      $copy = "$File.before-update"
      $proof = "$copy.sha256"
      if (Test-Path -LiteralPath $copy) {
        # A copy from an earlier attempt is the original only if it still matches the hash recorded when it was
        # made. A copy with no record, or one that does not match it, proves nothing: nothing is written over.
        if ((Test-Path -LiteralPath $proof) -and ((Get-Content -LiteralPath $proof -Raw).Trim() -eq (Hash $copy))) { exit 0 }
        Fail 10 "The kept copy of $File has no verified original hash. Nothing was overwritten."
      }
      $original = Hash $File
      $staged = "$copy.staging-" + [guid]::NewGuid().ToString('N')
      Copy-Item -LiteralPath $File -Destination $staged
      if ((Hash $staged) -ne $original) {
        [IO.File]::Delete($staged)
        Fail 10 "A copy of $File could not be kept."
      }
      # The copy first, then the record that vouches for it: a copy without its record is never trusted.
      [IO.File]::Move($staged, $copy)
      Publish $proof $original
      exit 0
    }
    'restore-file' {
      if (-not (Owned)) { Fail 4 'The maintenance lock is not this installer''s.' }
      $copy = "$File.before-update"
      $proof = "$copy.sha256"
      if (-not (Test-Path -LiteralPath $copy)) { Fail 10 "There is no kept copy of $File." }
      if (-not (Test-Path -LiteralPath $proof)) { Fail 10 "The kept copy of $File has no verified original hash, so it was not put back." }
      $original = (Get-Content -LiteralPath $proof -Raw).Trim()
      if ((Hash $copy) -ne $original) { Fail 10 "The kept copy of $File is not the original, so it was not put back." }
      Copy-Item -LiteralPath $copy -Destination $File -Force
      if ((Hash $File) -ne $original) { Fail 10 "$File could not be put back." }
      [IO.File]::Delete($copy)
      [IO.File]::Delete($proof)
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
