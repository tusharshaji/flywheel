# Syncs Flywheel with a new upstream T3 Code ref via 3-way diff apply.
# Usage: .\scripts\sync-upstream.ps1 [upstream-ref]
# Never commits, never pushes, and never deletes files outside git.
param([Parameter(Position = 0)][string] $Ref = "")

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Fail([string] $Message) {
  [Console]::Error.WriteLine("Error: $Message")
  exit 1
}

$repoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $repoRoot
try {
  if (& git status --porcelain) { Fail "working tree is not clean. Commit or clean changes before syncing." }
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  $upstreamFile = Join-Path $repoRoot "UPSTREAM.md"
  if (-not (Test-Path -LiteralPath $upstreamFile)) { Fail "UPSTREAM.md not found in $repoRoot." }

  $content = [System.IO.File]::ReadAllText($upstreamFile)
  $match = [regex]::Match($content, '(?m)^Last synced:\s*([0-9a-fA-F]{7,40})\s*$')
  if (-not $match.Success) { Fail "could not read 'Last synced: <sha>' from UPSTREAM.md." }
  $lastSha = $match.Groups[1].Value

  $null = & git config --get remote.upstream.url
  if ($LASTEXITCODE -ne 0) { Fail "git remote 'upstream' is not configured (expected https://github.com/pingdotgg/t3code.git)." }

  Write-Host "Fetching upstream --tags..."
  & git fetch upstream --tags
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  $targetRef = $Ref.Trim()
  if (-not $targetRef) {
    $tags = @(& git -c versionsort.suffix=- tag -l "v[0-9]*" --sort=-version:refname)
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    $targetRef = $tags | Where-Object { $_ -match '^v\d+\.\d+\.\d+$' } | Select-Object -First 1
    if (-not $targetRef -and $tags.Count -gt 0) { $targetRef = $tags[0] }
  }
  if (-not $targetRef) { Fail "no upstream tag found. Pass a ref explicitly." }

  $lastCommit = ([string](& git rev-parse --verify "$lastSha^{commit}")).Trim()
  if ($LASTEXITCODE -ne 0 -or $lastCommit -notmatch '^[0-9a-f]{40}$') { Fail "invalid last synced commit '$lastSha'." }
  $targetCommit = ([string](& git rev-parse --verify "$targetRef^{commit}")).Trim()
  if ($LASTEXITCODE -ne 0 -or $targetCommit -notmatch '^[0-9a-f]{40}$') { Fail "invalid target ref '$targetRef'." }

  if ($lastCommit -eq $targetCommit) {
    Write-Host "Already synced to $targetRef ($targetCommit)."
    exit 0
  }

  Write-Host "Applying upstream diff: $lastCommit -> $targetRef ($targetCommit)"
  $pipeCmd = "git diff --binary $lastCommit $targetCommit -- . :!.repos | git apply -3 --allow-empty"
  if ($env:OS -eq "Windows_NT") { & cmd.exe /d /c $pipeCmd } else { & sh -c $pipeCmd }
  $applyStatus = $LASTEXITCODE

  $conflicts = @(& git diff --name-only --diff-filter=U | Where-Object { $_ })
  if ($applyStatus -ne 0 -or $conflicts.Count -gt 0) {
    if ($conflicts.Count -gt 0) {
      [Console]::Error.WriteLine("Conflicted files:")
      foreach ($file in $conflicts) { [Console]::Error.WriteLine($file) }
    }
    Fail "sync stopped with conflicts or patch errors. Resolve them, set 'Last synced: $targetCommit' in UPSTREAM.md, and commit manually."
  }

  & node scripts/rebrand-flywheel.mjs
  if ($LASTEXITCODE -ne 0) { Fail "Flywheel rebranding failed." }

  $updated = [regex]::Replace($content, '(?m)^Last synced:[^\r\n]*', "Last synced: $targetCommit")
  [System.IO.File]::WriteAllText($upstreamFile, $updated, (New-Object System.Text.UTF8Encoding($false)))
  Write-Host "Synced cleanly to $targetRef ($targetCommit). Updated UPSTREAM.md. Review changes and commit manually."
} finally {
  Pop-Location
}
