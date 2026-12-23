; Hooks Tauri's NSIS installer runs (bundle.windows.nsis.installerHooks in tauri.conf.json).

; Nyxs Video is this same program started with --video, in a process of its own
; (src-tauri/src/app_kind.rs), so one installer gives both apps. Its shortcuts carry the
; AppUserModelID that process sets: without it a pinned shortcut and the open window would take two
; taskbar buttons.
!define NYXS_VIDEO_NAME "Nyxs Video"
!define NYXS_VIDEO_AUMID "com.nyxs.desktop.video"
; video_window.rs looks for it next to the program, for the icon of a window pinned from the taskbar.
!define NYXS_VIDEO_ICON "nyxs-video.ico"
; This file's folder, so the icon is found wherever makensis runs.
!define NYXS_HOOKS_DIR "${__FILEDIR__}"
; Written once the installer has made Nyxs Video's shortcuts. An update makes them only while it's
; missing: the first update that brings Nyxs Video adds them, and one the user deleted stays deleted.
!define NYXS_VIDEO_DONE "NyxsVideoShortcuts"
; Which apps the user chose: "code", "video" or "both", next to the install's folder. Nothing there
; means both. The app reads it and changes it when the other one is added (src-tauri/src/chosen_apps.rs).
!define NYXS_APPS "NyxsApps"

; "0" once an app isn't wanted, anything else when it is. Compared as text: an empty one is a yes.
Var NyxsCodeWanted
Var NyxsVideoWanted
; The name of the app the last page opens.
Var NyxsOpens
Var NyxsAppsDialog
Var NyxsCodeBox
Var NyxsVideoBox
Var NyxsAppsNote
Var NyxsBoldFont

; What the last install chose. Before any page: "uninstall before installing" deletes it.
!define MUI_CUSTOMFUNCTION_GUIINIT NyxsReadApps
!macro NYXS_READ_APPS
  Push $0
  ReadRegStr $0 SHCTX "${MANUPRODUCTKEY}" "${NYXS_APPS}"
  ${If} $0 == "code"
    StrCpy $NyxsVideoWanted "0"
  ${ElseIf} $0 == "video"
    StrCpy $NyxsCodeWanted "0"
  ${EndIf}
  Pop $0
!macroend

; The page's texts need the languages loaded, and this is what Tauri runs right after them.
!macroundef MUI_RESERVEFILE_LANGDLL
!macro MUI_RESERVEFILE_LANGDLL
  ReserveFile /plugin LangDLL.dll
  !include /CHARSET=UTF8 "${NYXS_HOOKS_DIR}\installer-texts.nsh"
!macroend

; A label that paints itself whole. nsDialogs' own are transparent, and the names were sometimes left
; undrawn for a moment after a click on a box.
!macro NYXS_LABEL x y w h text
  nsDialogs::CreateControl ${__NSD_Label_CLASS} ${__NSD_Label_STYLE} 0 ${x} ${y} ${w} ${h} "${text}"
!macroend

; An app's row: its box, icon, name and what it is. The box carries the name too, for screen readers;
; it is only as wide as the square, so the name isn't drawn twice.
!macro NYXS_APP_ROW y name desc icon box click
  !define /redef /math NYXS_BOX_Y ${y} + 6
  !define /redef /math NYXS_NAME_Y ${y} + 1
  !define /redef /math NYXS_DESC_Y ${y} + 10
  System::Call 'user32::GetDpiForWindow(p $HWNDPARENT) i.r1'
  ${If} $1 = 0
    StrCpy $1 96
  ${EndIf}
  ${NSD_CreateCheckbox} 0 ${NYXS_BOX_Y}u 9u 9u "${name}"
  Pop ${box}
  ${NSD_OnClick} ${box} NyxsAppsChanged
  ; 13 px at 96 dpi, as Windows draws the square; its height and place stay (0x16: SWP_NOMOVE,
  ; SWP_NOZORDER and SWP_NOACTIVATE).
  System::Call 'user32::GetWindowRect(p ${box}, @ r3)'
  System::Call '*$3(i, i.r4, i, i.r5)'
  IntOp $5 $5 - $4
  IntOp $4 $1 * 13
  IntOp $4 $4 + 95
  IntOp $4 $4 / 96
  System::Call 'user32::SetWindowPos(p ${box}, p 0, i 0, i 0, i r4, i r5, i 0x16)'
  ${NSD_CreateIcon} 17u ${y}u 32 32 ""
  Pop $0
  ; 32 px at 96 dpi, and as much larger as the rest of the window.
  IntOp $1 $1 * 32
  IntOp $1 $1 / 96
  System::Call 'user32::LoadImage(p 0, t "$PLUGINSDIR\${icon}", i ${IMAGE_ICON}, i r1, i r1, i ${LR_LOADFROMFILE}) p.r2'
  SendMessage $0 ${STM_SETIMAGE} ${IMAGE_ICON} $2
  ${NSD_OnClick} $0 ${click}
  !insertmacro NYXS_LABEL 46u ${NYXS_NAME_Y}u -46u 9u "${name}"
  Pop $0
  SendMessage $0 ${WM_SETFONT} $NyxsBoldFont 0
  ${NSD_OnClick} $0 ${click}
  !insertmacro NYXS_LABEL 46u ${NYXS_DESC_Y}u -46u 10u "${desc}"
  Pop $0
  ${NSD_OnClick} $0 ${click}
