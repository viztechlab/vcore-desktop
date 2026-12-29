<#
  CONSOLE RECLAIM - give the console session back after an RDP disconnect.

  WHY THIS EXISTS
  ---------------
  Windows exposes audio endpoints PER SESSION. A disconnected RDP session has
  none, so the browser audio capture dies (ffmpeg: I/O error,
  GetDefaultAudioEndpoint: 0x80070490) while the video keeps working fine.
  Parsec/Sunshine never hit this because their agent runs inside the logged-in
  console session instead of asking Windows for a new one.

  This task reproduces that property using only what Windows already has: when
  Terminal Services logs Event 24 (session disconnected), it runs

      tscon <sessionId> /dest:console

  which moves the SAME session (same processes, same browser, same API stack)
  back to the console, where the audio endpoints live. Nothing is logged off and
  nothing is restarted.

  MODES
  -----
      (no switch)    register the scheduled task (needs Administrator)
      -Status        report only, change nothing
      -Remove        delete the task
      -Run           worker mode - this is what the task executes
      -Run -DryRun   worker mode without calling tscon (safe to try by hand)

  The worker only acts when ALL of these hold, so a stale or already-recovered
  session is never yanked around:
    - the newest Event 24 is at most 5 minutes old,
    - that session still exists and is still `Disc`,
    - it is not the console session already.

  Log: C:\ProgramData\VCORE\console-reclaim.log

  TRAP: after the move the capture device CHANGES (the RDP "Remote Audio"
  endpoint disappears, CABLE Output reappears). An audio capture that is running
  at that moment needs one toggle of "Browser audio" in the panel - the video is
  unaffected.
#>
param(
    [switch]$Status,
    [switch]$Remove,
    [switch]$Run,
    [switch]$DryRun,
    [switch]$PrintXml,
    [switch]$Manual
)

$ErrorActionPreference = 'Stop'

$taskName = 'VCORE Console Reclaim'
$eventLog = 'Microsoft-Windows-TerminalServices-LocalSessionManager/Operational'
$scriptPath = $PSCommandPath
$logDir = Join-Path $env:ProgramData 'VCORE'
$logFile = Join-Path $logDir 'console-reclaim.log'

function Write-Log([string]$text) {
    try {
        if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
        Add-Content -Path $logFile -Value ("[{0}] {1}" -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $text)
    } catch { /* logging must never break the action */ }
}

function Write-Step($text) { Write-Host "`n=== $text" -ForegroundColor Cyan }
function Write-Ok($text) { Write-Host "  OK      $text" -ForegroundColor Green }
function Write-Bad($text) { Write-Host "  PROBLEM $text" -ForegroundColor Red }
function Write-Note($text) { Write-Host "  $text" -ForegroundColor DarkGray }

# Run a native command and keep its stderr as DATA.
#
# With $ErrorActionPreference = 'Stop', `& exe ... 2>&1` makes PowerShell turn
# the FIRST stderr line into a terminating error - a harmless "task not found"
# from schtasks aborted this whole report. Status checks must never die on the
# thing they are checking, so every native call goes through here.
function Invoke-Native([string]$exe, [string[]]$arguments) {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $out = & $exe @arguments 2>&1
        return [pscustomobject]@{ Code = $LASTEXITCODE; Out = @($out | ForEach-Object { [string]$_ }) }
    } catch {
        return [pscustomobject]@{ Code = -1; Out = @([string]$_.Exception.Message) }
    } finally {
        $ErrorActionPreference = $previous
    }
}

# ---------------------------------------------------------------- sessions --
# `qwinsta` is the localized-safe way to see state: the STATE token is not
# translated, while the header and every message around it may be.
function Get-SessionRows {
    $rows = @()
    $result = Invoke-Native 'qwinsta' @()
    foreach ($line in $result.Out) {
        $clean = ($line -replace '^\s*>', '').Trim()
        if (-not $clean) { continue }
        $f = $clean -split '\s{2,}'
        # Column COUNT is not fixed: a session with nobody logged in prints
        # `console <id> <state>` (3 fields) while a logged-in one prints
        # `rdp-tcp#0 user <id> <state>` (4). Anchor on the numeric id instead of
        # on a position, or the empty ones silently disappear.
        $idIndex = -1
        for ($i = 0; $i -lt $f.Count; $i++) {
            if ($f[$i] -match '^\d+$') { $idIndex = $i; break }
        }
        if ($idIndex -lt 1 -or ($idIndex + 1) -ge $f.Count) { continue }
        $rows += [pscustomobject]@{
            Name  = $f[0]
            User  = if ($idIndex -gt 1) { $f[1] } else { '' }
            Id    = [int]$f[$idIndex]
            State = $f[$idIndex + 1]
        }
    }
    return $rows
}

