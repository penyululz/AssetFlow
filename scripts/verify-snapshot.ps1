<#
  Runs the full verification on a snapshot of a commit, in a separate working copy (.verify),
  so development can continue in the main folder while the tests run.
  Usage: powershell -File scripts\verify-snapshot.ps1 [commit]   (default: HEAD)
  Result: .verify-result.txt in the project folder.

  The copy keeps its own node_modules (the build does not follow a linked one). It is installed once
  from package-lock.json and reused; it is reinstalled only when the lockfile changes.
#>
param([string]$Commit = "HEAD")
$root = Split-Path $PSScriptRoot -Parent
$copy = Join-Path $root ".verify"
$env:Path = "$root\.tools\node;$root\.tools\git\cmd;$env:Path"
Set-Location $root
$sha = (git rev-parse --short $Commit).Trim()
$full = (git rev-parse $Commit).Trim()
if (-not (Test-Path (Join-Path $copy ".git"))) {
  git worktree prune
  git worktree add --detach $copy $full | Out-Null
} else {
  git -C $copy checkout --detach --force $full | Out-Null
  git -C $copy clean -fd -e node_modules -e .devdb -e .lock-hash | Out-Null
}
Set-Location $copy
# A link is fine for the throwaway database cluster (only its state file and data are read).
$devdb = Join-Path $copy ".devdb"
if (-not (Test-Path $devdb)) { New-Item -ItemType Junction -Path $devdb -Target (Join-Path $root ".devdb") | Out-Null }
$lock = (Get-FileHash (Join-Path $copy "package-lock.json") -Algorithm SHA256).Hash
$marker = Join-Path $copy ".lock-hash"
$modules = Join-Path $copy "node_modules"
# An earlier version of this script linked node_modules; replace the link with a real install.
if ((Test-Path $modules) -and ((Get-Item $modules).Attributes -band [IO.FileAttributes]::ReparsePoint)) { [System.IO.Directory]::Delete($modules, $false) }
if (-not (Test-Path $modules) -or -not (Test-Path $marker) -or (Get-Content $marker -Raw).Trim() -ne $lock) {
  & npm ci --no-fund --no-audit 2>&1 | Out-Null
  Set-Content -Path $marker -Value $lock
}
$env:LR3_PG_BIN = "$root\.tools\pgsql\bin"
$env:AM_TOOLS_DIR = "$root\.tools"   # the host runtime tests need Node, PostgreSQL and Caddy; the copy has no .tools of its own
$env:E2E_PORT = "4420"   # the main folder's own test runs use 4410
$started = Get-Date
$out = & npm run verify 2>&1 | Out-String
$code = $LASTEXITCODE
$lines = ($out -split "`n") | Where-Object { $_ -match "Every form|Test Files|Tests |Compiled|^\s+(x|✘)\s|passed|failed|flaky|error TS|Error:" } | ForEach-Object { if ($_.Length -gt 220) { $_.Substring(0, 220) } else { $_ } }
$summary = @("commit $sha", "started $($started.ToString('yyyy-MM-dd HH:mm'))", "finished $((Get-Date).ToString('yyyy-MM-dd HH:mm'))", "exit code $code", "") + $lines
Set-Content -Path (Join-Path $root ".verify-result.txt") -Value $summary -Encoding utf8
Set-Content -Path (Join-Path $root ".verify-output.txt") -Value $out -Encoding utf8
exit $code
