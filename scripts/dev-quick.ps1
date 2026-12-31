param(
    [ValidateSet('desktop', 'browser')]
    [string]$Target = 'desktop'
)

$ErrorActionPreference = 'Stop'

$scriptDir = $PSScriptRoot -replace '^\\\\\?\\UNC\\', '\\' -replace '^\\\\\?\\', ''
$repoRoot = Split-Path -Parent $scriptDir
$cargoEnv = Join-Path $scriptDir 'cargo-env.ps1'

if ($Target -eq 'desktop') {
    # Tauri's resource bundle includes resources/opencode-cli (gitignored), so
    # stage the CLI before cargo-build runs build.rs or tauri-build fails with
    # "resource path `..\resources\opencode-cli` doesn't exist".
    $ensureOpenCode = Join-Path $scriptDir 'ensure-opencode-cli.ps1'
    if (-not (Test-Path -LiteralPath (Join-Path $repoRoot 'resources\opencode-cli\opencode-cli.exe'))) {
        Write-Host "[dev-quick] Staging bundled opencode-cli..." -ForegroundColor Cyan
        & powershell -ExecutionPolicy Bypass -NoProfile -File $ensureOpenCode
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to stage resources\opencode-cli\opencode-cli.exe."
        }
    }
    # Stop orphaned debug opencode-cli processes so tauri_build can copy resources without os error 32.
    Get-Process -Name 'opencode-cli' -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -like '*vcore-desktop-target\debug\*' } |
        Stop-Process -Force -ErrorAction SilentlyContinue
}

# Resolve the toolchain in this shell so both Cargo and its executable inherit PATH.
& $cargoEnv quick-dev $Target
exit $LASTEXITCODE
