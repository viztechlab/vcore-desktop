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
!include "nsDialogs.nsh"
!include "LogicLib.nsh"

Var DeleteDataCheckbox
Var DeleteDataConfirmed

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
!define MUI_WELCOMEPAGE_TEXT "This will install ${APP_NAME} ${APP_VERSION} for your Windows account. No administrator rights are needed.$\r$\n$\r$\nInstallation folder$\r$\n$INSTDIR$\r$\n$\r$\nClick Next to confirm or change this folder."

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES

!define MUI_FINISHPAGE_TITLE "Installation complete"
!define MUI_FINISHPAGE_TEXT "${APP_NAME} ${APP_VERSION} is ready.$\r$\n$\r$\nClick Finish to close Setup."
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Run ${APP_NAME}"
!define MUI_FINISHPAGE_LINK "Open the install folder"
!define MUI_FINISHPAGE_LINK_LOCATION "$INSTDIR"
!insertmacro MUI_PAGE_FINISH

UninstPage custom un.DataOptions un.ConfirmDataOptions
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
  StrCpy $DeleteDataConfirmed 0
FunctionEnd

Function un.DataOptions
  !insertmacro MUI_HEADER_TEXT "Uninstall ${APP_NAME}" "Choose whether to keep your local data."
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Quit
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 12u "The app will be removed from this folder."
  Pop $0
  ${NSD_CreateText} 0 15u 100% 14u "$INSTDIR"
  Pop $0
  SendMessage $0 ${EM_SETREADONLY} 1 0
  ${NSD_CreateCheckbox} 0 42u 100% 14u "Delete all local Cowork Desktop data for this account"
  Pop $DeleteDataCheckbox
  ${NSD_Uncheck} $DeleteDataCheckbox
  ${NSD_CreateLabel} 10u 61u 95% 34u "Warning! This permanently deletes all local profiles, chats, settings, saved sign-ins and files stored in the app data folders."
  Pop $0
  SetCtlColors $0 0xA32820 transparent
  ${NSD_CreateLabel} 10u 101u 95% 32u "Leave this unchecked to keep your data for a future installation. Projects outside the app data folders are kept."
  Pop $0
  nsDialogs::Show
FunctionEnd

Function un.ConfirmDataOptions
  StrCpy $DeleteDataConfirmed 0
  ${NSD_GetState} $DeleteDataCheckbox $0
  ${If} $0 == ${BST_CHECKED}
    MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "Permanently delete all local Cowork Desktop data for this Windows account?$\r$\n$\r$\nThis includes every profile, chat, setting, saved sign-in and file in these folders.$\r$\n$\r$\n$LOCALAPPDATA\VCORE\CoworkDesktop$\r$\n$LOCALAPPDATA\VCORE\Profiles$\r$\n$LOCALAPPDATA\VCORE\TestProfiles$\r$\n$LOCALAPPDATA\${APP_ID}$\r$\n$\r$\nThis cannot be undone. Choose No to go back." /SD IDNO IDYES confirmed
    ${NSD_Uncheck} $DeleteDataCheckbox
    Abort
    confirmed:
    StrCpy $DeleteDataConfirmed 1
  ${EndIf}
FunctionEnd

; Inspect each tree before removal. Never follow junctions or symlinks into
; other locations, or remove portable copies nested inside a profile.
Var DataPath
Var DataUnsafe
Var DataFailed

Function un.CheckDataTree
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  StrCpy $3 $DataPath
  System::Call 'kernel32::GetFileAttributesW(w r3) i.r2'
  IntOp $2 $2 & 0x400
  ${If} $2 != 0
    StrCpy $DataUnsafe 1
    Goto done
  ${EndIf}
  ClearErrors
  FindFirst $0 $1 "$3\*"
  ${If} ${Errors}
    StrCpy $DataUnsafe 1
    Goto done
  ${EndIf}
  ${DoWhile} $1 != ""
    ${If} $1 != "."
    ${AndIf} $1 != ".."
      StrCpy $DataPath "$3\$1"
      StrCpy $4 $DataPath
      System::Call 'kernel32::GetFileAttributesW(w r4) i.r2'
      IntOp $2 $2 & 0x410
      ${If} $2 == 16
        Call un.CheckDataTree
      ${ElseIf} $2 != 0
        StrCpy $DataUnsafe 1
      ${ElseIf} $1 == "portable.flag"
        StrCpy $DataUnsafe 1
      ${EndIf}
      ${If} $DataUnsafe == 1
        ${ExitDo}
      ${EndIf}
    ${EndIf}
    FindNext $0 $1
  ${Loop}
  FindClose $0
  done:
  StrCpy $DataPath $3
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

!macro RemoveCoworkData RELATIVE
  StrCpy $DataPath "$LOCALAPPDATA\${RELATIVE}"
  ${If} ${FileExists} "$DataPath\*"
    StrCpy $DataUnsafe 0
    Call un.CheckDataTree
    ${If} $DataUnsafe == 0
      ClearErrors
      RMDir /r "$LOCALAPPDATA\${RELATIVE}"
      ${If} ${Errors}
        DetailPrint "Could not fully remove $DataPath"
        StrCpy $DataFailed 1
      ${EndIf}
    ${Else}
      DetailPrint "Skipped unsafe folder $DataPath"
      StrCpy $DataFailed 1
    ${EndIf}
  ${EndIf}
!macroend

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

  ${If} $DeleteDataConfirmed == 1
  ${AndIfNot} ${Silent}
    StrCpy $DataFailed 0
    ; VCORE is shared with other products. Only remove Cowork's own folders.
    ${If} $LOCALAPPDATA == ""
      StrCpy $DataFailed 1
    ${Else}
      ${If} ${FileExists} "$LOCALAPPDATA\VCORE\*"
        StrCpy $0 "$LOCALAPPDATA\VCORE"
        System::Call 'kernel32::GetFileAttributesW(w r0) i.r0'
        IntOp $0 $0 & 0x400
        ${If} $0 == 0
          !insertmacro RemoveCoworkData "VCORE\CoworkDesktop"
          !insertmacro RemoveCoworkData "VCORE\Profiles"
          !insertmacro RemoveCoworkData "VCORE\TestProfiles"
        ${Else}
          DetailPrint "Skipped linked folder $LOCALAPPDATA\VCORE"
          StrCpy $DataFailed 1
        ${EndIf}
      ${EndIf}
      !insertmacro RemoveCoworkData "${APP_ID}"
    ${EndIf}
    ${If} $DataFailed == 1
      MessageBox MB_ICONEXCLAMATION|MB_OK "Some local data could not be removed. Close other Cowork Desktop windows and check the uninstall details for the affected folders."
      SetErrorLevel 1
    ${EndIf}
  ${EndIf}
SectionEnd
