; VCORE Cowork Desktop - Windows installer (NSIS / Modern UI 2, per-user, no admin)
;
; Built by scripts\build-installer.ps1, which passes:
;   /DPAYLOAD=<dir with vcore-cowork-desktop.exe, WebView2Loader.dll, artifact-node, agent-modules, artifacts, remote-workspace-builder>
;   /DOUTFILE=<output installer .exe>
;   /DAPP_VERSION=<x.y.z>
;   /DAPP_ICON=<path to icon.ico>

Unicode true

!ifndef PAYLOAD
  !error "PAYLOAD is not defined - run scripts\\build-installer.ps1"
!endif
!ifndef OUTFILE
  !error "OUTFILE is not defined - run scripts\\build-installer.ps1"
!endif
!ifndef APP_VERSION
  !error "APP_VERSION is not defined - run scripts\\build-installer.ps1 (version comes from Cargo.toml)"
!endif
!ifndef APP_ICON
  !define APP_ICON "..\src-tauri\icons\icon.ico"
!endif

!include "MUI2.nsh"

!define APP_NAME "VCORE Cowork Desktop"
!define APP_EXE "vcore-cowork-desktop.exe"
!define APP_PUBLISHER "VCORE"
!define APP_ID "com.vcore.cowork.desktop"
!define APP_REG_UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}"
!define APP_REG_APP "Software\VCORE\CoworkDesktop"

Name "${APP_NAME}"
Caption "${APP_NAME} Setup"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\VCORE Cowork Desktop"
InstallDirRegKey HKCU "${APP_REG_APP}" "InstallDir"
RequestExecutionLevel user
BrandingText "${APP_NAME} ${APP_VERSION}"
ShowInstDetails show
ShowUninstDetails show

!define MUI_ICON "${APP_ICON}"
!define MUI_UNICON "${APP_ICON}"
!define MUI_ABORTWARNING
!define MUI_COMPONENTSPAGE_NODESC

!define MUI_WELCOMEPAGE_TITLE "Install ${APP_NAME}"
!define MUI_WELCOMEPAGE_TEXT "This will install ${APP_NAME} ${APP_VERSION} on your computer.$\r$\n$\r$\nIt installs for the current user only (no administrator rights needed) into:$\r$\n    $$LOCALAPPDATA\Programs\VCORE Cowork Desktop$\r$\n$\r$\nClick Next to continue."

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES

!define MUI_FINISHPAGE_TITLE "${APP_NAME} is installed"
!define MUI_FINISHPAGE_TEXT "${APP_NAME} has been installed on your computer.$\r$\n$\r$\nYour chats, settings and workspaces stay in your Windows user profile (%LOCALAPPDATA%\VCORE)."
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Run ${APP_NAME}"
!define MUI_FINISHPAGE_LINK "Open the install folder"
!define MUI_FINISHPAGE_LINK_LOCATION "$INSTDIR"
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

VIProductVersion "${APP_VERSION}.0"
VIFileVersion "${APP_VERSION}.0"
VIAddVersionKey "ProductName" "${APP_NAME}"
VIAddVersionKey "ProductVersion" "${APP_VERSION}"
VIAddVersionKey "FileVersion" "${APP_VERSION}"
VIAddVersionKey "FileDescription" "${APP_NAME} Setup"
VIAddVersionKey "CompanyName" "${APP_PUBLISHER}"
VIAddVersionKey "LegalCopyright" "Copyright (c) ${APP_PUBLISHER}"

!include "FileFunc.nsh"
!include "LogicLib.nsh"

Section "VCORE Cowork Desktop" SecMain
  SectionIn RO

  ; Stop a running copy installed in this folder so the executable can be replaced on upgrade.
  ; Instances running from other folders (e.g. a dev build) are left alone.
  nsExec::ExecToLog "powershell -NoProfile -ExecutionPolicy Bypass -Command $\"Get-Process vcore-cowork-desktop -ErrorAction SilentlyContinue | Where-Object { $$_.Path -and $$_.Path.ToLower().StartsWith('$INSTDIR\'.ToLower()) } | Stop-Process -Force -ErrorAction SilentlyContinue$\""
  Pop $0

  SetOutPath "$INSTDIR"
  SetOverwrite on

  File "${PAYLOAD}\${APP_EXE}"
  File "${PAYLOAD}\WebView2Loader.dll"
  File "/oname=app-icon.ico" "${APP_ICON}"

  SetOutPath "$INSTDIR\artifact-node"
  File /r "${PAYLOAD}\artifact-node\*.*"
  SetOutPath "$INSTDIR\opencode-cli"
  File /r "${PAYLOAD}\opencode-cli\*.*"
  SetOutPath "$INSTDIR\artifacts"
  File /r "${PAYLOAD}\artifacts\*.*"
  SetOutPath "$INSTDIR\agent-modules"
  File /r "${PAYLOAD}\agent-modules\*.*"
  SetOutPath "$INSTDIR\remote-workspace-builder"
  File /r "${PAYLOAD}\remote-workspace-builder\*.*"

  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  ; Start Menu + Desktop shortcuts (current user).
  SetShellVarContext current
  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Uninstall ${APP_NAME}.lnk" "$INSTDIR\Uninstall.exe" "" "$INSTDIR\Uninstall.exe" 0
  CreateShortcut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0

  ; Add/Remove Programs entry (per-user).
  WriteRegStr HKCU "${APP_REG_APP}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${APP_REG_APP}" "Version" "${APP_VERSION}"

  WriteRegStr HKCU "${APP_REG_UNINSTALL}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${APP_REG_UNINSTALL}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${APP_REG_UNINSTALL}" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKCU "${APP_REG_UNINSTALL}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${APP_REG_UNINSTALL}" "DisplayIcon" "$INSTDIR\app-icon.ico"
  WriteRegStr HKCU "${APP_REG_UNINSTALL}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${APP_REG_UNINSTALL}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${APP_REG_UNINSTALL}" "NoModify" 1
  WriteRegDWORD HKCU "${APP_REG_UNINSTALL}" "NoRepair" 1

  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${APP_REG_UNINSTALL}" "EstimatedSize" "$0"
SectionEnd

Function un.onInit
  SetShellVarContext current
FunctionEnd

Section "Uninstall"
  nsExec::ExecToLog "powershell -NoProfile -ExecutionPolicy Bypass -Command $\"Get-Process vcore-cowork-desktop -ErrorAction SilentlyContinue | Where-Object { $$_.Path -and $$_.Path.ToLower().StartsWith('$INSTDIR\'.ToLower()) } | Stop-Process -Force -ErrorAction SilentlyContinue$\""
  Pop $0

  Delete "$DESKTOP\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\Uninstall ${APP_NAME}.lnk"
  RMDir "$SMPROGRAMS\${APP_NAME}"

  RMDir /r "$INSTDIR\artifact-node"
  RMDir /r "$INSTDIR\opencode-cli"
  RMDir /r "$INSTDIR\artifacts"
  RMDir /r "$INSTDIR\agent-modules"
  RMDir /r "$INSTDIR\remote-workspace-builder"
  Delete "$INSTDIR\${APP_EXE}"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\app-icon.ico"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"

  DeleteRegKey HKCU "${APP_REG_UNINSTALL}"
  DeleteRegKey HKCU "${APP_REG_APP}"

  ; User data (%LOCALAPPDATA%\VCORE: chats, settings, workspaces) is intentionally kept.
SectionEnd
