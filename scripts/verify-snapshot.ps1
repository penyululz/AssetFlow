<#
  Runs the full verification on a snapshot of a commit, in a separate working copy (.verify),
  so development can continue in the main folder while the tests run.
  Usage: powershell -File scripts\verify-snapshot.ps1 [commit]   (default: HEAD)
  Result: .verify-result.txt in the project folder.
#>
param([string]$Commit = "HEAD")
$root = Split-Path $PSScriptRoot -Parent
$copy = Join-Path $root ".verify"
$env:Path = "$root\.tools\node;$root\.tools\git\cmd;$env:Path"
Set-Location $root
$sha = (git rev-parse --short $Commit).Trim()
if (Test-Path $copy) {
  # Unlink the shared folders first. A non-recursive delete of a link removes only the link, never what it points to.
  foreach ($link in "node_modules", ".devdb") {
    $path = Join-Path $copy $link
    if (Test-Path $path) { [System.IO.Directory]::Delete($path, $false) }
  }
  git worktree remove --force $copy
}
git worktree prune
git worktree add --detach $copy $Commit | Out-Null
# Share the installed packages and the throwaway database cluster instead of duplicating them.
New-Item -ItemType Junction -Path (Join-Path $copy "node_modules") -Target (Join-Path $root "node_modules") | Out-Null
New-Item -ItemType Junction -Path (Join-Path $copy ".devdb") -Target (Join-Path $root ".devdb") | Out-Null
Set-Location $copy
$env:LR3_PG_BIN = "$root\.tools\pgsql\bin"
$env:E2E_PORT = "4420"   # the main folder's own test runs use 4410
$started = Get-Date
$out = & npm run verify 2>&1 | Out-String
$code = $LASTEXITCODE
$lines = ($out -split "`n") | Where-Object { $_ -match "Every form|Test Files|Tests |Compiled|^\s+(x|✘)\s|passed|failed|flaky|error TS|Error:" }
$summary = @("commit $sha", "started $($started.ToString('yyyy-MM-dd HH:mm'))", "finished $((Get-Date).ToString('yyyy-MM-dd HH:mm'))", "exit code $code", "") + $lines
Set-Content -Path (Join-Path $root ".verify-result.txt") -Value $summary -Encoding utf8
Set-Content -Path (Join-Path $root ".verify-output.txt") -Value $out -Encoding utf8
exit $code
