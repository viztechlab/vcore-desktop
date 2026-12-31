param([string]$Exe = 'vcore-cowork-desktop.exe')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$release = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../target/release')).Path
if ($Exe -notmatch '^vcore-cowork-desktop(-\d{8}-\d{6})?\.exe$') { throw 'Unexpected executable name' }
$archivePath = Join-Path $release ('VCORE-Desktop-Artifacts-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.zip')
$entries = [ordered]@{}
$entries['vcore-cowork-desktop.exe'] = Join-Path $release $Exe
$entries['WebView2Loader.dll'] = Join-Path $release 'WebView2Loader.dll'
foreach ($resource in 'artifacts','artifact-node','remote-workspace-builder','agent-modules/playwright-core','agent-modules/typescript','agent-modules/typescript-worker','agent-modules/@types/node','agent-modules/undici-types') {
    $dir = Join-Path $release $resource
    foreach ($item in Get-ChildItem -LiteralPath $dir -File -Recurse -Force) {
        $key = $item.FullName.Substring($release.Length + 1).Replace('\','/')
        if ($key -match '(^|/)(\.env.*|\.git|.*\.(db|key|pem))($|/)') { throw "Unexpected private file $key" }
        $entries[$key] = $item.FullName
    }
}
foreach ($name in 'artifact-node/node.exe','artifacts/manager.cjs','remote-workspace-builder/tools/artifact-runtime/slot.js','agent-modules/typescript/bin/tsc','agent-modules/playwright-core/package.json') {
    if (!$entries.Contains($name)) { throw "Missing $name" }
}
$archive = [System.IO.Compression.ZipFile]::Open($archivePath, [System.IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($key in $entries.Keys) {
        [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $entries[$key], $key, [System.IO.Compression.CompressionLevel]::Fastest)
    }
} finally { $archive.Dispose() }
$archive = [System.IO.Compression.ZipFile]::OpenRead($archivePath)
try {
    if ($archive.Entries.Count -ne $entries.Count) { throw 'Archive count mismatch' }
    foreach ($entry in $archive.Entries) {
        $stream = $entry.Open()
        try {
            if ((Get-FileHash -InputStream $stream).Hash -ne (Get-FileHash -LiteralPath $entries[$entry.FullName]).Hash) { throw "Verification failed for $($entry.FullName)" }
        } finally { $stream.Dispose() }
    }
} finally { $archive.Dispose() }
Get-Item -LiteralPath $archivePath | Select-Object FullName,Length
Get-FileHash -LiteralPath $archivePath | Select-Object Hash
