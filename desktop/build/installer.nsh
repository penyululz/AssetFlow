; Additions to the Asset Management installer.
;
; The installer puts the programs on the computer and nothing else. Whether this computer becomes a HOST is
; chosen afterwards in the launcher, because most computers that install this are not the host.
;
; Nothing is done to a running host while the installer is merely open: a person can look and cancel.
; Only once the installation has been confirmed and is about to replace files are the host's services
; stopped, and only if they stop is anything replaced. Every step's result is checked.

!macro customCheckAppRunning
  !insertmacro _CHECK_APP_RUNNING
  ; An update of a host: its services hold the programs open, so they are stopped (and confirmed stopped) first.
  IfFileExists "$INSTDIR\resources\app\host\cli.mjs" 0 noHostToStop
    DetailPrint "Stopping this host's services before updating."
    nsExec::ExecToLog '"$INSTDIR\resources\app\runtime\node\node.exe" "$INSTDIR\resources\app\host\cli.mjs" stop-services'
    Pop $0
    StrCmp $0 "0" noHostToStop
      MessageBox MB_ICONSTOP|MB_OK "The Asset Management services on this computer could not be stopped, so nothing was changed. Stop them in Services, then run this installer again."
      Abort
  noHostToStop:
!macroend

!macro customInstall
  SetShellVarContext all
  IfFileExists "$APPDATA\AssetManagement\config\host.json" 0 notAHost
    DetailPrint "This computer is a host: bringing it up to date and starting it."
    nsExec::ExecToLog '"$INSTDIR\resources\app\runtime\node\node.exe" "$INSTDIR\resources\app\host\cli.mjs" install'
    Pop $0
    StrCmp $0 "0" notAHost
      MessageBox MB_ICONSTOP|MB_OK "The programs were updated, but this host could not be brought up to date and started. Your records are untouched. Open Asset Management and choose 'Repair or update the host's services', or look in C:\ProgramData\AssetManagement\logs."
  notAHost:
!macroend

!macro customUnInstall
  ; Removes the services and firewall rules if this computer is a host. Its records, in ProgramData, are kept.
  SetShellVarContext all
  IfFileExists "$APPDATA\AssetManagement\config\host.json" 0 notAHostUn
    nsExec::ExecToLog '"$INSTDIR\resources\app\runtime\node\node.exe" "$INSTDIR\resources\app\host\cli.mjs" uninstall'
    Pop $0
    StrCmp $0 "0" notAHostUn
      MessageBox MB_ICONSTOP|MB_OK "The Asset Management services could not be removed, so the programs were left in place. Stop the services in Services and uninstall again."
      Abort
  notAHostUn:
!macroend
