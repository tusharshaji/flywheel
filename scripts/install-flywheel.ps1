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
  $tag = if ($env:FLYWHEEL_VERSION) {
    "v$($env:FLYWHEEL_VERSION.TrimStart('v'))"
  } else {
    (Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases/latest" -UseBasicParsing).tag_name
  }
  $releaseUrl = "https://github.com/$repo/releases/download/$tag"
  $url = "$releaseUrl/$asset"
  $installedExe = Join-Path $env:LOCALAPPDATA "Programs\flywheel\Flywheel.exe"

  function Get-FlywheelProcess { @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $installedExe }) }

  $installer = Join-Path ([IO.Path]::GetTempPath()) "Flywheel-Setup-$PID.exe"
  $checksums = "$installer.sha256"
  try {
    Write-Host "Downloading Flywheel..."
    try { Invoke-WebRequest -Uri $url -OutFile $installer -UseBasicParsing }
    catch { throw "Could not download $url ($($_.Exception.Message))" }

    $checksumsUrl = "$releaseUrl/SHA256SUMS.txt"
    $hasChecksums = $true
    try {
      Invoke-WebRequest -Uri $checksumsUrl -OutFile $checksums -UseBasicParsing
    } catch {
      $response = $_.Exception.PSObject.Properties['Response']
      if (!$response -or !$response.Value -or [int]$response.Value.StatusCode -ne 404) {
        throw "Could not download $checksumsUrl ($($_.Exception.Message))"
      }
      $hasChecksums = $false
      Write-Host "This release has no SHA256SUMS.txt. Continuing without checksum verification."
    }
    if ($hasChecksums) {
      $pattern = "^([0-9a-f]{64})  $([regex]::Escape($asset))$"
      $entries = @(Select-String -LiteralPath $checksums -Pattern $pattern)
      if ($entries.Count -ne 1) { throw "Expected one SHA-256 checksum for $asset in SHA256SUMS.txt." }
      $actual = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash
      if ($actual -ne $entries[0].Matches[0].Groups[1].Value) { throw "SHA-256 checksum mismatch for $asset." }
    }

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
    Remove-Item -LiteralPath $installer, $checksums -Force -ErrorAction SilentlyContinue
  }
}
