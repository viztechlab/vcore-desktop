# Builds the VCORE Cowork Desktop Windows installer (NSIS, per-user, no admin).
#
# Output: dist\VCORE-Cowork-Desktop-Setup-<version>.exe
#
# Steps:
#   1. Build the React/Vite UI (ui/dist)
#   2. Build the optimized release desktop binary (+ resources copied next to it by Tauri)
#   3. Compile scripts\installer.nsi with makensis
#
# Options:
#   -SkipTests     skip the workspace Rust test suite (default: run it)
#   -SkipUiBuild   reuse the existing ui/dist bundle
#   -SkipRustBuild reuse the existing release binary in the target dir
param(
    [switch]$SkipTests,
    [switch]$SkipUiBuild,
    [switch]$SkipRustBuild
)
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$uiDir = Join-Path $repoRoot 'ui'
$cargoEnv = Join-Path $PSScriptRoot 'cargo-env.ps1'
$ensureOpenCode = Join-Path $PSScriptRoot 'ensure-opencode-cli.ps1'
$nsiPath = Join-Path $PSScriptRoot 'installer.nsi'
$iconPath = Join-Path $repoRoot 'src-tauri\icons\icon.ico'

function Find-Makensis {
    $candidates = @(
        (Get-Command makensis -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source,
        (Join-Path $env:LOCALAPPDATA 'Programs\NSIS\makensis.exe'),
        (Join-Path ${env:ProgramFiles(x86)} 'NSIS\makensis.exe'),
        (Join-Path $env:ProgramFiles 'NSIS\makensis.exe')
    )
    foreach ($c in $candidates) {
        if ($c -and (Test-Path -LiteralPath $c)) { return (Resolve-Path -LiteralPath $c).Path }
    }
    throw 'makensis.exe not found. Install NSIS 3.x (winget install NSIS.NSIS) or add it to PATH.'
}

Write-Host '[0/4] Ensuring bundled opencode-cli binary...'
& powershell -ExecutionPolicy Bypass -File $ensureOpenCode
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if (-not $SkipUiBuild) {
    Write-Host '[1/4] Building React/Vite UI...'
    Push-Location $uiDir
    try {
        & npm run build
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } finally {
        Pop-Location
    }
} else {
    Write-Host '[1/4] Skipping UI build (-SkipUiBuild).'
}

if (-not $SkipTests) {
    Write-Host '[2/4] Running full workspace Rust test suite...'
    Get-Process -Name 'opencode-cli' -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -like '*vcore-desktop-target\debug\*' } |
        Stop-Process -Force -ErrorAction SilentlyContinue
    & powershell -ExecutionPolicy Bypass -File $cargoEnv test --workspace
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
    Write-Host '[2/4] Skipping Rust tests (-SkipTests).'
}

if (-not $SkipRustBuild) {
    Write-Host '[3/4] Building optimized release desktop binary...'
    Get-Process -Name 'opencode-cli' -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -like '*vcore-desktop-target\release\*' } |
        Stop-Process -Force -ErrorAction SilentlyContinue
    & powershell -ExecutionPolicy Bypass -File $cargoEnv build --release -p vcore-cowork-desktop --features custom-protocol
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
    Write-Host '[3/4] Skipping release build (-SkipRustBuild).'
}

# Same rule as scripts\cargo-env.ps1: explicit CARGO_TARGET_DIR wins, otherwise a space-free folder
# is used only when the repo path itself contains spaces (keeps GNU windres -I paths intact).
$targetDir = if ($env:CARGO_TARGET_DIR) {
    $env:CARGO_TARGET_DIR
} elseif ($repoRoot -notmatch '\s') {
    Join-Path $repoRoot 'target'
} elseif ($env:LOCALAPPDATA -and ($env:LOCALAPPDATA -notmatch '\s')) {
    Join-Path $env:LOCALAPPDATA 'vcore-desktop-target'
} elseif ($env:USERPROFILE -and ($env:USERPROFILE -notmatch '\s')) {
    Join-Path $env:USERPROFILE 'vcore-desktop-target'
} else {
    Join-Path ([System.IO.Path]::GetTempPath()) 'vcore-desktop-target'
}
$releaseDir = Join-Path $targetDir 'release'

# Ensure opencode-cli is present inside $releaseDir even when -SkipRustBuild is used.
$releaseOpenCodeDir = Join-Path $releaseDir 'opencode-cli'
if (-not (Test-Path -LiteralPath (Join-Path $releaseOpenCodeDir 'opencode-cli.exe'))) {
    New-Item -ItemType Directory -Force -Path $releaseOpenCodeDir | Out-Null
    Copy-Item -LiteralPath (Join-Path $repoRoot 'resources\opencode-cli\*') -Destination $releaseOpenCodeDir -Recurse -Force
}

$exePath = Join-Path $releaseDir 'vcore-cowork-desktop.exe'
foreach ($required in @(
    'vcore-cowork-desktop.exe',
    'WebView2Loader.dll',
    'artifact-node\node.exe',
    'opencode-cli\opencode-cli.exe',
    'artifacts\manager.cjs',
    'agent-modules\playwright-core\package.json',
    'agent-modules\typescript\package.json',
    'agent-modules\typescript-worker\lib\typescript.js',
    'remote-workspace-builder\scripts\build\build-agent.js'
)) {
    if (-not (Test-Path -LiteralPath (Join-Path $releaseDir $required))) {
        throw "Release folder is missing $required ($releaseDir). Run without -SkipRustBuild first."
    }
}

$version = (Select-String -Path (Join-Path $repoRoot 'Cargo.toml') -Pattern '^version\s*=\s*"([^"]+)"' | Select-Object -First 1).Matches[0].Groups[1].Value
if (-not $version) { throw 'Could not read the workspace version from Cargo.toml' }

$distDir = Join-Path $repoRoot 'dist'
New-Item -ItemType Directory -Force -Path $distDir | Out-Null
$outFile = Join-Path $distDir "VCORE-Cowork-Desktop-Setup-$version.exe"
if (Test-Path -LiteralPath $outFile) { Remove-Item -LiteralPath $outFile -Force }

$makensis = Find-Makensis
Write-Host "[4/4] Compiling NSIS installer ($makensis)..."
$nsiArgs = @(
    '/V3',
    "/DPAYLOAD=$releaseDir",
    "/DOUTFILE=$outFile",
    "/DAPP_VERSION=$version",
    "/DAPP_ICON=$iconPath",
    $nsiPath
)
& $makensis @nsiArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if (-not (Test-Path -LiteralPath $outFile)) { throw "makensis finished but $outFile was not created" }

$sizeMb = [Math]::Round((Get-Item -LiteralPath $outFile).Length / 1MB, 1)
Write-Host "Installer ready: $outFile ($sizeMb MB)"
