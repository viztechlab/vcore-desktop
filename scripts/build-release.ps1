# Builds BOTH Windows distributions (Installer .exe + Portable .zip) and generates
# `dist\latest.json` with SHA-256 checksums for the VCORE Cowork Desktop auto-updater.
#
# Output in dist\:
#   - VCORE-Cowork-Desktop-Setup-<version>.exe
#   - VCORE-Cowork-Desktop-Portable-<version>.zip
#   - latest.json
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts\build-release.ps1 -SkipTests
#   powershell -ExecutionPolicy Bypass -File scripts\build-release.ps1 -SkipTests -Notes "Changelog..." -Publish
param(
    [switch]$SkipTests,
    [switch]$SkipUiBuild,
    [switch]$SkipRustBuild,
    [string]$Repo = 'viztechlab/vcore-desktop',
    [string]$Notes = '',
    [switch]$Publish
)
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$distDir = Join-Path $repoRoot 'dist'
$installerScript = Join-Path $PSScriptRoot 'build-installer.ps1'
$portableScript = Join-Path $PSScriptRoot 'build-portable.ps1'

$version = (Select-String -Path (Join-Path $repoRoot 'Cargo.toml') -Pattern '^version\s*=\s*"([^"]+)"' | Select-Object -First 1).Matches[0].Groups[1].Value
if (-not $version) { throw 'Could not read workspace version from Cargo.toml' }
$tag = "v$version"

Write-Host "=== Building VCORE Cowork Desktop Release $tag ($Repo) ==="

# 1. Build UI + Rust release binary + NSIS Installer
$instArgs = @()
if ($SkipTests) { $instArgs += '-SkipTests' }
if ($SkipUiBuild) { $instArgs += '-SkipUiBuild' }
if ($SkipRustBuild) { $instArgs += '-SkipRustBuild' }
& powershell -ExecutionPolicy Bypass -File $installerScript @instArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# 2. Build Portable zip reusing the freshly compiled UI + release binary
& powershell -ExecutionPolicy Bypass -File $portableScript -SkipUiBuild -SkipRustBuild
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$setupName = "VCORE-Cowork-Desktop-Setup-$version.exe"
$portableName = "VCORE-Cowork-Desktop-Portable-$version.zip"
$setupPath = Join-Path $distDir $setupName
$portablePath = Join-Path $distDir $portableName

foreach ($p in @($setupPath, $portablePath)) {
    if (-not (Test-Path -LiteralPath $p)) {
        throw "Expected release artifact not found: $p"
    }
}

$setupHash = (Get-FileHash -LiteralPath $setupPath -Algorithm SHA256).Hash.ToLowerInvariant()
$portableHash = (Get-FileHash -LiteralPath $portablePath -Algorithm SHA256).Hash.ToLowerInvariant()
$setupSize = (Get-Item -LiteralPath $setupPath).Length
$portableSize = (Get-Item -LiteralPath $portablePath).Length

$downloadBase = "https://github.com/$Repo/releases/download/$tag"
$releaseUrl = "https://github.com/$Repo/releases/tag/$tag"
$manifestObj = [ordered]@{
    version    = $version
    pubDate    = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    notes      = if ($Notes) { $Notes } else { "VCORE Cowork Desktop $tag" }
    releaseUrl = $releaseUrl
    installer  = [ordered]@{
        url    = "$downloadBase/$setupName"
        sha256 = $setupHash
        size   = $setupSize
    }
    portable   = [ordered]@{
        url    = "$downloadBase/$portableName"
        sha256 = $portableHash
        size   = $portableSize
    }
}

$manifestPath = Join-Path $distDir 'latest.json'
$manifestJson = ($manifestObj | ConvertTo-Json -Depth 6) -replace "`r`n", "`n"
[System.IO.File]::WriteAllText($manifestPath, $manifestJson + "`n", [System.Text.UTF8Encoding]::new($false))

Write-Host ''
Write-Host "Release artifacts ready in $distDir :"
Write-Host ("  - {0} ({1:N1} MB, sha256={2})" -f $setupName, ($setupSize / 1MB), $setupHash.Substring(0, 12))
Write-Host ("  - {0} ({1:N1} MB, sha256={2})" -f $portableName, ($portableSize / 1MB), $portableHash.Substring(0, 12))
Write-Host "  - latest.json"

if ($Publish) {
    $gh = Get-Command gh -CommandType Application -ErrorAction SilentlyContinue
    if (-not $gh) {
        throw 'GitHub CLI (gh) not found. Install it or upload the 3 files in dist\ manually to GitHub Releases.'
    }
    $notesText = if ($Notes) { $Notes } else { "VCORE Cowork Desktop $tag (Windows Installer + Portable)" }
    Write-Host "Publishing GitHub Release $tag to $Repo..."
    & gh release create $tag $setupPath $portablePath $manifestPath `
        --repo $Repo `
        --title "VCORE Cowork Desktop $tag" `
        --notes $notesText
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    Write-Host "Published: $releaseUrl"
} else {
    Write-Host ''
    Write-Host 'To publish to GitHub Releases, run:'
    Write-Host "  gh release create $tag `"$setupPath`" `"$portablePath`" `"$manifestPath`" --repo $Repo --title `"VCORE Cowork Desktop $tag`" --notes `"VCORE Cowork Desktop $tag`""
}
