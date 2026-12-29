# Verify or install the Rust + MinGW-w64 toolchain for VCORE Cowork Desktop.
# Everything is resolved relative to this repo, the environment or the user profile - no drive letters,
# no sibling repos, no hardcoded paths:
#   1. System cargo + gcc already on PATH
#   2. Existing usable toolchain:
#        - <repo>\tools when the repo path has NO spaces
#        - VCORE_TOOLS_DIR (process, User or Machine env)
#        - %LOCALAPPDATA%\vcore-desktop-tools (default fallback used by scripts\cargo-env.ps1)
#   3. Install into <repo>\tools when the repo path has no spaces, otherwise into a space-free fallback
#      (%LOCALAPPDATA%\vcore-desktop-tools, then %USERPROFILE%\vcore-desktop-tools) and persist
#      VCORE_TOOLS_DIR for the current user.
# GNU gcc/ld cannot link when the toolchain install path contains a space ("VCORE DESKTOP" splits
# its -B/-L paths), so toolchains under a path with spaces are skipped.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$repoRoot = Split-Path -Parent $PSScriptRoot

# 1. Check system PATH first (cargo + gcc are both required for the windows-gnu target)
$sysCargo = Get-Command cargo -ErrorAction SilentlyContinue
$sysGcc = Get-Command gcc -ErrorAction SilentlyContinue
if ($sysCargo -and $sysGcc) {
    Write-Host "Using system Rust + MinGW toolchain:" -ForegroundColor Green
    & (Get-Command rustc -ErrorAction SilentlyContinue).Source --version 2>$null
    & $sysCargo.Source --version
    & $sysGcc.Source --version | Select-Object -First 1
    exit 0
}

$repoTools = Join-Path $repoRoot 'tools'
$repoIsSpaceFree = ($repoRoot -notmatch '\s')

$candidateRoots = New-Object System.Collections.Generic.List[string]
if ($repoIsSpaceFree) { $candidateRoots.Add($repoTools) }
foreach ($dir in @($env:VCORE_TOOLS_DIR, [Environment]::GetEnvironmentVariable('VCORE_TOOLS_DIR', 'User'), [Environment]::GetEnvironmentVariable('VCORE_TOOLS_DIR', 'Machine'))) {
    $trimmed = if ($dir) { $dir.Trim() } else { '' }
    if ($trimmed -and -not ($candidateRoots -contains $trimmed)) { $candidateRoots.Add($trimmed) }
}
$fallbackRoots = New-Object System.Collections.Generic.List[string]
if ($env:LOCALAPPDATA -and ($env:LOCALAPPDATA -notmatch '\s')) {
    $fallbackRoots.Add((Join-Path $env:LOCALAPPDATA 'vcore-desktop-tools'))
}
if ($env:USERPROFILE -and ($env:USERPROFILE -notmatch '\s')) {
    $fallbackRoots.Add((Join-Path $env:USERPROFILE 'vcore-desktop-tools'))
}

function Test-UsableRoot([string]$root) {
    if (-not $root -or ($root -match '\s')) { return $false }
    return (Test-Path (Join-Path $root 'rust\cargo\bin\cargo.exe')) -and (Test-Path (Join-Path $root 'mingw\mingw64\bin\gcc.exe'))
}

function Show-Ready([string]$root) {
    $cargo = Join-Path $root 'rust\cargo\bin\cargo.exe'
    $rustc = Join-Path $root 'rust\cargo\bin\rustc.exe'
    $gcc = Join-Path $root 'mingw\mingw64\bin\gcc.exe'
    $env:RUSTUP_HOME = Join-Path $root 'rust\rustup'
    $env:CARGO_HOME = Join-Path $root 'rust\cargo'
    $env:PATH = "$(Split-Path -Parent $cargo);$(Split-Path -Parent $gcc);$env:PATH"
    Write-Host "Rust + MinGW-w64 ready at: $root" -ForegroundColor Green
    & $rustc --version
    & $cargo --version
    & $gcc --version | Select-Object -First 1
}

# 2. Existing usable toolchain in a space-free path?
$existingRoots = New-Object System.Collections.Generic.List[string]
foreach ($r in $candidateRoots) { $existingRoots.Add($r) }
foreach ($r in $fallbackRoots) { if (-not ($existingRoots -contains $r)) { $existingRoots.Add($r) } }
foreach ($root in $existingRoots) {
    if (Test-UsableRoot $root) {
        if (-not $repoIsSpaceFree -and $root -ne $repoTools) {
            Write-Host "Repo path contains spaces; using space-free toolchain at $root (GNU ld cannot link from '$repoTools')." -ForegroundColor Yellow
        }
        Show-Ready $root
        exit 0
    }
}

