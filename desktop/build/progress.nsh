; What the installer is doing, in plain words. The electron-builder template turns its own messages off (SetDetailsPrint
; none), so without this the window shows only a bar that can stand still for minutes.
!include "LogicLib.nsh"

!ifndef BUILD_UNINSTALLER
Var afFinish
!define MUI_FINISHPAGE_TITLE "AssetFlow is installed"
!define MUI_FINISHPAGE_TEXT "$afFinish"
!define MUI_FINISHPAGE_RUN_TEXT "&Open AssetFlow now"

!macro stage TEXT
  SetDetailsPrint both
  DetailPrint "${TEXT}"
  SetDetailsPrint none
!macroend

; Goes right before the installing page.
!macro progressPage
  !define MUI_PAGE_HEADER_TEXT "Installing AssetFlow"
  !define MUI_PAGE_HEADER_SUBTEXT "Keep this window open. The bar can pause while files are copied."
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW afProgressShow
  ; The section has not started here, so the first line is written straight to the page.
  Function afProgressShow
    FindWindow $R8 "#32770" "" $HWNDPARENT
    GetDlgItem $R8 $R8 1006
    SendMessage $R8 ${WM_SETTEXT} 0 "STR:Step 1 of 3: Copying the programs. This is the longest step and can take several minutes."
  FunctionEnd
!macroend

!macro progressInit
  StrCpy $afFinish "Choose Finish to open AssetFlow. If this was an update, your records were kept."
!macroend

; The template calls this once the programs are in place.
!macro customFiles_x64
  !insertmacro stage "Step 2 of 3: Programs copied. Adding shortcuts."
!macroend

!macro progressFinishing
  !insertmacro stage "Step 3 of 3: Finishing."
!macroend
!endif
