; Additions to the Asset Management installer.
;
; The installer puts the programs on the computer and nothing else. Whether this computer becomes a HOST is
; chosen afterwards in the launcher, because most computers that install this are not the host.
;
; If the computer already is a host, an update must stop its services before their programs can be replaced,
; and bring the host up to date and start it again afterwards.

!macro customInit
  nsExec::Exec 'net.exe stop AssetManagementGateway'
  nsExec::Exec 'net.exe stop AssetManagementApp'
  nsExec::Exec 'net.exe stop AssetManagementDatabase'
!macroend

!macro customInstall
  SetShellVarContext all
  IfFileExists "$APPDATA\AssetManagement\config\host.json" 0 notAHost
    DetailPrint "This computer is a host: bringing it up to date and starting it."
    nsExec::ExecToLog '"$INSTDIR\resources\app\runtime\node\node.exe" "$INSTDIR\resources\app\host\cli.mjs" install'
  notAHost:
!macroend

!macro customUnInstall
  ; Removes the services and firewall rules if this computer is a host. Its records, in ProgramData, are kept.
  SetShellVarContext all
  IfFileExists "$APPDATA\AssetManagement\config\host.json" 0 notAHostUn
    nsExec::ExecToLog '"$INSTDIR\resources\app\runtime\node\node.exe" "$INSTDIR\resources\app\host\cli.mjs" uninstall'
  notAHostUn:
!macroend
