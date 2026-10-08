<#
  Makes a clean copy of the project for publishing, in dist\public-repo.

  The working repository's history has internal notes and the developer's e-mail address in every commit.
  This script publishes neither: it exports the current files, leaves out the internal documents, starts a
  NEW history with one commit, and stops. It does not create a GitHub repository and does not push: that
  needs your GitHub sign-in, and is yours to do (the commands are printed at the end).

  Usage:
    powershell -ExecutionPolicy Bypass -File scripts\prepare-public-repo.ps1 -AuthorName "Your Name" -AuthorEmail "you@users.noreply.github.com"
#>
param(
  [Parameter(Mandatory = $true)][string]$AuthorName,
  [Parameter(Mandatory = $true)][string]$AuthorEmail
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$git = Join-Path $root '.tools\git\cmd\git.exe'
if (-not (Test-Path $git)) { $git = 'git' }
$target = Join-Path $root 'dist\public-repo'
if (Test-Path $target) { throw "$target already exists. Move it away first; it is not overwritten." }

# Internal documents that are not for publication.
$internal = @('PROJECT-HANDOVER.md', 'docs/REQUIREMENTS-MATRIX.md')

if (& $git -C $root status --porcelain) { throw 'There are uncommitted changes. Commit them first, so what is published is exactly a commit.' }
New-Item -ItemType Directory -Force $target | Out-Null
$archive = Join-Path $env:TEMP "asset-management-export-$(Get-Random).tar"
& $git -C $root archive --format=tar -o $archive HEAD
tar -xf $archive -C $target
[IO.File]::Delete($archive)
foreach ($file in $internal) {
  $path = Join-Path $target $file
  if (Test-Path $path) { [IO.File]::Delete($path) }
}

# Nothing private may be published. These are looked for in every text file of the copy.
$forbidden = @('gmail\.com', 'Users\\[A-Za-z0-9]+\\', 'BEGIN (RSA |EC )?PRIVATE KEY')
$hits = Get-ChildItem $target -Recurse -File |
  Where-Object { $_.Length -lt 2MB -and $_.Extension -notin '.png', '.ico', '.exe' -and $_.Name -ne 'package-lock.json' -and $_.Name -ne 'prepare-public-repo.ps1' } |
  Select-String -Pattern $forbidden -ErrorAction SilentlyContinue |
  Where-Object { $_.Line -notmatch 'Users\\\\Public|noreply|not\.toContain' }
if ($hits) {
  $hits | Select-Object -First 20 | ForEach-Object { '{0}:{1}: {2}' -f $_.Path.Replace($target, ''), $_.LineNumber, $_.Line.Trim().Substring(0, [Math]::Min(120, $_.Line.Trim().Length)) }
  throw 'The copy holds something that looks private (listed above). Nothing was committed.'
}

& $git -C $target init -q -b main
& $git -C $target config user.name $AuthorName
& $git -C $target config user.email $AuthorEmail
& $git -C $target add -A
& $git -C $target commit -q -m 'Asset Management 3.0.0'
$count = (& $git -C $target ls-files | Measure-Object).Count
Write-Host "A clean copy with $count files and one commit is in $target"
Write-Host ''
Write-Host 'To publish it:'
Write-Host '  1. On github.com, create a new EMPTY repository (no README, no licence), for example "asset-management".'
Write-Host "  2. cd `"$target`""
Write-Host '  3. git remote add origin https://github.com/<your-account>/asset-management.git'
Write-Host '  4. git push -u origin main        (GitHub asks you to sign in)'
Write-Host '  5. On the repository page: Releases, Draft a new release, tag v3.0.0, and attach dist\installer\Asset-Management-Setup-3.0.0.exe'