function Get-DisconnectEvent {
    # Event 24 carries STRUCTURED data (User, SessionID, SourceNetworkAddress),
    # so read Properties instead of parsing the message text - the message is
    # localized on a non-English Windows and the regex would silently fail.
    $events = Get-WinEvent -LogName $eventLog -MaxEvents 40 -ErrorAction SilentlyContinue |
        Where-Object { $_.Id -eq 24 }
    return ($events | Select-Object -First 1)
}

# ------------------------------------------------------------------ worker --
function Invoke-Reclaim {
    Write-Log ("worker: session={0} user={1}\{2} dryRun={3}" -f $env:SESSIONNAME, $env:USERDOMAIN, $env:USERNAME, [bool]$DryRun)

    $evt = Get-DisconnectEvent
    if (-not $evt) {
        Write-Log 'worker: no Event 24 in the log, nothing to do'
        return 0
    }

    $sid = 0
    $parsed = $false
    if ($evt.Properties.Count -ge 2) {
        $parsed = [int]::TryParse([string]$evt.Properties[1].Value, [ref]$sid)
    }
    if (-not $parsed) {
        # Fallback for a log that does not expose properties.
        $m = [regex]::Match([string]$evt.Message, 'Session ID:\s*(\d+)')
        if ($m.Success) { $sid = [int]$m.Groups[1].Value; $parsed = $true }
    }
    if (-not $parsed -or $sid -le 0) {
        Write-Log ("worker: could not read the session id from Event 24 (properties={0}); aborting" -f $evt.Properties.Count)
        return 1
    }

    $ageSeconds = ((Get-Date) - $evt.TimeCreated).TotalSeconds
    if ($ageSeconds -gt 300) {
        Write-Log ("worker: newest Event 24 is {0:N0}s old (session {1}); refusing to move a stale session" -f $ageSeconds, $sid)
        return 0
    }

    $target = Get-SessionRows | Where-Object { $_.Id -eq $sid } | Select-Object -First 1
    if (-not $target) {
        Write-Log ("worker: session {0} no longer exists, nothing to do" -f $sid)
        return 0
    }
    if ($target.Name -eq 'console') {
        Write-Log ("worker: session {0} is already the console session" -f $sid)
        return 0
    }
    if ($target.State -ne 'Disc') {
        Write-Log ("worker: session {0} ({1}) is {2}, not Disc - the user reconnected, skipping" -f $sid, $target.Name, $target.State)
        return 0
    }

    if ($DryRun) {
        Write-Log ("worker: DRY RUN - would run: tscon {0} /dest:console (session {1}, user {2})" -f $sid, $target.Name, $target.User)
        return 0
    }

    $result = Invoke-Native 'tscon.exe' @([string]$sid, '/dest:console')
    $code = $result.Code
    $detail = if ($result.Out) { ' | ' + ($result.Out -join ' ') } else { '' }
    Write-Log ("worker: tscon {0} /dest:console -> exit {1}{2}" -f $sid, $code, $detail)
    return $code
}

# ------------------------------------------------------------------- status --
function Show-Status {
    $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator)

    Write-Host "VCORE console reclaim" -ForegroundColor Yellow
    Write-Host ("admin: {0}   log: {1}" -f $isAdmin, $logFile)

    Write-Step 'scheduled task'
    $q = Invoke-Native 'schtasks' @('/query', '/tn', $taskName, '/fo', 'list', '/v')
    if ($q.Code -eq 0) {
        Write-Ok ("'{0}' is registered" -f $taskName)
        foreach ($line in $q.Out) {
            if ($line -match '^\s*(Status|Task To Run|Run As User|Scheduled Task State|Last Run Time|Last Result|Schedule Type):\s*(.+)$') {
                Write-Note ("{0}: {1}" -f $Matches[1], $Matches[2].Trim())
            }
        }
    } elseif (($q.Out -join ' ') -match 'Access is denied') {
        # A SYSTEM task created by schtasks does not grant read access to an
        # ordinary user, so the QUERY is denied - that is not "missing".
        Write-Ok ("'{0}' is registered (its ACL hides it from a non-admin query)" -f $taskName)
        Write-Note 'run this script as Administrator to see Status / Last Run Time / Last Result'
    } else {
        Write-Bad ("'{0}' is NOT registered" -f $taskName)
    }

    Write-Step 'sessions now'
    $sessions = Get-SessionRows
    if (-not $sessions) { Write-Bad 'qwinsta returned nothing' }
    foreach ($s in $sessions) {
        Write-Host ("  {0,-12} {1,-15} id={2,-3} {3}" -f $s.Name, $s.User, $s.Id, $s.State) -ForegroundColor Gray
    }
    $audio = $sessions | Where-Object { $_.Name -eq 'console' -and $_.State -eq 'Active' }
    if ($audio) { Write-Ok 'the console session has a logged-in user: audio endpoints exist' }
    else { Write-Bad 'no ACTIVE console session: browser audio cannot be captured right now' }

    Write-Step 'recent disconnect / reconnect events'
    $events = Get-WinEvent -LogName $eventLog -MaxEvents 30 -ErrorAction SilentlyContinue |
        Where-Object { $_.Id -in 24, 25 }
    if (-not $events) {
        Write-Note 'none readable (needs Administrator to read this log on some systems)'
    } else {
        foreach ($e in ($events | Select-Object -First 6)) {
            $id = if ($e.Properties.Count -ge 2) { $e.Properties[1].Value } else { '?' }
            $what = if ($e.Id -eq 24) { 'disconnected' } else { 'reconnected' }
            Write-Host ("  {0:yyyy-MM-dd HH:mm:ss}  event {1}  session {2}  {3}" -f $e.TimeCreated, $e.Id, $id, $what) -ForegroundColor Gray
        }
    }

    Write-Step 'last log lines'
    if (Test-Path $logFile) {
        Get-Content $logFile -Tail 8 | ForEach-Object { Write-Note $_ }
    } else {
        Write-Note 'no log yet (the task has not fired)'
    }
}