!macroend

!macro NYXS_APPS_PAGE
  Function NyxsReadApps
    !insertmacro NYXS_READ_APPS
  FunctionEnd

  Function NyxsAppsPage
    ; An update keeps what was chosen.
    ${If} $PassiveMode = 1
    ${OrIf} $UpdateMode = 1
      Abort
    ${EndIf}
    !insertmacro MUI_HEADER_TEXT "$(nyxsAppsTitle)" "$(nyxsAppsSubtitle)"
    File "/oname=$PLUGINSDIR\nyxs-code.ico" "${NYXS_HOOKS_DIR}\..\icons\icon.ico"
    File "/oname=$PLUGINSDIR\nyxs-video.ico" "${NYXS_HOOKS_DIR}\..\icons\video\icon.ico"
    CreateFont $NyxsBoldFont "$(^Font)" "$(^FontSize)" 700
    nsDialogs::Create 1018
    Pop $NyxsAppsDialog
    !insertmacro NYXS_LABEL 0 0 100% 18u "$(nyxsAppsText)"
    Pop $0
    !insertmacro NYXS_APP_ROW 20 "Nyxs Code" "$(nyxsAppsCode)" "nyxs-code.ico" $NyxsCodeBox NyxsToggleCode
    !insertmacro NYXS_APP_ROW 51 "Nyxs Video" "$(nyxsAppsVideo)" "nyxs-video.ico" $NyxsVideoBox NyxsToggleVideo
    !insertmacro NYXS_LABEL 0 122u 100% 18u ""
    Pop $NyxsAppsNote
    ${If} $NyxsCodeWanted != "0"
      ${NSD_Check} $NyxsCodeBox
    ${EndIf}
    ${If} $NyxsVideoWanted != "0"
      ${NSD_Check} $NyxsVideoBox
    ${EndIf}
    Call NyxsKeepApps
    nsDialogs::Show
  FunctionEnd

  ; Kept at each change, not when leaving: "Back" leaves without a word.
  Function NyxsKeepApps
    Push $0
    Push $1
    ${NSD_GetState} $NyxsCodeBox $NyxsCodeWanted
    ${NSD_GetState} $NyxsVideoBox $NyxsVideoWanted
    IntOp $1 $NyxsCodeWanted + $NyxsVideoWanted
    ${If} $1 = 0
      ${NSD_SetText} $NyxsAppsNote "$(nyxsAppsNone)"
    ${ElseIf} $1 = 1
      ${NSD_SetText} $NyxsAppsNote "$(nyxsAppsLater)"
    ${Else}
      ${NSD_SetText} $NyxsAppsNote ""
    ${EndIf}
    GetDlgItem $0 $HWNDPARENT 1
    EnableWindow $0 $1
    Pop $1
    Pop $0
  FunctionEnd

  Function NyxsAppsChanged
    Pop $0
    Call NyxsKeepApps
  FunctionEnd

  Function NyxsToggleCode
    Pop $0
    SendMessage $NyxsCodeBox ${BM_CLICK} 0 0
  FunctionEnd

  Function NyxsToggleVideo
    Pop $0
    SendMessage $NyxsVideoBox ${BM_CLICK} 0 0
  FunctionEnd

  ; The last page's "Open…" and its name.
  Function NyxsNameOpened
    StrCpy $NyxsOpens "Nyxs Code"
    ${If} $NyxsCodeWanted == "0"
      StrCpy $NyxsOpens "${NYXS_VIDEO_NAME}"
    ${EndIf}
  FunctionEnd

  Function NyxsOpenChosen
    ${If} $NyxsCodeWanted == "0"
      nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" "--video"
    ${Else}
      Call RunMainBinary
    ${EndIf}
  FunctionEnd
