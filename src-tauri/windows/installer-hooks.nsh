; Hooks Tauri's NSIS installer runs (bundle.windows.nsis.installerHooks in tauri.conf.json).

; Nyxs Video is this same program started with --video (src-tauri/src/video_window.rs), so one
; installer gives both apps. Its shortcuts carry the AppUserModelID its window sets: without it a
; pinned shortcut and the open window would take two taskbar buttons.
!define NYXS_VIDEO_NAME "Nyxs Video"
!define NYXS_VIDEO_AUMID "com.nyxs.desktop.video"
; video_window.rs looks for it next to the program, for the icon of a window pinned from the taskbar.
!define NYXS_VIDEO_ICON "nyxs-video.ico"
; This file's folder, so the icon is found wherever makensis runs.
!define NYXS_HOOKS_DIR "${__FILEDIR__}"
; Written once the installer has made Nyxs Video's shortcuts. An update makes them only while it's
; missing: the first update that brings Nyxs Video adds them, and one the user deleted stays deleted.
!define NYXS_VIDEO_DONE "NyxsVideoShortcuts"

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

; Makes Nyxs Video's shortcut only where Nyxs' own one of this install is: that follows every
; choice the installer made for Nyxs (desktop checkbox, /NS, silent or passive).
!macro NYXS_VIDEO_SHORTCUT_BESIDE nyxs video
  !insertmacro IsShortcutTarget "${nyxs}" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $ShortcutTargetMatches
  ${If} $ShortcutTargetMatches = 1
    CreateShortcut "${video}" "$INSTDIR\${MAINBINARYNAME}.exe" "--video" "$INSTDIR\${NYXS_VIDEO_ICON}" 0
    !insertmacro NYXS_SET_LNK_AUMID "${video}" "${NYXS_VIDEO_AUMID}"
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
!macro NYXS_VIDEO_REMOVE_SHORTCUT shortcut
  !insertmacro IsShortcutTarget "${shortcut}" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $ShortcutTargetMatches
  ${If} $ShortcutTargetMatches = 1
    !insertmacro UnpinShortcut "${shortcut}"
    Delete "${shortcut}"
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
  Pop $R0
!macroend

; The finish page's "desktop shortcut" checkbox makes Nyxs Video's shortcut too.
!macro NSIS_HOOK_PREFINISHPAGE
  Function NyxsCreateDesktopShortcuts
    Call CreateOrUpdateDesktopShortcut
    ${If} $UpdateMode <> 1
      !insertmacro NYXS_VIDEO_DESKTOP_SHORTCUT
    ${EndIf}
  FunctionEnd
  !undef MUI_FINISHPAGE_SHOWREADME_FUNCTION
  !define MUI_FINISHPAGE_SHOWREADME_FUNCTION NyxsCreateDesktopShortcuts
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
      !insertmacro NYXS_VIDEO_REMOVE_SHORTCUT "$SMPROGRAMS\$AppStartMenuFolder\${NYXS_VIDEO_NAME}.lnk"
      ; Tauri left it while Nyxs Video's shortcut was still in it.
      RMDir "$SMPROGRAMS\$AppStartMenuFolder"
    ${EndIf}
    !insertmacro NYXS_VIDEO_REMOVE_SHORTCUT "$SMPROGRAMS\${NYXS_VIDEO_NAME}.lnk"
    !insertmacro NYXS_VIDEO_REMOVE_SHORTCUT "$DESKTOP\${NYXS_VIDEO_NAME}.lnk"
    DeleteRegValue SHCTX "${MANUPRODUCTKEY}" "${NYXS_VIDEO_DONE}"
  ${EndIf}
!macroend
