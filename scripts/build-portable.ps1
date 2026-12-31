# Builds the VCORE Cowork Desktop portable package (no installer, no registry, no admin).
#
# Output: dist\VCORE-Cowork-Desktop-Portable-<version>\
#           vcore-cowork-desktop.exe
#           WebView2Loader.dll
#           portable.flag              <- makes the app keep ALL data next to the exe
#           artifact-node\ artifacts\ agent-modules\ remote-workspace-builder\
#           data\                      <- created on first launch (cowork.db, WebView2\, profiles\)
#         dist\VCORE-Cowork-Desktop-Portable-<version>.zip
#
# How portable mode works (src-tauri\src\profiles.rs `portable_data_root`):
#   when `portable.flag` sits next to the exe (or VCORE_PORTABLE=1), the app stores its SQLite DB,
#   logs, tray prefs, named profiles and the WebView2 cache inside <exe folder>\data and uses
#   ports 8798/8799/8800, so it can run side by side with an installed VCORE.
#
# Options:
#   -SkipUiBuild     reuse the existing ui/dist bundle
#   -SkipRustBuild   reuse the existing release binary in the target dir
#   -SkipZip         stage the folder only, do not create the .zip
param(
    [switch]$SkipUiBuild,
    [switch]$SkipRustBuild,
    [switch]$SkipZip
)
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$uiDir = Join-Path $repoRoot 'ui'
$cargoEnv = Join-Path $PSScriptRoot 'cargo-env.ps1'
$ensureOpenCode = Join-Path $PSScriptRoot 'ensure-opencode-cli.ps1'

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

if (-not $SkipRustBuild) {
    Write-Host '[2/4] Building optimized release desktop binary...'
    # Stop orphaned release opencode-cli processes so tauri_build can copy resources without os error 32.
    Get-Process -Name 'opencode-cli' -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -like '*vcore-desktop-target\release\*' } |
        Stop-Process -Force -ErrorAction SilentlyContinue
    & powershell -ExecutionPolicy Bypass -File $cargoEnv build --release -p vcore-cowork-desktop --features custom-protocol
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
    Write-Host '[2/4] Skipping release build (-SkipRustBuild).'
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
$stageDir = Join-Path $distDir "VCORE-Cowork-Desktop-Portable-$version"
$zipPath = Join-Path $distDir "VCORE-Cowork-Desktop-Portable-$version.zip"

Write-Host "[3/4] Staging portable folder ($stageDir)..."
if (Test-Path -LiteralPath $stageDir) { Remove-Item -LiteralPath $stageDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stageDir | Out-Null

Copy-Item -LiteralPath (Join-Path $releaseDir 'vcore-cowork-desktop.exe') -Destination $stageDir
Copy-Item -LiteralPath (Join-Path $releaseDir 'WebView2Loader.dll') -Destination $stageDir
foreach ($dir in @('artifact-node', 'opencode-cli', 'artifacts', 'agent-modules', 'remote-workspace-builder')) {
    $src = Join-Path $releaseDir $dir
    $dst = Join-Path $stageDir $dir
    robocopy $src $dst /E /NFL /NDL /NJH /NJS /NP /R:2 /W:1 | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy failed for $dir (exit $LASTEXITCODE)" }
}
# Marker read by profiles::portable_data_root(): data lives in <exe folder>\data.
Set-Content -LiteralPath (Join-Path $stageDir 'portable.flag') -Value "VCORE Cowork Desktop portable" -Encoding Ascii

$totalBytes = (Get-ChildItem -LiteralPath $stageDir -Recurse -File -Force | Measure-Object Length -Sum).Sum
Write-Host ("Portable folder ready: {0} ({1:N1} MB)" -f $stageDir, ($totalBytes / 1MB))

if ($SkipZip) {
    Write-Host '[4/4] Skipping zip (-SkipZip).'
    exit 0
}

Write-Host "[4/4] Creating zip ($zipPath)..."
if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
tar.exe -a -c -f $zipPath -C $distDir (Split-Path -Leaf $stageDir)
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$zipMb = [Math]::Round((Get-Item -LiteralPath $zipPath).Length / 1MB, 1)
Write-Host "Portable zip ready: $zipPath ($zipMb MB)"
