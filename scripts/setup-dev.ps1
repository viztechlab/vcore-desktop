# One-command development setup for VCORE Cowork Desktop.
# Checks Node.js 24.10+, ensures the Rust + MinGW-w64 toolchain, installs the
# UI dependencies with `npm ci`, stages the bundled OpenCode CLI, and reports
# the optional NSIS dependency used by the installer build.
param(
    [switch]$SkipNodeInstall,
    [switch]$SkipUiInstall
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$scriptDir = $PSScriptRoot -replace '^\\\\\?\\UNC\\', '\\' -replace '^\\\\\?\\', ''
$repoRoot = Split-Path -Parent $scriptDir
$uiDir = Join-Path $repoRoot 'ui'
$setupRust = Join-Path $scriptDir 'setup-rust.ps1'
$ensureOpenCode = Join-Path $scriptDir 'ensure-opencode-cli.ps1'

function Write-Step([int]$number, [int]$total, [string]$message) {
    Write-Host ""
    Write-Host "[$number/$total] $message" -ForegroundColor Cyan
}

function Get-NodeVersion([string]$nodeExe) {
    $raw = & $nodeExe --version 2>$null
    if ($raw -match '(\d+)\.(\d+)\.(\d+)') {
        return [version]("{0}.{1}.{2}" -f $Matches[1], $Matches[2], $Matches[3])
    }
    return $null
}

function Resolve-NodeExe {
    $cmd = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd) { return $cmd.Source }
    $candidates = @(
        (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
        (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe'),
        (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe')
    )
    foreach ($c in $candidates) {
        if ($c -and (Test-Path -LiteralPath $c)) { return $c }
    }
    return $null
}

function Refresh-Path {
    $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $user = [Environment]::GetEnvironmentVariable('Path', 'User')
    $parts = @($machine, $user) | Where-Object { $_ }
    if ($parts.Count -gt 0) { $env:Path = ($parts -join ';') }
}

Write-Step 1 5 'Checking Node.js 24.10+ and npm...'
$nodeExe = Resolve-NodeExe
$nodeVersion = if ($nodeExe) { Get-NodeVersion $nodeExe } else { $null }
$requiredNode = [version]'24.10.0'
if (-not $nodeExe -or -not $nodeVersion) {
    if ($SkipNodeInstall) {
        throw 'Node.js 24.10+ was not found. Install it from https://nodejs.org or with: winget install --id OpenJS.NodeJS.LTS -e'
    }
    $winget = Get-Command winget.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $winget) {
        throw 'Node.js 24.10+ was not found and winget is unavailable. Install Node.js manually from https://nodejs.org, then rerun this script.'
    }
    Write-Host 'Node.js not found; installing Node.js LTS via winget...' -ForegroundColor Yellow
    & $winget.Source install --id OpenJS.NodeJS.LTS -e --silent --accept-package-agreements --accept-source-agreements
    if ($LASTEXITCODE -ne 0) {
        throw "winget could not install Node.js (exit $LASTEXITCODE). Install Node.js 24.10+ manually and rerun this script."
    }
    Refresh-Path
    $nodeExe = Resolve-NodeExe
    if ($nodeExe) {
        $env:Path = "$(Split-Path -Parent $nodeExe);$env:Path"
        $nodeVersion = Get-NodeVersion $nodeExe
    }
}
if (-not $nodeExe -or -not $nodeVersion) {
    throw 'Node.js 24.10+ was not found after installation. Open a new terminal (or add Node.js to PATH) and rerun this script.'
}
if ($nodeVersion -lt $requiredNode) {
    throw "Node.js $nodeVersion is too old; Node.js 24.10+ is required. Update it (for example: winget upgrade --id OpenJS.NodeJS.LTS -e) and rerun this script."
}
Write-Host "Node.js v${nodeVersion}: $nodeExe" -ForegroundColor Green

$npmCmd = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $npmCmd) {
    $npmCmd = Get-Command npm -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
}
if (-not $npmCmd) {
    throw 'npm was not found alongside Node.js. Reinstall Node.js 24.10+ and rerun this script.'
}
$npmExe = $npmCmd.Source

Write-Step 2 5 'Ensuring Rust + MinGW-w64 toolchain...'
& powershell -ExecutionPolicy Bypass -NoProfile -File $setupRust
if ($LASTEXITCODE -ne 0) {
    throw "Rust + MinGW setup failed (exit $LASTEXITCODE)."
}

Write-Step 3 5 'Installing UI dependencies (npm ci)...'
if ($SkipUiInstall) {
    Write-Host 'Skipping npm ci (-SkipUiInstall).' -ForegroundColor Yellow
} else {
    Push-Location $uiDir
    try {
        & $npmExe ci
        if ($LASTEXITCODE -ne 0) {
            throw "npm ci failed in ui/ (exit $LASTEXITCODE)."
        }
    } finally {
        Pop-Location
    }
    Write-Host 'UI dependencies installed.' -ForegroundColor Green
}

Write-Step 4 5 'Staging the bundled OpenCode CLI...'
& powershell -ExecutionPolicy Bypass -NoProfile -File $ensureOpenCode
if ($LASTEXITCODE -ne 0) {
    throw "Could not stage the bundled OpenCode CLI (exit $LASTEXITCODE)."
}

Write-Step 5 5 'Checking optional installer tooling (NSIS)...'
$makensis = @(
    (Get-Command makensis.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source,
    (Join-Path $env:LOCALAPPDATA 'Programs\NSIS\makensis.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'NSIS\makensis.exe'),
    (Join-Path $env:ProgramFiles 'NSIS\makensis.exe')
) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
if ($makensis) {
    Write-Host "NSIS found: $makensis" -ForegroundColor Green
} else {
    Write-Host 'NSIS (makensis) not found - optional, only needed for scripts\build-installer.ps1.' -ForegroundColor Yellow
    Write-Host '  Install it with: winget install --id NSIS.NSIS -e'
}

Write-Host ""
Write-Host '[setup] All development dependencies are ready.' -ForegroundColor Green
Write-Host '  Desktop dev: powershell -ExecutionPolicy Bypass -File scripts\dev-quick.ps1 -Target desktop'
Write-Host '  Browser dev: powershell -ExecutionPolicy Bypass -File scripts\dev-quick.ps1 -Target browser'
