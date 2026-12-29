param([string]$Source = "")
$ErrorActionPreference = 'Stop'
if (-not $Source) { throw 'Source must be provided: path to a folder containing vcore-workspace.exe and agent bundles (see -Source).' }
$dataDir = if ($env:VCORE_DATA_DIR) {
    $env:VCORE_DATA_DIR
} elseif ($env:LOCALAPPDATA) {
    Join-Path $env:LOCALAPPDATA 'VCORE\CoworkDesktop\data'
} else {
    Join-Path $env:USERPROFILE '.vcore-data'
}
$destination = Join-Path $dataDir 'remote-agents'
New-Item -ItemType Directory -Path $destination -Force | Out-Null
foreach ($bundle in @('vcore-workspace.exe','agent\vcore-agent-linux-x64.tar.gz','agent\vcore-agent-win32-x64.zip')) {
    $file = Join-Path $Source $bundle
    $manifest = $file -replace '(\.tar\.gz|\.zip|\.exe)$','.version.json'
    $meta = Get-Content -Raw -LiteralPath $manifest | ConvertFrom-Json
    if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $meta.sha256) { throw "Checksum mismatch for $bundle" }
    Copy-Item -LiteralPath $file,$manifest -Destination $destination -Force
    Write-Output "$bundle $($meta.version) verified"
}
