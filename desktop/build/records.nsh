; Records and installations. An update passes --updated to the old uninstaller, so only a real uninstall moves records.
!include "FileFunc.nsh"

!ifndef BUILD_UNINSTALLER
Var afFreshInstall
!endif

!macro recordsInit
  ReadRegStr $R1 HKLM "${UNINSTALL_REGISTRY_KEY}" "UninstallString"
  StrCpy $afFreshInstall "$R1"
!macroend

; A first installation leaves a mark. The program then asks about records it finds (previous.mjs).
!macro recordsInstalled
  StrCmp $afFreshInstall "" 0 af_not_fresh
  ${GetTime} "" "L" $R1 $R2 $R3 $R4 $R5 $R6 $R7
  ClearErrors
  FileOpen $R0 "$INSTDIR\resources\app\first-install.txt" w
  IfErrors af_not_fresh
  FileWrite $R0 "$R3$R2$R1-$R5$R6$R7"
  FileClose $R0
  af_not_fresh:
!macroend

; Renames the folder of the person uninstalling. If it cannot, nothing is lost: the next first start asks about it there.
!macro recordsUninstalled
  ${IfNot} ${isUpdated}
    SetShellVarContext current
    IfFileExists "$LOCALAPPDATA\AssetManagement\config\settings.json" 0 af_records_done
    ${GetTime} "" "L" $R1 $R2 $R3 $R4 $R5 $R6 $R7
    CreateDirectory "$LOCALAPPDATA\AssetManagement-previous"
    StrCpy $R0 0
    af_records_try:
    ClearErrors
    Rename "$LOCALAPPDATA\AssetManagement" "$LOCALAPPDATA\AssetManagement-previous\$R3$R2$R1-$R5$R6$R7"
    IfErrors 0 af_records_kept
    ; The database needs a moment to stop after the program closes.
    IntOp $R0 $R0 + 1
    Sleep 1000
    IntCmp $R0 20 0 af_records_try 0
    MessageBox MB_OK|MB_ICONINFORMATION "Your records are still in $LOCALAPPDATA\AssetManagement. If you install AssetFlow again, it asks whether to use them." /SD IDOK
    Goto af_records_done
    af_records_kept:
    MessageBox MB_OK|MB_ICONINFORMATION "Your records were put away in $LOCALAPPDATA\AssetManagement-previous. If you install AssetFlow again, it asks whether to use them." /SD IDOK
    af_records_done:
    ClearErrors
    SetShellVarContext all
  ${EndIf}
!macroend
