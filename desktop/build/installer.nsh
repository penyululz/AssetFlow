; Additions to the Asset Management installer.
;
; The installer puts the programs on the computer and nothing else. Whether this computer becomes a HOST is
; chosen afterwards in the launcher, because most computers that install this are not the host.
;
; On a computer that already IS a host, an update has to stop the host's services before their programs can
; be replaced. The rules followed here:
;  - nothing is done while the installer is merely open: a person can look and cancel;
;  - everything needed to stop the services is in THIS installer (Windows' own service commands); nothing is
;    asked of the older version that is being replaced;
;  - the services are stopped in order and confirmed stopped BEFORE the general "is the application running"
;    check, which closes any program found under the installation folder;
;  - the host's maintenance lock is taken first and handed on to the set-up step, so a backup or restore and
;    an update never overlap;
;  - which services were running is remembered, and only those are started again;
;  - every step's result is checked, and a failure ends the installation as a failure.

!macro customHeader
  ; Declarations the builder leaves out when customCheckAppRunning is defined, and this script's own.
  !include "getProcessInfo.nsh"
  Var pid
  Var AmWasRunning
  Var AmLockToken
!macroend

; Stops the three services in order and confirms each has stopped. Pushes "0" on success.
; On success $AmWasRunning holds the names of those that were running, separated by commas.
!macro AmStopServicesChecked
  nsExec::ExecToStack `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$ErrorActionPreference='Stop'; $$was=@(); foreach($$n in 'AssetManagementGateway','AssetManagementApp','AssetManagementDatabase'){ $$s=Get-Service -Name $$n -ErrorAction SilentlyContinue; if($$s){ if($$s.Status -eq 'Running'){ $$was+=$$n }; if($$s.Status -ne 'Stopped'){ Stop-Service -Name $$n -Force; $$s.WaitForStatus('Stopped',[TimeSpan]::FromSeconds(90)) } } }; [Console]::Out.Write(($$was -join ','))"`
  Pop $0
  Pop $1
  StrCmp $0 "0" 0 +2
    StrCpy $AmWasRunning $1
  Push $0
!macroend

; Starts again the services named in $AmWasRunning. For a failure before any program was replaced.
!macro AmRestartWasRunning
  StrCmp $AmWasRunning "" amNothingToRestart
    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "foreach($$n in '$AmWasRunning'.Split(',')){ if($$n){ Start-Service -Name $$n -ErrorAction SilentlyContinue } }"`
    Pop $5
  amNothingToRestart:
!macroend

!macro customCheckAppRunning
  !insertmacro IS_POWERSHELL_AVAILABLE
  StrCpy $AmWasRunning ""
  StrCpy $AmLockToken ""
  SetShellVarContext all
  UserInfo::GetAccountType
  Pop $2
  ; Service work needs administrator rights. Without them (an early, unelevated pass) nothing is attempted here.
  StrCmp $2 "Admin" 0 amServicesDone
  IfFileExists "$APPDATA\AssetManagement\config\host.json" 0 amServicesDone
    !ifndef BUILD_UNINSTALLER
      ; A backup, a restore or a set-up is running: the update does not start, and nothing has been changed.
      IfFileExists "$APPDATA\AssetManagement\secrets\maintenance.lock" 0 amLockFree
        MessageBox MB_ICONSTOP|MB_OK "A backup, a restore or a set-up is running on this host, so it was not updated and nothing was changed. Wait for it to finish and run this installer again. (If you are sure none is running, delete C:\ProgramData\AssetManagement\secrets\maintenance.lock first.)"
        SetErrorLevel 1
        Abort
      amLockFree:
      ; The lock is taken for the whole update and handed to the set-up step by its token.
      System::Call 'kernel32::GetTickCount()i.r3'
      StrCpy $AmLockToken "installer-$3"
      FileOpen $4 "$APPDATA\AssetManagement\secrets\maintenance.lock" w
      FileWrite $4 '{"what":"an update by the installer","token":"$AmLockToken"}'
      FileClose $4
    !endif
    DetailPrint "Stopping this host's services."
    !insertmacro AmStopServicesChecked
    Pop $0
    StrCmp $0 "0" amServicesDone
      ; Nothing has been replaced yet: put back what was running, give up the lock, and stop.
      !insertmacro AmRestartWasRunning
      !ifndef BUILD_UNINSTALLER
        Delete "$APPDATA\AssetManagement\secrets\maintenance.lock"
      !endif
      MessageBox MB_ICONSTOP|MB_OK "The Asset Management services on this computer could not be stopped, so nothing was changed. Stop them in Services and try again."
      SetErrorLevel 1
      Abort
  amServicesDone:
  ; Only now the general check, which closes programs found under the installation folder: the services' own
  ; programs live there, and by this point they have been shut down properly.
  !insertmacro _CHECK_APP_RUNNING
!macroend

!macro customInstall
  SetShellVarContext all
  IfFileExists "$APPDATA\AssetManagement\config\host.json" 0 amNotAHost
    DetailPrint "This computer is a host: bringing it up to date."
    nsExec::ExecToLog '"$INSTDIR\resources\app\runtime\node\node.exe" "$INSTDIR\resources\app\host\cli.mjs" install --lock-token "$AmLockToken" --was-running "$AmWasRunning"'
    Pop $0
    StrCmp $0 "0" amNotAHost
      MessageBox MB_ICONSTOP|MB_OK "The programs were replaced, but this host could NOT be brought up to date. Its services may be stopped and its database may have been partly updated. Open Asset Management and choose 'Repair or update the host's services'. The details are in C:\ProgramData\AssetManagement\logs."
      SetErrorLevel 1
      Abort
  amNotAHost:
!macroend

!macro customUnInstall
  ; Removes the services and firewall rules if this computer is a host. Its records, in ProgramData, are kept.
  SetShellVarContext all
  IfFileExists "$APPDATA\AssetManagement\config\host.json" 0 amNotAHostUn
    nsExec::ExecToLog '"$INSTDIR\resources\app\runtime\node\node.exe" "$INSTDIR\resources\app\host\cli.mjs" uninstall'
    Pop $0
    StrCmp $0 "0" amNotAHostUn
      MessageBox MB_ICONSTOP|MB_OK "The Asset Management services could not be removed, so the programs were left in place. Stop the services in Services and uninstall again."
      SetErrorLevel 1
      Abort
  amNotAHostUn:
!macroend
