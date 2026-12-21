<#
  Makes a copied project ready to work on a new computer, and checks it. Run from the project folder:

    powershell -ExecutionPolicy Bypass -File scripts\setup-new-machine.ps1          # set up + quick checks
    powershell -ExecutionPolicy Bypass -File scripts\setup-new-machine.ps1 -Full    # also the full test suites and build

  Steps (each says what it found; the script stops at the first failure):
   1. the portable tools in .tools (pinned Node and npm, MinGit, PostgreSQL 17), extracted from .tools\downloads if missing
   2. the Git repository and its state
   3. warnings: a cloud-synced project folder, low memory
   4. npm ci for the application and for desktop\ (needs the Internet once: packages, Electron, Chromium)
   5. Chromium for the browser tests
   6. the throwaway development database (.devdb) and .env.local
   7. typecheck and the forms check
   8. with -Full: unit/API tests, production build, browser tests

  It never touches %LOCALAPPDATA%\AssetManagement (the installed program's records).
#>
param([switch]$Full, [switch]$SkipInstall)
$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $root
$started = Get-Date
function Step($text) { Write-Host ""; Write-Host "== $text" -ForegroundColor Cyan }
function Ok($text) { Write-Host "   ok  $text" -ForegroundColor Green }
function Warn($text) { Write-Host "   !!  $text" -ForegroundColor Yellow }
function Run($what, [scriptblock]$command) {
  & $command
  if ($LASTEXITCODE -ne 0) { throw "$what failed (exit code $LASTEXITCODE)." }
  Ok $what
}

Step "1. Portable tools in .tools"
$tools = @(
  @{ Name = "Node.js"; Exe = ".tools\node\node.exe"; Zip = "node-v26.15.0-win-x64.zip"; Into = ".tools\node"; Url = "https://nodejs.org/dist/v26.15.0/node-v26.15.0-win-x64.zip"; Sha256 = "879421A4C4FC4C77A55C8E12AC1E1DADB3C4D4A52292D89D86A853468BA97F53" },
  @{ Name = "Git";        Exe = ".tools\git\cmd\git.exe";       Zip = "MinGit-2.56.0.2-64-bit.zip";                  Into = ".tools\git";   Url = "https://github.com/git-for-windows/git/releases (MinGit 2.56.0.2 64-bit)" },
  @{ Name = "PostgreSQL"; Exe = ".tools\pgsql\bin\postgres.exe"; Zip = "postgresql-17.12-1-windows-x64-binaries.zip"; Into = ".tools";       Url = "https://www.enterprisedb.com/download-postgresql-binaries (17.12, Windows x64 zip)"; Sha256 = "A2CD8A774389347B70BE7748AC4A37EF43CB6EE539C5FC3E85AE264B15E4A04C" }
)
foreach ($tool in $tools) {
  if (-not (Test-Path $tool.Exe)) {
    $zip = Join-Path ".tools\downloads" $tool.Zip
    if (-not (Test-Path $zip)) { throw "$($tool.Name) is missing: $($tool.Exe). Download $($tool.Url) into .tools\downloads\$($tool.Zip) and run this again." }
    if ($tool.Sha256 -and (Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash -ne $tool.Sha256) {
      throw "Checksum mismatch for $zip. Get a fresh copy from $($tool.Url)."
    }
    Warn "$($tool.Name) not found; extracting $zip"
    New-Item -ItemType Directory -Force $tool.Into | Out-Null
    # Windows' own tar reads zips far faster than Expand-Archive. The Node zip has a versioned top folder the
    # project does not use (stripped); the PostgreSQL zip carries pgAdmin, which nothing here needs (skipped).
    $tarArgs = @("-xf", $zip, "-C", $tool.Into)
    if ($tool.Name -eq "Node.js") { $tarArgs += @("--strip-components", "1") }
    if ($tool.Name -eq "PostgreSQL") { $tarArgs += @("--exclude", "pgsql/pgAdmin 4", "--exclude", "pgsql/StackBuilder") }
    & tar @tarArgs
    if ($LASTEXITCODE -ne 0) { throw "Extracting $zip failed (tar exit code $LASTEXITCODE)." }
    if (-not (Test-Path $tool.Exe)) { throw "Extracted $zip but $($tool.Exe) is still missing. Check the zip's layout." }
  }
}
$env:Path = "$root\.tools\node;$root\.tools\git\cmd;$env:Path"
$nodePin = (Get-Content -Raw .node-version).Trim()
if ((& .tools\node\node.exe -v) -ne "v$nodePin") { throw "Expected Node $nodePin. Move the old .tools\node folder aside and rerun setup with the pinned zip." }
$npmPin = (Get-Content -Raw package.json | ConvertFrom-Json).packageManager -replace '^npm@', ''
if ((& .tools\node\npm.cmd --version) -ne $npmPin) {
  if ($SkipInstall) { throw "Expected npm $npmPin. Run setup without -SkipInstall." }
  Run "Portable npm" { & .tools\node\npm.cmd install -g "npm@$npmPin" --prefix "$root\.tools\node" --ignore-scripts --no-audit --no-fund }
  if ((& .tools\node\npm.cmd --version) -ne $npmPin) { throw "Could not install portable npm $npmPin." }
}
Ok "node $nodePin, npm $npmPin"
Ok "$(git --version)"
Ok "$(& .tools\pgsql\bin\postgres.exe --version)"

Step "2. Git repository"
if (-not (Test-Path ".git")) { throw "There is no .git folder. Copy the whole project folder, including the hidden .git folder (scripts\pack-for-move.ps1 does)." }
# A copy keeps the original file ownership; Git refuses folders owned by another account unless told otherwise.
# (cmd /c: Windows PowerShell turns a native program's redirected error output into an exception.)
$probe = cmd /c "git status --short 2>&1"
if ($LASTEXITCODE -ne 0 -and ($probe -join " ") -match "dubious ownership") {
  git config --global --add safe.directory ($root -replace '\\', '/')
  Warn "Git did not trust a folder copied from another account; marked it as safe for this Windows account."
}
git rev-parse --is-inside-work-tree | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Git cannot read this repository: $($probe -join ' ')" }
Ok "branch $(git rev-parse --abbrev-ref HEAD), commit $(git log --oneline -1)"
$changes = git status --short
if ($changes) { Warn "Uncommitted changes:"; $changes | ForEach-Object { Write-Host "       $_" } } else { Ok "working tree clean" }

Step "3. Machine warnings"
$synced = @("OneDrive", "Google Drive", "GoogleDrive", "Dropbox", "iCloud") | Where-Object { $root -match [regex]::Escape($_) }
if ($synced) { Warn "The project is inside a cloud-synced folder ($($synced -join ', ')). Builds and tests write thousands of files; on the old PC this made Google Drive hold ~24 GB of memory. Move the project to e.g. C:\dev\labreport-v3." }
if ($root -match '\\Documents\\|\\Desktop\\') { Warn "The project is under Documents or Desktop. If Google Drive, OneDrive or another backup syncs that folder, move the project to e.g. C:\dev\labreport-v3." }
$os = Get-CimInstance Win32_OperatingSystem
$ramGb = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)
$commitFreeGb = [math]::Round($os.FreeVirtualMemory / 1MB, 1)
Ok "RAM $ramGb GB, free commit memory $commitFreeGb GB, $([Environment]::ProcessorCount) logical processors"
if ($commitFreeGb -lt 4) { Warn "Less than 4 GB of commit memory is free. Find the process holding it (Task Manager > Details > Commit size) before running the full suites." }

if (-not $SkipInstall) {
  Step "4. Packages (npm ci): needs the Internet"
  Run "npm ci (application)" { npm ci --no-audit --no-fund }
  Push-Location desktop
  try { Run "npm ci (desktop: Electron, electron-builder)" { npm ci --no-audit --no-fund } } finally { Pop-Location }

  Step "5. Chromium for the browser tests"
  Run "playwright install chromium" { npx playwright install chromium }
}

Step "6. Development database"
Run "throwaway PostgreSQL cluster in .devdb and database lr3_dev (.env.local written)" { npx tsx scripts/devdb.ts dev }

Step "7. Quick checks"
Run "typecheck" { npx tsc --noEmit }
Run "forms check" { npx tsx scripts/check-forms.ts }

if ($Full) {
  Step "8. Full verification (about 25 minutes)"
  Run "unit and API tests" { npx vitest run }
  Run "production build" { npx next build }
  Run "browser tests" { npx playwright test }
}

Write-Host ""
Write-Host "Ready, in $([math]::Round(((Get-Date) - $started).TotalMinutes)) minutes." -ForegroundColor Green
if (-not $Full) { Write-Host "Run again with -Full for the complete test suites and the build." }
Write-Host "For each new PowerShell window: `$env:Path = `"$root\.tools\node;$root\.tools\git\cmd;`$env:Path`""
