# Installs or updates the Flywheel desktop app on Windows from the latest GitHub Release.
#
#   irm https://raw.githubusercontent.com/tusharshaji/flywheel/main/scripts/install-flywheel.ps1 | iex
#
# Setting $env:FLYWHEEL_VERSION = "0.2.0" first installs that release instead of the latest.
# Your projects, threads and settings in ~/.flywheel/userdata are kept.
# Runs in its own scope so `iex` leaves the caller's preferences alone.
& {
  $ErrorActionPreference = "Stop"
  $ProgressPreference = "SilentlyContinue"
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

  $repo = "tusharshaji/flywheel"
  $asset = "Flywheel-Windows-x64.exe"
  $url = if ($env:FLYWHEEL_VERSION) {
    "https://github.com/$repo/releases/download/v$($env:FLYWHEEL_VERSION.TrimStart('v'))/$asset"
  } else {
    "https://github.com/$repo/releases/latest/download/$asset"
  }
  $installedExe = Join-Path $env:LOCALAPPDATA "Programs\flywheel\Flywheel.exe"

  function Get-FlywheelProcess { @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $installedExe }) }

  $installer = Join-Path ([IO.Path]::GetTempPath()) "Flywheel-Setup-$PID.exe"
  try {
    Write-Host "Downloading Flywheel..."
    try { Invoke-WebRequest -Uri $url -OutFile $installer -UseBasicParsing }
    catch { throw "Could not download $url ($($_.Exception.Message))" }

    if ((Get-FlywheelProcess).Count -gt 0) {
      $answer = Read-Host "Flywheel is running. Close it to update? Any agent turn in progress will stop. [Y/n]"
      if ($answer -match '^(n|no)$') { Write-Host "Not installed."; return }
      Get-FlywheelProcess | ForEach-Object { $null = $_.CloseMainWindow() }
      $deadline = (Get-Date).AddSeconds(15)
      while ((Get-Date) -lt $deadline -and (Get-FlywheelProcess).Count -gt 0) { Start-Sleep -Milliseconds 500 }
      Get-FlywheelProcess | Stop-Process -Force
    }

    Write-Host "Installing..."
    $process = Start-Process -FilePath $installer -ArgumentList "/S" -PassThru -Wait
    if ($process.ExitCode -ne 0) { throw "The installer exited with code $($process.ExitCode)." }
    Write-Host "Flywheel is installed. Starting it..."
    Start-Process -FilePath $installedExe
  } finally {
    Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue
  }
}