# ------------------------------------------------------------ manual run --
# Move MY OWN session to the console right now, without waiting for Event 24.
# The automatic path only fires on a disconnect, so an operator who is sitting
# in a session that has no audio endpoint (RDP active, or a session Windows
# put somewhere other than the console) has no way to pull it back by hand.
# tscon needs elevation, so a non-elevated run says exactly what to run instead
# of dying with a bare "Access is denied".
function Invoke-ReclaimManual {
    Write-Log ("worker: manual reclaim requested session={0}" -f $env:SESSIONNAME)

    # Own session by PID, NOT by $env:SESSIONNAME: tscon RENAMES the session to
    # "console", and the environment block of an already running shell keeps the
    # old name, so a name lookup silently finds nothing right after a reclaim.
    $myId = (Get-Process -Id $PID).SessionId
    $rows = Get-SessionRows
    $mine = $rows | Where-Object { $_.Id -eq $myId } | Select-Object -First 1
    if (-not $mine) {
        Write-Log ("manual: cannot find session {0} in qwinsta" -f $myId)
        Write-Bad ("cannot find session {0} in qwinsta" -f $myId)
        return 1
    }
    if ($mine.Name -eq 'console') {
        Write-Log ("manual: session {0} is already the console session" -f $mine.Id)
        Write-Ok ("session {0} is already the console session" -f $mine.Id)
        return 0
    }
    if ($mine.State -ne 'Active') {
        Write-Log ("manual: session {0} is {1}, not Active" -f $mine.Id, $mine.State)
        Write-Bad ("session {0} is {1}, not Active" -f $mine.Id, $mine.State)
        return 1
    }

    $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator)
    if (-not $isAdmin) {
        Write-Log 'manual: needs elevation, printing the command instead'
        Write-Bad 'tscon requires Administrator'
        Write-Note 'Run this in an elevated PowerShell:'
        Write-Note ('  powershell -NoProfile -ExecutionPolicy Bypass -File "' + $scriptPath + '" -Manual')
        return 2
    }

    if ($DryRun) {
        Write-Log ("manual: DRY RUN - would run tscon {0} /dest:console (session {1})" -f $mine.Id, $mine.Name)
        Write-Ok ("would run: tscon {0} /dest:console" -f $mine.Id)
        return 0
    }

    $result = Invoke-Native 'tscon.exe' @([string]$mine.Id, '/dest:console')
    $detail = if ($result.Out) { ' | ' + ($result.Out -join ' ') } else { '' }
    Write-Log ("manual: tscon {0} /dest:console -> exit {1}{2}" -f $mine.Id, $result.Code, $detail)
    if ($result.Code -eq 0) { Write-Ok ("session {0} moved to the console" -f $mine.Id) }
    else { Write-Bad ("tscon failed with exit {0}{1}" -f $result.Code, $detail) }
    return $result.Code
}