!macroend

; Tauri has no hook between its pages: this one goes in with the folder's, which comes next. The
; rest of the macro is Modern UI's own (Contrib\Modern UI 2\Pages\Directory.nsh).
!macroundef MUI_PAGE_DIRECTORY
!macro MUI_PAGE_DIRECTORY
  Page custom NyxsAppsPage
  !insertmacro NYXS_APPS_PAGE
  !verbose push
  !verbose ${MUI_VERBOSE}
  !insertmacro MUI_PAGE_INIT
  !insertmacro MUI_PAGEDECLARATION_DIRECTORY
  !verbose pop
!macroend

; Tauri's SetLnkAppUserModelId always writes BUNDLEID (Nyxs' own ID); this takes the ID to write.
!macro NYXS_SET_LNK_AUMID shortcut id
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
  ${If} $0 P<> 0
    ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
    ${If} $1 P<> 0
      ${IPersistFile::Load} $1 '("${shortcut}", ${STGM_READWRITE})'
      ${IUnknown::QueryInterface} $0 '("${IID_IPropertyStore}",.r2)'
      ${If} $2 P<> 0
        System::Call 'Oleaut32::SysAllocString(w "${id}") p.r3'
        System::Call '*${SYSSTRUCT_PROPERTYKEY}(${PKEY_AppUserModel_ID})p.r4'
        System::Call '*${SYSSTRUCT_PROPVARIANT}(${VT_BSTR},,&i${NSIS_PTR_SIZE} $3)p.r5'
        ${IPropertyStore::SetValue} $2 '($4,$5)'
        System::Call 'Oleaut32::SysFreeString(p r3)'
        System::Free $4
        System::Free $5
        ${IPropertyStore::Commit} $2 ""
        ${IUnknown::Release} $2 ""
        ${IPersistFile::Save} $1 '("${shortcut}",1)'
      ${EndIf}
      ${IUnknown::Release} $1 ""
    ${EndIf}
    ${IUnknown::Release} $0 ""
  ${EndIf}
!macroend

!macro NYXS_VIDEO_SHORTCUT video
  CreateShortcut "${video}" "$INSTDIR\${MAINBINARYNAME}.exe" "--video" "$INSTDIR\${NYXS_VIDEO_ICON}" 0
  !insertmacro NYXS_SET_LNK_AUMID "${video}" "${NYXS_VIDEO_AUMID}"
!macroend

; Makes Nyxs Video's shortcut only where Nyxs' own one of this install is: that follows every
; choice the installer made for Nyxs (desktop checkbox, /NS, silent or passive).
!macro NYXS_VIDEO_SHORTCUT_BESIDE nyxs video
  !insertmacro IsShortcutTarget "${nyxs}" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $ShortcutTargetMatches
  ${If} $ShortcutTargetMatches = 1
    !insertmacro NYXS_VIDEO_SHORTCUT "${video}"
  ${EndIf}
!macroend

!macro NYXS_VIDEO_START_MENU_SHORTCUT
  !if "${STARTMENUFOLDER}" != ""
    !insertmacro NYXS_VIDEO_SHORTCUT_BESIDE "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$SMPROGRAMS\$AppStartMenuFolder\${NYXS_VIDEO_NAME}.lnk"
  !else
    !insertmacro NYXS_VIDEO_SHORTCUT_BESIDE "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$SMPROGRAMS\${NYXS_VIDEO_NAME}.lnk"
  !endif
!macroend

!macro NYXS_VIDEO_DESKTOP_SHORTCUT
  !insertmacro NYXS_VIDEO_SHORTCUT_BESIDE "$DESKTOP\${PRODUCTNAME}.lnk" "$DESKTOP\${NYXS_VIDEO_NAME}.lnk"
!macroend

; As Tauri removes Nyxs' shortcuts: only one that starts this install.
!macro NYXS_REMOVE_SHORTCUT shortcut
  !insertmacro IsShortcutTarget "${shortcut}" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $ShortcutTargetMatches
  ${If} $ShortcutTargetMatches = 1
    !insertmacro UnpinShortcut "${shortcut}"
    Delete "${shortcut}"
  ${EndIf}
!macroend

; Leaves only the shortcuts of the apps chosen. After making them: Nyxs Video's go where Nyxs' are,
; and Tauri always makes those.
!macro NYXS_REMOVE_UNWANTED name
  !if "${STARTMENUFOLDER}" != ""
    !insertmacro NYXS_REMOVE_SHORTCUT "$SMPROGRAMS\$AppStartMenuFolder\${name}.lnk"
  !else
    !insertmacro NYXS_REMOVE_SHORTCUT "$SMPROGRAMS\${name}.lnk"
  !endif
  !insertmacro NYXS_REMOVE_SHORTCUT "$DESKTOP\${name}.lnk"
