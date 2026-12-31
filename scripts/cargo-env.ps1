# Runs cargo with the first usable Rust + MinGW toolchain it can find, in this order:
#   1. cargo/gcc already on PATH (system toolchain)
#   2. toolchain installed inside this repo: <repo>\tools\rust + <repo>\tools\mingw (only when the repo path has no spaces)
#   3. VCORE_TOOLS_DIR - process env, then the persisted User/Machine env var
#   4. default space-free fallback install dir used by scripts\setup-rust.ps1:
#      %LOCALAPPDATA%\vcore-desktop-tools (or %USERPROFILE%\vcore-desktop-tools)
# GNU gcc/ld cannot link when its own install path contains a space ("VCORE DESKTOP" splits -B/-L paths),
# so any candidate root that contains whitespace is skipped. Nothing here is hardcoded to a drive or
# machine: candidates come from PATH, this script's own location, environment or the user profile.
# Uses a space-free CARGO_TARGET_DIR when the workspace path contains spaces so GNU windres never splits -I paths.
$ErrorActionPreference = 'Stop'

$scriptDir = $PSScriptRoot -replace '^\\\\\?\\UNC\\', '\\' -replace '^\\\\\?\\', ''
$repoRoot = Split-Path -Parent $scriptDir

if (-not $env:CARGO_TARGET_DIR -and ($repoRoot -match '\s')) {
    $candidate = if ($env:LOCALAPPDATA -and ($env:LOCALAPPDATA -notmatch '\s')) {
        Join-Path $env:LOCALAPPDATA 'vcore-desktop-target'
    } elseif ($env:USERPROFILE -and ($env:USERPROFILE -notmatch '\s')) {
        Join-Path $env:USERPROFILE 'vcore-desktop-target'
    } else {
        Join-Path ([System.IO.Path]::GetTempPath()) 'vcore-desktop-target'
    }
    $env:CARGO_TARGET_DIR = $candidate
}

$cargoExe = $null

# 1) System toolchain already on PATH
$sysCargo = Get-Command cargo -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
$sysGcc = Get-Command gcc -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if ($sysCargo -and $sysGcc) {
    $cargoExe = $sysCargo.Source
}

# 2) Repo-local tools\, 3) VCORE_TOOLS_DIR, 4) default space-free fallback install dir
$toolRoots = New-Object System.Collections.Generic.List[string]
$repoTools = Join-Path $repoRoot 'tools'
$repoToolsSkippedForSpaces = $false
if ($repoRoot -notmatch '\s') {
    $toolRoots.Add($repoTools)
} elseif (Test-Path (Join-Path $repoTools 'rust\cargo\bin\cargo.exe')) {
    $repoToolsSkippedForSpaces = $true
}

$envDirs = @(
    $env:VCORE_TOOLS_DIR,
    [Environment]::GetEnvironmentVariable('VCORE_TOOLS_DIR', 'User'),
    [Environment]::GetEnvironmentVariable('VCORE_TOOLS_DIR', 'Machine')
)
foreach ($dir in $envDirs) {
    $trimmed = if ($dir) { $dir.Trim() } else { '' }
    if ($trimmed -and -not ($toolRoots -contains $trimmed)) {
        $toolRoots.Add($trimmed)
    }
}

if ($env:LOCALAPPDATA) {
    $fallback = Join-Path $env:LOCALAPPDATA 'vcore-desktop-tools'
    if (-not ($toolRoots -contains $fallback)) { $toolRoots.Add($fallback) }
}
if ($env:USERPROFILE) {
    $fallback = Join-Path $env:USERPROFILE 'vcore-desktop-tools'
    if (-not ($toolRoots -contains $fallback)) { $toolRoots.Add($fallback) }
}

$skippedSpaceDirs = New-Object System.Collections.Generic.List[string]
foreach ($toolsRoot in $toolRoots) {
    if ($cargoExe) { break }
    if (-not $toolsRoot) { continue }
    if ($toolsRoot -match '\s') {
        if (Test-Path (Join-Path $toolsRoot 'rust\cargo\bin\cargo.exe')) {
            $skippedSpaceDirs.Add($toolsRoot)
        }
        continue
    }

    $cargoHome = Join-Path $toolsRoot 'rust\cargo'
    $cargoBin = Join-Path $cargoHome 'bin'
    $mingwBin = Join-Path $toolsRoot 'mingw\mingw64\bin'
    $cargoCandidate = Join-Path $cargoBin 'cargo.exe'
    if (-not (Test-Path $cargoCandidate)) { continue }
    if (-not (Test-Path (Join-Path $mingwBin 'gcc.exe'))) { continue }

    $env:RUSTUP_HOME = Join-Path $toolsRoot 'rust\rustup'
    $env:CARGO_HOME = $cargoHome
    $env:PATH = "$cargoBin;$mingwBin;$env:PATH"
    $cargoExe = $cargoCandidate
}

