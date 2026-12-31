param(
    [ValidateSet('desktop', 'browser')]
    [string]$Target = 'desktop'
)

$ErrorActionPreference = 'Stop'

$scriptDir = $PSScriptRoot -replace '^\\\\\?\\UNC\\', '\\' -replace '^\\\\\?\\', ''
$repoRoot = Split-Path -Parent $scriptDir
$uiDir = Join-Path $repoRoot 'ui'
$cargoEnv = Join-Path $scriptDir 'cargo-env.ps1'

Write-Host "[dev-quick] Starting Vite UI dev server in $uiDir..." -ForegroundColor Cyan
$viteProc = Start-Process -FilePath 'cmd.exe' `
    -ArgumentList '/c', 'npm run dev' `
    -WorkingDirectory $uiDir `
    -NoNewWindow `
    -PassThru

try {
    # Wait up to 20s for Vite to start listening on :5173
    $ready = $false
    for ($i = 0; $i -lt 40; $i++) {
        Start-Sleep -Milliseconds 500
        if ($viteProc.HasExited) {
            throw "Vite dev server exited early (code $($viteProc.ExitCode))."
        }
        try {
            $resp = Invoke-WebRequest -Uri 'http://localhost:5173' -UseBasicParsing -TimeoutSec 1 -ErrorAction Stop
            if ($resp.StatusCode -ge 200) {
                $ready = $true
                break
            }
        } catch {}
    }

    Write-Host ""
    if ($ready) {
        Write-Host "[dev-quick] UI ready: http://localhost:5173" -ForegroundColor Green
    } else {
        Write-Host "[dev-quick] UI starting at: http://localhost:5173" -ForegroundColor Yellow
    }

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
        Write-Host "[dev-quick] Launching Tauri desktop shell (dev mode, HMR enabled)..." -ForegroundColor Cyan
        Write-Host "[dev-quick] Press Ctrl+C to stop both." -ForegroundColor DarkGray
        Write-Host ""
        & powershell -ExecutionPolicy Bypass -NoProfile -File $cargoEnv run -p vcore-cowork-desktop --no-default-features
    } else {
        Write-Host "[dev-quick] Launching vcore-server on http://127.0.0.1:8788..." -ForegroundColor Cyan
        Write-Host "[dev-quick] Open http://localhost:5173 in your browser. Press Ctrl+C to stop both." -ForegroundColor Green
        Write-Host ""
        & powershell -ExecutionPolicy Bypass -NoProfile -File $cargoEnv run -p vcore-server
    }
} finally {
    if ($viteProc -and -not $viteProc.HasExited) {
        Write-Host ""
        Write-Host "[dev-quick] Stopping Vite dev server..." -ForegroundColor DarkGray
        & taskkill /T /F /PID $viteProc.Id 2>$null | Out-Null
    }
}