!macroend

!macro NYXS_KEEP_ONLY_WANTED
  ${If} $NyxsVideoWanted == "0"
    !insertmacro NYXS_REMOVE_UNWANTED "${NYXS_VIDEO_NAME}"
  ${EndIf}
  ${If} $NyxsCodeWanted == "0"
    !insertmacro NYXS_REMOVE_UNWANTED "${PRODUCTNAME}"
  ${EndIf}
!macroend

; The updater starts this installer and only then ends Nyxs, so the installer can get here while
; Nyxs is still closing. Tauri's check for a running app comes right after this hook and gives up
; at once when Windows won't let it close that process ("Insufficient permissions to close
; Nyxs"); the user had to cancel and update again. Waits until no process uses the executable and
; it can be written, up to 10 s: past that, Tauri's check decides as before.
;
; Tauri's check finds the app with the Restart Manager, which can't always name what holds the
; file (an antivirus, a drive it can't look into). Then the check passes and the copy fails with
; "Error opening file for writing ...\app.exe" (a user's update from 0.9.14, installed in F:\).
; Windows lets a running program's file be renamed, though: when the file still can't be written
; and the Restart Manager names nobody, it is moved aside as app.exe.old<n>, so the new one can be
; copied. Whatever still runs keeps using the old file; the next install deletes it.
!macro NYXS_WAIT_FOR_EXIT exe
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  ; Left by an earlier update; any still in use stays until the next one.
  Delete "${exe}.old*"
  ${If} ${FileExists} "${exe}"
    ${For} $4 1 50
      ; $5: the file is in use; $6: the Restart Manager names who uses it.
      StrCpy $5 0
      StrCpy $6 0
      ClearErrors
      FileOpen $0 "${exe}" a
      ${If} ${Errors}
        StrCpy $5 1
      ${Else}
        FileClose $0
      ${EndIf}
      !insertmacro RestartManager_StartSession $1
      ${If} $1 != ""
        !insertmacro RestartManager_RegisterFile $1 "${exe}"
        ${If} $0 = 0
          System::Call 'RSTRTMGR::RmGetList(i r1, *i .r2, *i 0, p 0, *i .r3) i .r0'
          ; 234 is ERROR_MORE_DATA: some process still uses it.
          ${If} $0 = 234
            StrCpy $5 1
            StrCpy $6 1
          ${EndIf}
        ${EndIf}
        !insertmacro RestartManager_EndSession $1
      ${EndIf}
      ${If} $5 = 0
        ${ExitFor}
      ${EndIf}
      Sleep 200
    ${Next}
    ; When the Restart Manager names the process, Tauri's check right after closes it.
    ${If} $5 = 1
    ${AndIf} $6 = 0
      ${For} $4 1 9
        ${IfNot} ${FileExists} "${exe}.old$4"
          ClearErrors
          Rename "${exe}" "${exe}.old$4"
          ${IfNot} ${Errors}
            ${ExitFor}
          ${EndIf}
        ${EndIf}
      ${Next}
    ${EndIf}
    ClearErrors
  ${EndIf}
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

; The installer finds the previous install's folder under Software\<publisher>\Nyxs. Up to 0.8.56
; the publisher was "destinopositivo": an update that finds nothing under the new name would put
; a second copy in the default folder when the user had picked another one. This runs after the
; folder is chosen and before any file is copied, so pointing $INSTDIR back keeps the update in
; place. Only in update mode: a manual install keeps the folder the user picked on the page.
!macro NSIS_HOOK_PREINSTALL
  ; Without a window nothing has read it yet.
  ${If} ${Silent}
    !insertmacro NYXS_READ_APPS
  ${EndIf}
  ${If} $UpdateMode = 1
    Push $0
    ReadRegStr $0 SHCTX "Software\Nyxs Code\Nyxs" ""
    ${If} $0 == ""
      ReadRegStr $0 SHCTX "Software\destinopositivo\Nyxs" ""
      ${If} $0 != ""
      ${AndIf} ${FileExists} "$0\*.*"
        StrCpy $INSTDIR $0
        SetOutPath $INSTDIR
      ${EndIf}
    ${EndIf}
    Pop $0
    !insertmacro NYXS_WAIT_FOR_EXIT "$INSTDIR\${MAINBINARYNAME}.exe"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  File /a "/oname=$INSTDIR\${NYXS_VIDEO_ICON}" "${NYXS_HOOKS_DIR}\..\icons\video\icon.ico"
  Push $R0
  ReadRegStr $R0 SHCTX "${MANUPRODUCTKEY}" "${NYXS_VIDEO_DONE}"
  ${If} $UpdateMode <> 1
  ${OrIf} $R0 == ""
    !insertmacro NYXS_VIDEO_START_MENU_SHORTCUT
    ; By now Tauri has made Nyxs' desktop shortcut only when silent or passive; with the finish
    ; page, its checkbox makes both (NSIS_HOOK_PREFINISHPAGE). An update keeps the one it had.
    ${If} $UpdateMode = 1
    ${OrIf} $PassiveMode = 1
    ${OrIf} ${Silent}
      !insertmacro NYXS_VIDEO_DESKTOP_SHORTCUT
    ${EndIf}
    WriteRegStr SHCTX "${MANUPRODUCTKEY}" "${NYXS_VIDEO_DONE}" "1"
  ${EndIf}
  ${If} $UpdateMode <> 1
    !insertmacro NYXS_KEEP_ONLY_WANTED
    StrCpy $R0 "both"
    ${If} $NyxsVideoWanted == "0"
      StrCpy $R0 "code"
    ${ElseIf} $NyxsCodeWanted == "0"
      StrCpy $R0 "video"
      ; "Run on startup" opens Nyxs Code.
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
    ${EndIf}
    WriteRegStr SHCTX "${MANUPRODUCTKEY}" "${NYXS_APPS}" "$R0"
  ${EndIf}
  Call NyxsNameOpened
  Pop $R0
!macroend

; The finish page's "desktop shortcut" checkbox makes those of the apps chosen, and "Open" opens
; Nyxs Code, or Nyxs Video when it's the only one.
!macro NSIS_HOOK_PREFINISHPAGE
  Function NyxsCreateDesktopShortcuts
    ; Without Nyxs Code, its shortcut isn't made and deleted again: it would flash on the desktop.
    ${If} $NyxsCodeWanted == "0"
      ${If} $NoShortcutMode <> 1
        !insertmacro NYXS_VIDEO_SHORTCUT "$DESKTOP\${NYXS_VIDEO_NAME}.lnk"
      ${EndIf}
      Return
    ${EndIf}
    Call CreateOrUpdateDesktopShortcut
    ${If} $UpdateMode <> 1
    ${AndIf} $NyxsVideoWanted != "0"
      !insertmacro NYXS_VIDEO_DESKTOP_SHORTCUT
    ${EndIf}
  FunctionEnd
  !undef MUI_FINISHPAGE_SHOWREADME_FUNCTION
  !define MUI_FINISHPAGE_SHOWREADME_FUNCTION NyxsCreateDesktopShortcuts
  !undef MUI_FINISHPAGE_RUN_FUNCTION
  !define MUI_FINISHPAGE_RUN_FUNCTION NyxsOpenChosen
  !define MUI_FINISHPAGE_RUN_TEXT "$(nyxsOpen)"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$INSTDIR\${NYXS_VIDEO_ICON}"
  ; Moved aside by an update while something held it (NYXS_WAIT_FOR_EXIT).
  Delete "$INSTDIR\${MAINBINARYNAME}.exe.old*"
  ; Tauri tried to remove the folder before this hook, while the icon was still in it.
  RMDir "$INSTDIR"
  ; An update keeps the shortcuts, as Tauri keeps Nyxs'.
  ${If} $UpdateMode <> 1
    !insertmacro MUI_STARTMENU_GETFOLDER Application $AppStartMenuFolder
    ${If} $AppStartMenuFolder != ""
      !insertmacro NYXS_REMOVE_SHORTCUT "$SMPROGRAMS\$AppStartMenuFolder\${NYXS_VIDEO_NAME}.lnk"
      ; Tauri left it while Nyxs Video's shortcut was still in it.
      RMDir "$SMPROGRAMS\$AppStartMenuFolder"
    ${EndIf}
    !insertmacro NYXS_REMOVE_SHORTCUT "$SMPROGRAMS\${NYXS_VIDEO_NAME}.lnk"
    !insertmacro NYXS_REMOVE_SHORTCUT "$DESKTOP\${NYXS_VIDEO_NAME}.lnk"
    DeleteRegValue SHCTX "${MANUPRODUCTKEY}" "${NYXS_VIDEO_DONE}"
    DeleteRegValue SHCTX "${MANUPRODUCTKEY}" "${NYXS_APPS}"
  ${EndIf}
!macroend
