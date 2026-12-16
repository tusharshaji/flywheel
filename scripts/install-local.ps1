# Builds the Windows installer from this checkout and installs it over the local Flywheel app.
# Usage: .\scripts\install-local.ps1 [-SkipInstall] [-Yes]
#   -SkipInstall  build release\Flywheel-*-x64.exe only
#   -Yes          close a running Flywheel without asking
# Your projects, threads and settings in ~/.flywheel/userdata are kept.
# Needs no Rust or Visual Studio: it reuses the resource monitor from an installed Flywheel or T3 Code.
param([switch] $SkipInstall, [switch] $Yes)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Fail([string] $Message) {
  [Console]::Error.WriteLine("Error: $Message")
  exit 1
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$installDir = Join-Path $env:LOCALAPPDATA "Programs\flywheel"
$installedExe = Join-Path $installDir "Flywheel.exe"

Push-Location $repoRoot
try {
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail "node is not on PATH. Install Node.js 26.14.0 or open a new terminal." }
  if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) { Fail "pnpm is not on PATH. Install pnpm 12.26.0 or open a new terminal." }
  if (& git status --porcelain) { Write-Warning "You have uncommitted changes; they will be included in this build." }
  if (-not (Test-Path -LiteralPath (Join-Path $repoRoot "node_modules"))) {
    pnpm install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  }

  $monitorDir = Join-Path $repoRoot "native\resource-monitor\target\x86_64-pc-windows-msvc\release"
  $monitor = Join-Path $monitorDir "t3-resource-monitor.exe"
  if (-not (Test-Path -LiteralPath $monitor)) {
    $source = @(
      (Join-Path $installDir "resources\resource-monitor\t3-resource-monitor.exe"),
      (Join-Path $env:LOCALAPPDATA "Programs\t3code\resources\resource-monitor\t3-resource-monitor.exe")
    ) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (-not $source) { Fail "no t3-resource-monitor.exe found. Install Flywheel or T3 Code once, or install Rust and build without this script." }
    New-Item -ItemType Directory -Force $monitorDir | Out-Null
    Copy-Item -LiteralPath $source -Destination $monitor
  }

  $env:Path = "$(Join-Path $repoRoot 'node_modules\.bin');$env:Path"
  $env:T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR = "true"
  # Skips the server compile cache: it adds ~70 files and trips the 80-file Windows payload check.
  $env:T3CODE_DESKTOP_UNTRUSTED_BUNDLE = "true"
  $releaseDir = Join-Path $repoRoot "release"
  $startedAt = Get-Date
  node scripts/build-desktop-artifact.ts --platform win --target nsis --arch x64 --output-dir $releaseDir
  if ($LASTEXITCODE -ne 0) { Fail "the build failed (exit $LASTEXITCODE)." }

  $installer = Get-ChildItem -LiteralPath $releaseDir -Filter "Flywheel-*-x64.exe" |
    Where-Object { $_.LastWriteTime -ge $startedAt } |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $installer) { Fail "the build finished but no new installer is in $releaseDir." }
  Write-Host "Built $($installer.FullName)"
  if ($SkipInstall) { exit 0 }

  $running = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $installedExe })
  if ($running.Count -gt 0) {
    if (-not $Yes) {
      $answer = Read-Host "Flywheel is running. Close it and install the new build? Any agent turn in progress will stop. [y/N]"
      if ($answer -notmatch '^(y|yes)$') { Write-Host "Not installed. Run $($installer.FullName) when ready."; exit 0 }
    }
    $running | ForEach-Object { $null = $_.CloseMainWindow() }
    $deadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $deadline -and @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $installedExe }).Count -gt 0) {
      Start-Sleep -Milliseconds 500
    }
    Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $installedExe } | Stop-Process -Force
  }

  $process = Start-Process -FilePath $installer.FullName -ArgumentList "/S" -PassThru -Wait
  if ($process.ExitCode -ne 0) { Fail "the installer exited with code $($process.ExitCode)." }
  Write-Host "Installed. Starting Flywheel..."
  Start-Process -FilePath $installedExe
} finally {
  Pop-Location
}
