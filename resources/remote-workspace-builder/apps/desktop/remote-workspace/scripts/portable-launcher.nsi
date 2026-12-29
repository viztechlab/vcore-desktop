; Cached portable launcher for vcore-workspace.exe
;
; Built by scripts/build-portable.js with the defines it emits in a generated
; wrapper (BUILD_ID, archive paths, product metadata, ...).  The outer file is
; STILL the single portable `vcore-workspace.exe` users download and keep;
; what changes is where the app runs from:
;
;   FIRST START of a build
;     unpacks CORE once into %LOCALAPPDATA%\VCORE\Workspace\<version-digest>\
;     (Electron, app.asar + unpacked native modules, start-up binaries).
;   EVERY START after that
;     finds .vcore-core.ready + the exe and launches immediately - no
;     extraction, no %TEMP% copy, no cleanup afterwards.
;   OPTIONAL payloads (Chromium, convert worker, ffmpeg, OfficeCLI)
;     are separate 7z archives in this same EXE and are unpacked only when
;     the app invokes `vcore-workspace.exe --vcore-ensure=<id>` on first use.
;
; The environment contract the app/self-updater already rely on is preserved:
; PORTABLE_EXECUTABLE_FILE points at THIS real file (the stable EXE on disk),
; PORTABLE_EXECUTABLE_DIR at its folder, and every argument is forwarded.
; The Run key therefore keeps pointing at the real installation and updates
; still replace one stable file.

Unicode true
SetCompressor zlib
SetCompress off
CRCCheck off
WindowIcon Off
AutoCloseWindow True
RequestExecutionLevel user
Name "${PRODUCT_NAME}"
Caption "${PRODUCT_NAME}"
BrandingText "${PRODUCT_NAME} ${APP_VERSION}"
Icon "${ICON_PATH}"
OutFile "${OUT_FILE}"
VIProductVersion "${VERSION_WINDOWS}"
VIAddVersionKey "ProductName" "${PRODUCT_NAME}"
VIAddVersionKey "FileDescription" "${PRODUCT_DESCRIPTION}"
VIAddVersionKey "FileVersion" "${APP_VERSION}"
VIAddVersionKey "ProductVersion" "${APP_VERSION}"
VIAddVersionKey "LegalCopyright" "VCORE"

!addincludedir "${NSIS_INCLUDE_DIR}"
!addplugindir /x86-unicode "${NSIS_PLUGIN_DIR}"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "StdUtils.nsh"
!include "StrFunc.nsh"
${StrStr}

Var CacheRoot
Var CacheDir
Var EnsureName
Var EnsureOk
Var LaunchArgs
Var ExitCode
Var CompTmp

!macro SetLauncherEnv Name Value
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("${Name}", "${Value}").r0'
!macroend

Function ResolveCache
  ; Tests and power users can redirect the cache with VCORE_WORKSPACE_CACHE;
  ; the normal location is per-user and survives reboots/updates.
  ReadEnvStr $CacheRoot "VCORE_WORKSPACE_CACHE"
  StrCmp $CacheRoot "" 0 +2
    StrCpy $CacheRoot "$LOCALAPPDATA\VCORE\Workspace"
  StrCpy $CacheDir "$CacheRoot\${BUILD_ID}"
FunctionEnd

Function EnsureCore
  IfFileExists "$CacheDir\.vcore-core.ready" 0 core_extract
  IfFileExists "$CacheDir\${APP_EXE_NAME}" 0 core_extract
  IfFileExists "$CacheDir\resources\app.asar" 0 core_extract
  StrCpy $EnsureOk 1
  Return

core_extract:
  StrCpy $EnsureOk 0
  Delete "$CacheDir\.vcore-core.ready"
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "/oname=core.7z" "${CORE_ARCHIVE}"
  SetOutPath "$CacheDir"
  Nsis7z::Extract "$PLUGINSDIR\core.7z"
  Pop $CompTmp
  Delete "$PLUGINSDIR\core.7z"
  IfFileExists "$CacheDir\${APP_EXE_NAME}" 0 core_failed
  IfFileExists "$CacheDir\resources\app.asar" 0 core_failed
  FileOpen $CompTmp "$CacheDir\.vcore-core.ready" w
  FileWrite $CompTmp "${BUILD_ID}"
  FileClose $CompTmp
  StrCpy $EnsureOk 1