# A system cargo still needs the MinGW linker: borrow gcc from a space-free tools folder when PATH has none.
if ($cargoExe -and -not (Get-Command gcc -CommandType Application -ErrorAction SilentlyContinue)) {
    foreach ($toolsRoot in $toolRoots) {
        if (-not $toolsRoot -or ($toolsRoot -match '\s')) { continue }
        $mingwBin = Join-Path $toolsRoot 'mingw\mingw64\bin'
        if (Test-Path (Join-Path $mingwBin 'gcc.exe')) {
            $env:PATH = "$mingwBin;$env:PATH"
            break
        }
    }
}

if (-not $cargoExe) {
    if ($repoToolsSkippedForSpaces -or $skippedSpaceDirs.Count -gt 0) {
        Write-Host "Ignoring Rust/MinGW toolchain(s) under a path with spaces (GNU ld cannot link from such a path):" -ForegroundColor Yellow
        if ($repoToolsSkippedForSpaces) { Write-Host "  - $repoTools" -ForegroundColor Yellow }
        foreach ($d in $skippedSpaceDirs) { Write-Host "  - $d" -ForegroundColor Yellow }
    }
    Write-Error "Rust + MinGW toolchain not found in a space-free path. Move the project to a folder without spaces (e.g. C:\Projects\VCORE-DESKTOP), or run scripts\setup-rust.ps1 (installs to %LOCALAPPDATA%\vcore-desktop-tools when the repo path has spaces), or set VCORE_TOOLS_DIR to a space-free folder that has rust\ and mingw\ inside."
    exit 1
}

Push-Location $repoRoot
try {
    if ($args[0] -eq 'quick-dev') {
        & node (Join-Path $repoRoot 'ui\scripts\quick-dev.mjs') $args[1] $cargoExe
        exit $LASTEXITCODE
    }

    $isReleaseDesktopBuild = ($args -contains 'build') -and ($args -contains '--release') -and ($args -contains 'vcore-cowork-desktop')
    $targetDir = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $repoRoot 'target' }
    $mainExe = Join-Path (Join-Path $targetDir 'release') 'vcore-cowork-desktop.exe'
    $stashedRunningExe = $null
    $isLocked = $false

    if ($isReleaseDesktopBuild -and (Test-Path $mainExe)) {
        try {
            $fs = [System.IO.File]::Open($mainExe, 'Open', 'ReadWrite', 'None')
            $fs.Close()
        } catch {
            $isLocked = $true
        }
        if (-not $isLocked) {
            $runningProc = Get-Process -Name 'vcore-cowork-desktop' -ErrorAction SilentlyContinue | Where-Object {
                try { $_.Path -eq $mainExe } catch { $true }
            }
            if ($runningProc) { $isLocked = $true }
        }
    }

    if ($isLocked) {
        $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
        $stashedRunningExe = Join-Path (Join-Path $targetDir 'release') "vcore-cowork-desktop-running-$stamp.exe"
        Write-Host "[cargo-env] Detected running vcore-cowork-desktop.exe (file locked)." -ForegroundColor Yellow
        Write-Host "[cargo-env] Building new executable with an alternate filename so your running app is not interrupted..." -ForegroundColor Yellow
        Move-Item -Path $mainExe -Destination $stashedRunningExe -Force
    }

    & $cargoExe @args
    $code = $LASTEXITCODE

    if ($isLocked -and $stashedRunningExe) {
        if ($code -eq 0 -and (Test-Path $mainExe)) {
            $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
            $altExe = Join-Path (Join-Path $targetDir 'release') "vcore-cowork-desktop-$stamp.exe"
            Move-Item -Path $mainExe -Destination $altExe -Force
            try { Move-Item -Path $stashedRunningExe -Destination $mainExe -Force } catch {}
            Write-Host ""
            Write-Host "[cargo-env] Build succeeded! Because vcore-cowork-desktop.exe was running, the new binary was saved as:" -ForegroundColor Green
            Write-Host "  $altExe" -ForegroundColor Cyan
            Write-Host ""
        } else {
            try { Move-Item -Path $stashedRunningExe -Destination $mainExe -Force } catch {}
        }
    }

    exit $code
} finally {
    Pop-Location
}
