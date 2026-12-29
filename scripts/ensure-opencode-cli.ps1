# Ensures resources\opencode-cli\opencode-cli.exe is present for bundling into
# VCORE Cowork Desktop (installer, portable, and Tauri dev/release builds).
#
# Resolution order when resources\opencode-cli\opencode-cli.exe is missing:
#   1. Copy from a local OpenCode Desktop / OpenChamber installation if present (unless -DownloadOnly)
#   2. Download the latest official Windows x64 OpenCode CLI tarball from npm via opencode.ai
#
# Options:
#   -Force         Re-fetch even if resources\opencode-cli\opencode-cli.exe already exists
#   -DownloadOnly  Skip local installation lookup and download fresh from opencode.ai / npm
param(
    [switch]$Force,
    [switch]$DownloadOnly
)
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$dstDir = Join-Path $repoRoot 'resources\opencode-cli'
$dstExe = Join-Path $dstDir 'opencode-cli.exe'
$dstVer = Join-Path $dstDir 'opencode-cli.version'

if (-not $Force -and (Test-Path -LiteralPath $dstExe)) {
    $szMb = [Math]::Round((Get-Item -LiteralPath $dstExe).Length / 1MB, 1)
    Write-Host "opencode-cli already staged: $dstExe ($szMb MB)"
    exit 0
}

New-Item -ItemType Directory -Force -Path $dstDir | Out-Null

if (-not $DownloadOnly -and $env:LOCALAPPDATA) {
    $localCandidates = @(
        (Join-Path $env:LOCALAPPDATA 'Programs\@opencode-aidesktop\opencode-cli.exe'),
        (Join-Path $env:LOCALAPPDATA 'Programs\@openchamberelectron\resources\opencode-cli\opencode.exe'),
        (Join-Path $env:LOCALAPPDATA 'Programs\@openchamberelectron\resources\opencode-cli\opencode-cli.exe')
    )
    foreach ($cand in $localCandidates) {
        if (Test-Path -LiteralPath $cand) {
            Write-Host "Staging opencode-cli from local installation: $cand"
            Copy-Item -LiteralPath $cand -Destination $dstExe -Force
            $ver = (& $dstExe --version 2>$null | Select-Object -First 1)
            if ($ver) { Set-Content -LiteralPath $dstVer -Value ($ver.Trim()) -Encoding Ascii }
            $szMb = [Math]::Round((Get-Item -LiteralPath $dstExe).Length / 1MB, 1)
            Write-Host "opencode-cli staged: $dstExe ($szMb MB)"
            exit 0
        }
    }
}

Write-Host 'Downloading latest official OpenCode CLI (windows-x64)...'
$meta = Invoke-RestMethod -Uri 'https://opencode.ai/update/api/latest/cli/npm' -TimeoutSec 20
$version = $meta.version
$pkgName = if ($meta.metadata -and $meta.metadata.package) { $meta.metadata.package } else { $meta.package }
if (-not $version -or -not $pkgName) {
    throw 'Failed to read latest OpenCode CLI version metadata from https://opencode.ai/update/api/latest/cli/npm'
}
$scope = $pkgName -replace '/cli$', ''
$pkgUrl = "https://registry.npmjs.org/$scope/cli-windows-x64/$version"
$pkgInfo = Invoke-RestMethod -Uri $pkgUrl -TimeoutSec 20
$tarballUrl = $pkgInfo.dist.tarball
if (-not $tarballUrl) {
    throw "No tarball URL found in npm metadata for $pkgUrl"
}

$tmpRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("vcore-opencode-dl-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $tmpRoot | Out-Null
try {
    $tgzPath = Join-Path $tmpRoot 'opencode-cli.tgz'
    Write-Host "Fetching $tarballUrl ..."
    Invoke-WebRequest -Uri $tarballUrl -OutFile $tgzPath -UseBasicParsing -TimeoutSec 300

    $extractDir = Join-Path $tmpRoot 'extract'
    New-Item -ItemType Directory -Force -Path $extractDir | Out-Null
    & tar.exe -xzf $tgzPath -C $extractDir
    if ($LASTEXITCODE -ne 0) { throw "tar.exe failed extracting $tgzPath (exit $LASTEXITCODE)" }

    $found = Get-ChildItem -Path $extractDir -Recurse -File |
        Where-Object { $_.Name -in @('opencode.exe', 'opencode-cli.exe') } |
        Select-Object -First 1
    if (-not $found) {
        throw "Extracted archive from $tarballUrl did not contain opencode.exe or opencode-cli.exe"
    }

    Copy-Item -LiteralPath $found.FullName -Destination $dstExe -Force
    Set-Content -LiteralPath $dstVer -Value $version -Encoding Ascii
    $szMb = [Math]::Round((Get-Item -LiteralPath $dstExe).Length / 1MB, 1)
    Write-Host "Downloaded opencode-cli v$version -> $dstExe ($szMb MB)"
} finally {
    Remove-Item -LiteralPath $tmpRoot -Recurse -Force -ErrorAction SilentlyContinue
}
