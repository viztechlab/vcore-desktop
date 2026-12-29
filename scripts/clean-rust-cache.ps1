param(
    [ValidateSet('debug', 'release', 'all', 'incremental')]
    [string]$Mode = 'debug'
)

$ErrorActionPreference = 'Stop'

$scriptDir = $PSScriptRoot -replace '^\\\\\?\\UNC\\', '\\' -replace '^\\\\\?\\', ''
$repoRoot = Split-Path -Parent $scriptDir

# Match scripts/cargo-env.ps1 target directory resolution.
if ($env:CARGO_TARGET_DIR) {
    $targetDir = $env:CARGO_TARGET_DIR
} elseif ($repoRoot -match '\s') {
    $targetDir = if ($env:LOCALAPPDATA -and ($env:LOCALAPPDATA -notmatch '\s')) {
        Join-Path $env:LOCALAPPDATA 'vcore-desktop-target'
    } elseif ($env:USERPROFILE -and ($env:USERPROFILE -notmatch '\s')) {
        Join-Path $env:USERPROFILE 'vcore-desktop-target'
    } else {
        Join-Path ([System.IO.Path]::GetTempPath()) 'vcore-desktop-target'
    }
} else {
    $targetDir = Join-Path $repoRoot 'target'
}

function Get-DirBytes([string]$Path) {
    if (-not (Test-Path $Path)) { return [int64]0 }
    $sum = (Get-ChildItem -Path $Path -Recurse -File -Force -ErrorAction SilentlyContinue |
        Measure-Object -Property Length -Sum).Sum
    if ($null -eq $sum) { return [int64]0 }
    return [int64]$sum
}

function Format-Size([int64]$Bytes) {
    if ($Bytes -ge 1GB) { return '{0:N2} GB' -f ($Bytes / 1GB) }
    if ($Bytes -ge 1MB) { return '{0:N1} MB' -f ($Bytes / 1MB) }
    return '{0:N0} KB' -f ($Bytes / 1KB)
}

function Remove-IfExists([string]$Path) {
    if (-not (Test-Path $Path)) {
        Write-Host "  (skip) $Path not found" -ForegroundColor DarkGray
        return [int64]0
    }
    $bytes = Get-DirBytes $Path
    Write-Host "  Removing $Path ($(Format-Size $bytes))..." -ForegroundColor Yellow
    Remove-Item -Path $Path -Recurse -Force -ErrorAction SilentlyContinue
    if (Test-Path $Path) {
        Write-Host "  [warn] Some files could not be removed (possibly locked by a running process)." -ForegroundColor Red
        $remaining = Get-DirBytes $Path
        return ($bytes - $remaining)
    }
    return $bytes
}

Write-Host "[clean-rust-cache] Mode: $Mode" -ForegroundColor Cyan
Write-Host "[clean-rust-cache] Target dir: $targetDir" -ForegroundColor Cyan

if (-not (Test-Path $targetDir)) {
    Write-Host "Target directory does not exist. Nothing to clean." -ForegroundColor Green
    exit 0
}

[int64]$freed = 0

switch ($Mode) {
    'debug' {
        $freed += Remove-IfExists (Join-Path $targetDir 'debug')
    }
    'release' {
        $freed += Remove-IfExists (Join-Path $targetDir 'release')
    }
    'all' {
        $freed += Remove-IfExists $targetDir
    }
    'incremental' {
        $freed += Remove-IfExists (Join-Path $targetDir 'debug\incremental')
        $freed += Remove-IfExists (Join-Path $targetDir 'release\incremental')
        $releaseDir = Join-Path $targetDir 'release'
        if (Test-Path $releaseDir) {
            $dupes = Get-ChildItem -Path $releaseDir -Filter 'vcore-cowork-desktop-*.exe' -File -ErrorAction SilentlyContinue
            foreach ($f in $dupes) {
                $len = [int64]$f.Length
                Write-Host "  Removing old duplicate $($f.Name) ($(Format-Size $len))..." -ForegroundColor Yellow
                Remove-Item -Path $f.FullName -Force -ErrorAction SilentlyContinue
                if (-not (Test-Path $f.FullName)) { $freed += $len }
            }
        }
    }
}

Write-Host ""
Write-Host "[clean-rust-cache] Done. Reclaimed $(Format-Size $freed)." -ForegroundColor Green
