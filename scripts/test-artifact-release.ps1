param([Parameter(Mandatory=$true)][string]$Archive)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$archivePath=(Resolve-Path -LiteralPath $Archive).Path
$root=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../target/release')).Path
if ((Split-Path -Parent $archivePath) -ne $root -or (Split-Path -Leaf $archivePath) -notmatch '^VCORE-Desktop-Artifacts-\d{8}-\d{6}\.zip$') { throw 'Use the archive created by package-artifact-desktop.ps1' }
$probe=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,18789)
$probe.Start()
$probe.Stop()
$test=Join-Path $root ('smoke-'+[guid]::NewGuid().ToString('N').Substring(0,8))
$previous=$env:LOCALAPPDATA
$process=$null
try {
    [void](New-Item -ItemType Directory -Path $test)
    $env:LOCALAPPDATA=Join-Path $test 'profile'
    [void](New-Item -ItemType Directory -Path $env:LOCALAPPDATA)
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($archivePath,$test)
    $process=Start-Process -FilePath (Join-Path $test 'vcore-cowork-desktop.exe') -ArgumentList '--test-profile=9' -WorkingDirectory $test -WindowStyle Hidden -PassThru
    $base='http://127.0.0.1:18789'
    $ready=$false
    for($i=0;$i -lt 60;$i++){
        Start-Sleep -Milliseconds 500
        if($process.HasExited){throw 'Test profile exited before startup'}
        try {if((Invoke-RestMethod "$base/health" -TimeoutSec 1).ok){$ready=$true;break}} catch {}
    }
    if(!$ready){throw 'Test profile did not start'}
    function Invoke-ArtifactTestAction([string]$Operation,[hashtable]$Payload){
        Invoke-RestMethod -Uri "$base/api/ai-cowork/artifacts/action/$Operation" -Method Post -Body (ConvertTo-Json $Payload) -ContentType 'application/json' -TimeoutSec 60
    }
    $draft=Invoke-ArtifactTestAction 'create' @{title='Portable';template='crud'}
    if(-not $draft.folder.Replace('/','\').StartsWith($test,[StringComparison]::OrdinalIgnoreCase)){throw 'Wrong test profile'}
    $app=Invoke-ArtifactTestAction 'release' @{slug=$draft.slug}
    if($app.publicEnabled -or !$app.releasedId){throw 'Expected a private release'}
    $preview=Invoke-ArtifactTestAction 'preview' @{slug=$draft.slug;slot='live'}
    $page=Invoke-WebRequest -Uri ($base+$preview.path) -UseBasicParsing
    if($page.Content -notmatch 'Items'){throw 'Missing CRUD page'}
    $null=Invoke-ArtifactTestAction 'stop' @{slug=$draft.slug;slot='live'}
    Write-Output 'Isolated release EXE: private CRUD release and Live page OK'
}finally{
    $env:LOCALAPPDATA=$previous
    if($process -and !$process.HasExited){Stop-Process -Id $process.Id -Force;$process.WaitForExit()}
    Start-Sleep -Seconds 3
    $resolved=(Resolve-Path -LiteralPath $test).Path
    if((Split-Path -Parent $resolved) -eq $root -and (Split-Path -Leaf $resolved) -match '^smoke-[0-9a-f]{8,32}$'){
        Remove-Item -LiteralPath ('\\?\'+$resolved) -Force -Recurse
    }
}
