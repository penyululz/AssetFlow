; An existing service belongs to a different installation. Never stop or remove it.
!include "${BUILD_RESOURCES_DIR}\records.nsh"
!include "${BUILD_RESOURCES_DIR}\progress.nsh"

!macro customPageAfterChangeDir
  !insertmacro progressPage
!macroend

!macro customInit
  !insertmacro recordsInit
  !insertmacro progressInit
  ReadRegStr $R1 HKLM "SYSTEM\CurrentControlSet\Services\AssetFlowHost" "ImagePath"
  StrCmp $R1 "" af_local_install
  MessageBox MB_ICONSTOP "This computer has a shared workspace. Use its matching installer to update it. Nothing was changed."
  Abort
  af_local_install:
!macroend

!macro customInstall
  !insertmacro progressFinishing
  !insertmacro recordsInstalled
!macroend

!macro customUnInstall
  !insertmacro recordsUninstalled
!macroend