# ---------------------------------------------------------------- task xml --
# The exact XML handed to schtasks, in ONE place so `-PrintXml` shows what will
# really be registered.
#
# NO <LogonType> for SYSTEM. Task Scheduler rejects `LogonType:ServiceAccount`
# with "the task XML contains a value which is incorrectly formatted or out of
# range", and Windows' own SYSTEM tasks do not carry one at all: a principal
# with <UserId>S-1-5-18</UserId> plus <RunLevel>HighestAvailable</RunLevel> is
# the shape `schtasks /query /tn "\Microsoft\Windows\Defrag\ScheduledDefrag"
# /xml` prints on this machine.
function New-TaskXmlFile {
    $xmlPath = Join-Path $env:TEMP 'vcore-console-reclaim.xml'
    $xml = @"
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Moves a disconnected RDP session back to the console (tscon /dest:console) so the browser audio keeps a render endpoint. Triggered by TerminalServices Event 24.</Description>
  </RegistrationInfo>
  <Triggers>
    <EventTrigger>
      <Enabled>true</Enabled>
      <Delay>PT3S</Delay>
      <Subscription><![CDATA[<QueryList><Query Id="0" Path="Microsoft-Windows-TerminalServices-LocalSessionManager/Operational"><Select Path="Microsoft-Windows-TerminalServices-LocalSessionManager/Operational">*[System[(EventID=24)]]</Select></Query></QueryList>]]></Subscription>
    </EventTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>S-1-5-18</UserId>
      <RunLevel>HighestAvailable</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>true</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT2M</ExecutionTimeLimit>
    <Priority>7</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>powershell.exe</Command>
      <Arguments>-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "$scriptPath" -Run</Arguments>
    </Exec>
  </Actions>
</Task>
"@
    Set-Content -Path $xmlPath -Value $xml -Encoding Unicode
    return $xmlPath
}

# ----------------------------------------------------------------- register --
function Register-Task {
    $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator)

    Write-Host "VCORE console reclaim - setup" -ForegroundColor Yellow
    Write-Host ("admin: {0}   script: {1}" -f $isAdmin, $scriptPath)

    if (-not $isAdmin) {
        Write-Step 'Administrator required'
        Write-Bad 'not elevated: a task that runs tscon must be created and run as SYSTEM'
        Write-Note 'Run this in an elevated PowerShell (Run as Administrator):'
        Write-Note ('  powershell -NoProfile -ExecutionPolicy Bypass -File "' + $scriptPath + '"')
        Write-Note 'Then check with -Status, or test the logic with:'
        Write-Note ('  powershell -NoProfile -ExecutionPolicy Bypass -File "' + $scriptPath + '" -Run -DryRun')
        exit 2
    }

    Write-Step 'registering the task'
    $xmlPath = New-TaskXmlFile
    $create = Invoke-Native 'schtasks' @('/create', '/tn', $taskName, '/xml', $xmlPath, '/f')
    if ($create.Code -ne 0) {
        Write-Bad 'schtasks /create failed'
        Write-Note ($create.Out -join ' | ')
        exit 3
    }
    Write-Ok ("task '{0}' registered (runs as SYSTEM, trigger: Event 24 with a 3s delay)" -f $taskName)

    Write-Step 'how to verify'
    Write-Note ('1. Check everything:  powershell -NoProfile -ExecutionPolicy Bypass -File "' + $scriptPath + '" -Status')
    Write-Note ('2. Dry run the worker: powershell -NoProfile -ExecutionPolicy Bypass -File "' + $scriptPath + '" -Run -DryRun')
    Write-Note '3. Real test: connect over RDP, then DISCONNECT. Within a few seconds the console'
    Write-Note '   session gets this session back and `qwinsta` shows it as console / Active.'
    Write-Note '   Toggle "Browser audio" once in the panel afterwards (the capture device changed).'
    Write-Note ('4. Undo with: ' + $scriptPath + ' -Remove')
}

# -------------------------------------------------------------------- main --
if ($PrintXml) {
    # Debugging aid, no admin needed: shows exactly what `schtasks /create` would
    # receive. This is how the LogonType rejection was found and how any future
    # schema complaint can be checked without touching the machine.
    $xmlPath = New-TaskXmlFile
    Write-Ok ("task XML written to {0} (nothing registered)" -f $xmlPath)
    Get-Content $xmlPath
    exit 0
}
if ($Manual) {
    $code = Invoke-ReclaimManual
    exit $code
}

if ($Run) {
    $code = Invoke-Reclaim
    exit $code
}
if ($Remove) {
    $q = Invoke-Native 'schtasks' @('/query', '/tn', $taskName, '/fo', 'list')
    if ($q.Code -eq 0) {
        $null = Invoke-Native 'schtasks' @('/delete', '/tn', $taskName, '/f')
        Write-Ok ("task '{0}' deleted" -f $taskName)
    } elseif (($q.Out -join ' ') -match 'Access is denied') {
        Write-Bad 'the task exists but this shell cannot open it - run -Remove as Administrator'
    } else {
        Write-Note 'task is not registered, nothing to remove'
    }
    exit 0
}
if ($Status) {
    Show-Status
    exit 0
}
Register-Task