core_failed:
  Return
FunctionEnd

; ---- Optional lazy payloads ------------------------------------------------
; Each function writes its own `.vcore-<id>.ready` marker only after the
; archive unpacked and its sentinel file exists.  A missing marker makes the
; next call re-extract that ONE payload; the core and other payloads are
; never touched.

Function EnsureMsPlaywright
  StrCpy $EnsureOk 0
  !ifndef MS_PLAYWRIGHT_ARCHIVE
    Return
  !else
    IfFileExists "$CacheDir\.vcore-ms-playwright.ready" 0 comp_extract
    IfFileExists "$CacheDir\resources\ms-playwright\.vcore-component" 0 comp_extract
    StrCpy $EnsureOk 1
    Return
comp_extract:
    Delete "$CacheDir\.vcore-ms-playwright.ready"
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    File "/oname=ms-playwright.7z" "${MS_PLAYWRIGHT_ARCHIVE}"
    SetOutPath "$CacheDir"
    Nsis7z::Extract "$PLUGINSDIR\ms-playwright.7z"
    Pop $CompTmp
    Delete "$PLUGINSDIR\ms-playwright.7z"
    IfFileExists "$CacheDir\resources\ms-playwright\.vcore-component" 0 comp_failed
    FileOpen $CompTmp "$CacheDir\.vcore-ms-playwright.ready" w
    FileWrite $CompTmp "${BUILD_ID}"
    FileClose $CompTmp
    StrCpy $EnsureOk 1
comp_failed:
    Return
  !endif
FunctionEnd

Function EnsureConvert
  StrCpy $EnsureOk 0
  !ifndef CONVERT_ARCHIVE
    Return
  !else
    IfFileExists "$CacheDir\.vcore-convert.ready" 0 comp_extract
    IfFileExists "$CacheDir\resources\convert\.vcore-component" 0 comp_extract
    StrCpy $EnsureOk 1
    Return
comp_extract:
    Delete "$CacheDir\.vcore-convert.ready"
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    File "/oname=convert.7z" "${CONVERT_ARCHIVE}"
    SetOutPath "$CacheDir"
    Nsis7z::Extract "$PLUGINSDIR\convert.7z"
    Pop $CompTmp
    Delete "$PLUGINSDIR\convert.7z"
    IfFileExists "$CacheDir\resources\convert\.vcore-component" 0 comp_failed
    FileOpen $CompTmp "$CacheDir\.vcore-convert.ready" w
    FileWrite $CompTmp "${BUILD_ID}"
    FileClose $CompTmp
    StrCpy $EnsureOk 1
comp_failed:
    Return
  !endif
FunctionEnd

Function EnsureFfmpeg
  StrCpy $EnsureOk 0
  !ifndef FFMPEG_ARCHIVE
    Return
  !else
    IfFileExists "$CacheDir\.vcore-ffmpeg.ready" 0 comp_extract
    IfFileExists "$CacheDir\resources\ffmpeg\.vcore-component" 0 comp_extract
    StrCpy $EnsureOk 1
    Return
comp_extract:
    Delete "$CacheDir\.vcore-ffmpeg.ready"
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    File "/oname=ffmpeg.7z" "${FFMPEG_ARCHIVE}"
    SetOutPath "$CacheDir"
    Nsis7z::Extract "$PLUGINSDIR\ffmpeg.7z"
    Pop $CompTmp
    Delete "$PLUGINSDIR\ffmpeg.7z"
    IfFileExists "$CacheDir\resources\ffmpeg\.vcore-component" 0 comp_failed
    FileOpen $CompTmp "$CacheDir\.vcore-ffmpeg.ready" w
    FileWrite $CompTmp "${BUILD_ID}"
    FileClose $CompTmp
    StrCpy $EnsureOk 1
comp_failed:
    Return
  !endif
FunctionEnd

Function EnsureOfficecli
  StrCpy $EnsureOk 0
  !ifndef OFFICECLI_ARCHIVE
    Return
  !else
    IfFileExists "$CacheDir\.vcore-officecli.ready" 0 comp_extract
    IfFileExists "$CacheDir\resources\officecli\.vcore-component" 0 comp_extract
    StrCpy $EnsureOk 1
    Return