if (-not $repoIsSpaceFree -and (Test-Path (Join-Path $repoTools 'rust\cargo\bin\cargo.exe'))) {
    Write-Host "Ignoring existing toolchain under '$repoTools': its path contains spaces and GNU ld cannot link from it." -ForegroundColor Yellow
}

# 3. Install a self-contained toolchain into the first space-free root
$toolsRoot = $null
if ($repoIsSpaceFree) {
    $toolsRoot = $repoTools
} else {
    foreach ($r in $candidateRoots) { if ($r -and ($r -notmatch '\s')) { $toolsRoot = $r; break } }
    if (-not $toolsRoot) { $toolsRoot = $fallbackRoots | Select-Object -First 1 }
    if (-not $toolsRoot) { $toolsRoot = Join-Path $env:TEMP 'vcore-desktop-tools' }
    Write-Host "Repo path contains spaces; installing toolchain into space-free path: $toolsRoot" -ForegroundColor Yellow
}

$rustHome = Join-Path $toolsRoot 'rust'
$mingwRoot = Join-Path $toolsRoot 'mingw'
$mingwBin = Join-Path $mingwRoot 'mingw64\bin'
$env:RUSTUP_HOME = Join-Path $rustHome 'rustup'
$env:CARGO_HOME = Join-Path $rustHome 'cargo'
$rustupInit = Join-Path $rustHome 'rustup-init.exe'
$rustup = Join-Path $env:CARGO_HOME 'bin\rustup.exe'
$cargo = Join-Path $env:CARGO_HOME 'bin\cargo.exe'
$rustc = Join-Path $env:CARGO_HOME 'bin\rustc.exe'
$toolchain = 'stable-x86_64-pc-windows-gnu'
$hostTriple = $toolchain -replace '^(stable|beta|nightly)-', ''

$winlibsUrl = 'https://github.com/brechtsanders/winlibs_mingw/releases/download/16.2.0posix-23.1.3-14.0.0-ucrt-r3/winlibs-x86_64-posix-seh-gcc-16.2.0-mingw-w64ucrt-14.0.0-r3.7z'

Write-Host "Installing self-contained Rust + MinGW-w64 into $toolsRoot ..." -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $rustHome | Out-Null

if (-not (Test-Path $cargo)) {
    if (-not (Test-Path $rustupInit)) {
        Invoke-WebRequest -UseBasicParsing -Uri 'https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-gnu/rustup-init.exe' -OutFile $rustupInit
    }
    & $rustupInit -y --no-modify-path --default-host $hostTriple --profile minimal --default-toolchain $toolchain
    if ($LASTEXITCODE -ne 0) { exit 1 }
}

if (-not (Test-Path $rustup)) {
    Write-Error "rustup.exe not found at $rustup after installation"
    exit 1
}
$installed = & $rustup toolchain list
if (-not ($installed -match [regex]::Escape($toolchain))) {
    & $rustup toolchain install $toolchain --profile minimal
    if ($LASTEXITCODE -ne 0) { exit 1 }
}
& $rustup default $toolchain | Out-Null

if (-not (Test-Path (Join-Path $mingwBin 'gcc.exe'))) {
    $sevenZr = Join-Path $toolsRoot '7zip\7zr.exe'
    if (-not (Test-Path $sevenZr)) {
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $sevenZr) | Out-Null
        Invoke-WebRequest -UseBasicParsing -Uri 'https://www.7-zip.org/a/7zr.exe' -OutFile $sevenZr
    }
    $archive = Join-Path $env:TEMP 'winlibs-mingw.7z'
    Invoke-WebRequest -UseBasicParsing -Uri $winlibsUrl -OutFile $archive
    New-Item -ItemType Directory -Force -Path $mingwRoot | Out-Null
    & $sevenZr x $archive "-o$mingwRoot" -y | Out-Null
    if ($LASTEXITCODE -ne 0) { exit 1 }
    Remove-Item $archive -Force -ErrorAction SilentlyContinue
}

if ($toolsRoot -ne $repoTools) {
    [Environment]::SetEnvironmentVariable('VCORE_TOOLS_DIR', $toolsRoot, 'User')
    $env:VCORE_TOOLS_DIR = $toolsRoot
    Write-Host "Saved user env VCORE_TOOLS_DIR = $toolsRoot" -ForegroundColor Cyan
}

Show-Ready $toolsRoot
