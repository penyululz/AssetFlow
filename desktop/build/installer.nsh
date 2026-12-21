; An existing service belongs to a different installation. Never stop or remove it.
!macro customInit
  ReadRegStr $R1 HKLM "SYSTEM\CurrentControlSet\Services\AssetFlowHost" "ImagePath"
  StrCmp $R1 "" af_local_install
  MessageBox MB_ICONSTOP "A shared workspace is installed. Use its matching installer to update it."
  Abort
  af_local_install:
!macroend