comp_extract:
    Delete "$CacheDir\.vcore-officecli.ready"
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    File "/oname=officecli.7z" "${OFFICECLI_ARCHIVE}"
    SetOutPath "$CacheDir"
    Nsis7z::Extract "$PLUGINSDIR\officecli.7z"
    Pop $CompTmp
    Delete "$PLUGINSDIR\officecli.7z"
    IfFileExists "$CacheDir\resources\officecli\.vcore-component" 0 comp_failed
    FileOpen $CompTmp "$CacheDir\.vcore-officecli.ready" w
    FileWrite $CompTmp "${BUILD_ID}"
    FileClose $CompTmp
    StrCpy $EnsureOk 1
comp_failed:
    Return
  !endif
FunctionEnd

Function .onInit
  SetSilent silent
  SetShellVarContext current
FunctionEnd

Section
  Call ResolveCache

  ; Same environment contract electron-builder's portable target provided, so
  ; self-update, the Windows Run key repair and crash reporting keep working.
  !insertmacro SetLauncherEnv "PORTABLE_EXECUTABLE_DIR" "$EXEDIR"
  !insertmacro SetLauncherEnv "PORTABLE_EXECUTABLE_FILE" "$EXEPATH"
  !insertmacro SetLauncherEnv "PORTABLE_EXECUTABLE_APP_FILENAME" "vcore-workspace"
  !insertmacro SetLauncherEnv "VCORE_WORKSPACE_LAUNCHER" "$EXEPATH"
  !insertmacro SetLauncherEnv "VCORE_WORKSPACE_CACHE_ROOT" "$CacheRoot"
  !insertmacro SetLauncherEnv "VCORE_WORKSPACE_CACHE_DIR" "$CacheDir"
  !insertmacro SetLauncherEnv "VCORE_WORKSPACE_BUILD_ID" "${BUILD_ID}"
  !insertmacro SetLauncherEnv "VCORE_WORKSPACE_COMPONENTS" "${BUNDLED_COMPONENTS}"

  ; On-demand helper invoked by the running app:
  ;   vcore-workspace.exe --vcore-ensure=<component>
  ; Extracts only that optional payload and exits with 0/1. No Electron launch.
  ${StrStr} $EnsureName $CMDLINE "--vcore-ensure="
  StrCmp $EnsureName "" launch_app
  StrCpy $EnsureName $EnsureName "" 15
  ${StdUtils.TrimStr} $EnsureName
  StrCmp $EnsureName "ms-playwright" 0 +2
    Goto ensure_ms
  StrCmp $EnsureName "convert" 0 +2
    Goto ensure_convert
  StrCmp $EnsureName "ffmpeg" 0 +2
    Goto ensure_ffmpeg
  StrCmp $EnsureName "officecli" 0 +2
    Goto ensure_officecli
  StrCpy $EnsureOk 0
  Goto ensure_result
ensure_ms:
  Call EnsureMsPlaywright
  Goto ensure_result
ensure_convert:
  Call EnsureConvert
  Goto ensure_result
ensure_ffmpeg:
  Call EnsureFfmpeg
  Goto ensure_result
ensure_officecli:
  Call EnsureOfficecli
  Goto ensure_result
ensure_result:
  StrCmp $EnsureOk "1" ensure_ok ensure_fail
ensure_ok:
  SetErrorLevel 0
  Quit
ensure_fail:
  SetErrorLevel 1
  Quit

launch_app:
  CreateDirectory "$CacheRoot"
  CreateDirectory "$CacheDir"
  Call EnsureCore
  StrCmp $EnsureOk "1" 0 launch_failed

  ${StdUtils.GetAllParameters} $LaunchArgs 0
  ExecWait '"$CacheDir\${APP_EXE_NAME}" $LaunchArgs' $ExitCode
  SetErrorLevel $ExitCode
  Quit

launch_failed:
  MessageBox MB_OK|MB_ICONSTOP "${PRODUCT_NAME} could not unpack its application files into:$\r$\n$CacheDir$\r$\n$\r$\nClose ${PRODUCT_NAME} if it is still running and try again. If it keeps failing, check free space on this drive and download a fresh ${PRODUCT_NAME}.exe."
  SetErrorLevel 1
  Quit
SectionEnd
