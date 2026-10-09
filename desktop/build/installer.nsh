; Additions to the Asset Management installer.
;
; The installer puts the programs on the computer and nothing else. Whether this computer becomes a HOST is
; chosen afterwards in the launcher, because most computers that install this are not the host.
;
; On a computer that already IS a host, an update has to stop the host's services before their programs can
; be replaced, and a removal has to stop and remove them. Both are done by ONE owner, in one order:
;
;   1. the host's maintenance lock is created (never written over: if one is there, nothing is done at all);
;      which services were running is recorded in it before anything is stopped;
;   2. the services are stopped, and confirmed stopped;
;   3. the launcher's window is closed. Nothing else is closed: the general "close every program found in
;      the installation folder" routine is not used, because the services' own programs live there;
;   4. the programs are replaced (update) or the services are removed (removal);
;   5. the host is brought up to date and the services that were running are started again (update);
;   6. the owner removes its lock. Nothing it started on the way removes it.
;
; The programs started on the way (the older version's uninstaller, the host's set-up) are told the lock's
; token through the environment variable AM_LOCK_TOKEN. They check it; they do not take or remove the lock.
; A failure before the programs are replaced puts back what was running. A failure after that cannot be
; undone here and says so. All of the work is in update-coordinator.ps1, which the tests run directly.
;
; Nothing is done while the installer is merely open: a person can look and cancel.

!macro customHeader
  Var AmWasRunning ; the services that were running before this began, separated by commas
  Var AmLockToken  ; the token of the lock this installer or uninstaller holds, or of the update it is part of
  Var AmOwned      ; "update", "removal", "part" (the older version's uninstaller inside an update) or ""

  ; However the installer or uninstaller ends (finished, failed, cancelled, closed), a lock it still holds
  ; is dealt with by the same step: see AmFinalizeOwnedOperation. A run that is killed, or ends silently,
  ; never gets here; the next run finds its lock and offers to continue (see AmOwnAndStop).
  !ifdef BUILD_UNINSTALLER
    Function un.onUninstFailed
      !insertmacro AmFinalizeOwnedOperation
    FunctionEnd
    Function un.onGUIEnd
      !insertmacro AmFinalizeOwnedOperation
    FunctionEnd
  !else
    Function .onInstFailed
      !insertmacro AmFinalizeOwnedOperation
    FunctionEnd
    Function .onGUIEnd
      !insertmacro AmFinalizeOwnedOperation
    FunctionEnd
  !endif
!macroend

; The one way an unfinished owned operation is ended. Before any program was touched, what was running is
; started again. After that nothing is started (the programs may be a mixture): what should run is written
; down for the next run of the installer, or for Repair. Either way the lock is given up.
!macro AmFinalizeOwnedOperation
  ${If} $AmLockToken != ""
  ${AndIf} $AmOwned != "part"
    !insertmacro AmRecover
    MessageBox MB_ICONEXCLAMATION|MB_OK "Asset Management did not finish its work on this host.$\r$\n$\r$\n$2" /SD IDOK
  ${EndIf}
!macroend

; Runs one step of update-coordinator.ps1. Leaves its exit code on the stack, and under it what it printed.
!macro AmRun VERB MORE
  InitPluginsDir
  File "/oname=$PLUGINSDIR\update-coordinator.ps1" "${BUILD_RESOURCES_DIR}\update-coordinator.ps1"
  nsExec::ExecToStack `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\update-coordinator.ps1" -Do ${VERB} -DataDir "$APPDATA\AssetManagement" ${MORE}`
!macroend

; Creates the lock (with a new token) and stops the services. Pushes "0" when both are done.
; On any failure nothing is left changed: what was stopped is started again and the lock is given up.
!macro AmOwnAndStop WHAT
  System::Call 'ole32::CoCreateGuid(g .r3)'
  StrCpy $AmLockToken "$3"
  System::Call 'kernel32::SetEnvironmentVariable(t "AM_LOCK_TOKEN", t "$AmLockToken")'
  System::Call 'kernel32::GetCurrentProcessId()i.r4'
  !insertmacro AmRun acquire `-What "${WHAT}" -OwnerPid $4`
  Pop $0
  Pop $1
  ${If} $0 != "0"
    StrCpy $AmLockToken ""
    System::Call 'kernel32::SetEnvironmentVariable(t "AM_LOCK_TOKEN", p 0)'
    ${If} $0 == "9"
      ; An installer or uninstaller that is no longer running left its lock. It is not taken over automatically.
      MessageBox MB_ICONSTOP|MB_OK "$1$\r$\n$\r$\nNothing was changed. Make sure no other Asset Management installer is open, then delete C:\ProgramData\AssetManagement\secrets\maintenance.lock and run this installer again." /SD IDOK
    ${ElseIf} $0 == "2"
      MessageBox MB_ICONSTOP|MB_OK "$1$\r$\n$\r$\nNothing was changed. Wait for it to finish and try again. (If you are sure nothing is running, delete C:\ProgramData\AssetManagement\secrets\maintenance.lock first.)" /SD IDOK
    ${Else}
      MessageBox MB_ICONSTOP|MB_OK "This host could not be prepared, so nothing was changed.$\r$\n$\r$\n$1" /SD IDOK
    ${EndIf}
    Push "1"
  ${Else}
    StrCpy $AmWasRunning "$1"
    DetailPrint "Stopping this host's services."
    !insertmacro AmRun stop ""
    Pop $0
    Pop $1
    ${If} $0 != "0"
      !insertmacro AmRecover
      MessageBox MB_ICONSTOP|MB_OK "The Asset Management services on this computer could not be stopped.$\r$\n$\r$\n$1$\r$\n$\r$\n$2" /SD IDOK
      Push "1"
    ${Else}
      Push "0"
    ${EndIf}
  ${EndIf}
!macroend

; Starts again what was running and gives up the lock. Leaves in $2 a sentence saying how that went.
!macro AmRecover
  !insertmacro AmRun recover ""
  Pop $2
  Pop $3
  ${If} $2 == "0"
    StrCpy $2 "The services that were running have been started again. Nothing else was changed."
  ${Else}
    StrCpy $2 "$3"
  ${EndIf}
  StrCpy $AmLockToken ""
  System::Call 'kernel32::SetEnvironmentVariable(t "AM_LOCK_TOKEN", p 0)'
  System::Call 'kernel32::SetEnvironmentVariable(t "AM_UPDATE_PHASE", p 0)'
!macroend

; Gives up the lock without starting anything. Leaves "0" in $5 if it has gone (or there was none to give up).
!macro AmRelease
  StrCpy $5 "0"
  ${If} $AmLockToken != ""
    !insertmacro AmRun release ""
    Pop $5
    Pop $3
    ${If} $5 != "0"
      ; Said, not swallowed: a lock left behind would refuse every later backup and update.
      MessageBox MB_ICONEXCLAMATION|MB_OK "The work is done, but this host's maintenance lock could not be removed, and backups and updates will be refused until it is.$\r$\n$\r$\n$3$\r$\n$\r$\nDelete C:\ProgramData\AssetManagement\secrets\maintenance.lock (lock token $AmLockToken)." /SD IDOK
      SetErrorLevel 1
    ${EndIf}
    StrCpy $AmLockToken ""
    System::Call 'kernel32::SetEnvironmentVariable(t "AM_LOCK_TOKEN", p 0)'
    System::Call 'kernel32::SetEnvironmentVariable(t "AM_UPDATE_PHASE", p 0)'
  ${EndIf}
!macroend

; Replaces the builder's "is the application running" step, in the installer and in the uninstaller.
!macro customCheckAppRunning
  StrCpy $AmWasRunning ""
  StrCpy $AmLockToken ""
  StrCpy $AmOwned ""
  SetShellVarContext all
  ${If} ${FileExists} "$APPDATA\AssetManagement\config\host.json"
    UserInfo::GetAccountType
    Pop $2
    ${If} $2 != "Admin"
      MessageBox MB_ICONSTOP|MB_OK "This computer is an Asset Management host, so this needs an administrator. Nothing was changed." /SD IDOK
      SetErrorLevel 1
      Quit
    ${EndIf}
    !ifdef BUILD_UNINSTALLER
      ReadEnvStr $AmLockToken "AM_LOCK_TOKEN"
      ${If} ${isUpdated}
      ${AndIf} $AmLockToken != ""
        ; Run by an installer that is updating this host: it holds the lock and has stopped the services.
        ; That is checked, not assumed, and nothing of the host's is touched here.
        !insertmacro AmRun verify ""
        Pop $0
        Pop $1
        ${If} $0 != "0"
          SetErrorLevel 1
          Quit
        ${EndIf}
        StrCpy $AmOwned "part"
      ${Else}
        !insertmacro AmOwnAndStop "removal of Asset Management"
        Pop $0
        ${If} $0 != "0"
          SetErrorLevel 1
          Quit
        ${EndIf}
        StrCpy $AmOwned "removal"
      ${EndIf}
    !else
      !insertmacro AmOwnAndStop "an update by the installer"
      Pop $0
      ${If} $0 != "0"
        SetErrorLevel 1
        Quit
      ${EndIf}
      StrCpy $AmOwned "update"
    !endif
  ${EndIf}

  !insertmacro AmRun close-launcher `-Launcher "$INSTDIR\${APP_EXECUTABLE_FILENAME}"`
  Pop $0
  Pop $1
  ${If} $0 != "0"
    StrCpy $2 "Nothing was changed."
    ${If} $AmOwned == "update"
    ${OrIf} $AmOwned == "removal"
      !insertmacro AmRecover
    ${EndIf}
    MessageBox MB_ICONSTOP|MB_OK "Close Asset Management and try again.$\r$\n$\r$\n$2" /SD IDOK
    SetErrorLevel 1
    Quit
  ${EndIf}

  !ifndef BUILD_UNINSTALLER
    ${If} $AmOwned == "update"
      ; The version being replaced removes itself next. One made before this arrangement existed does not
      ; know it is part of an update that holds the lock: it would refuse, or take the services away. Its
      ; host program is therefore replaced first with this version's, which is told (AM_UPDATE_PHASE) to
      ; check the lock and the stopped services and change nothing.
      ; Its own host program is kept, and checked, first; if the older version then fails to remove itself,
      ; that copy is put back before anything is started again (see customUnInstallCheck).
      StrCpy $0 "0"
      ${If} ${FileExists} "$INSTDIR\resources\app\host\cli.mjs"
      ${AndIfNot} ${FileExists} "$INSTDIR\resources\app\host\owned-update-1"
        !insertmacro AmRun keep-file `-File "$INSTDIR\resources\app\host\cli.mjs"`
        Pop $0
        Pop $1
      ${EndIf}
      ${If} $0 == "0"
        ; From here on programs are being taken away and replaced: recorded before the first of them is touched.
        !insertmacro AmRun phase "-Phase programs-changing"
        Pop $0
        Pop $1
      ${EndIf}
      ${If} $0 != "0"
        !insertmacro AmRecover
        MessageBox MB_ICONSTOP|MB_OK "The update could not be prepared.$\r$\n$\r$\n$1$\r$\n$\r$\n$2" /SD IDOK
        SetErrorLevel 1
        Quit
      ${EndIf}
      ${If} ${FileExists} "$INSTDIR\resources\app\host\cli.mjs.before-update"
        File "/oname=$INSTDIR\resources\app\host\cli.mjs" "${BUILD_RESOURCES_DIR}\..\..\dist\stage\app\host\cli.mjs"
      ${EndIf}
      System::Call 'kernel32::SetEnvironmentVariable(t "AM_UPDATE_PHASE", t "old-programs")'
    ${EndIf}
  !endif
!macroend

; What the installer does with the older version's uninstaller's answer (in place of the builder's own check).
!macro customUnInstallCheck
  ${If} ${Errors}
    DetailPrint "The older version's uninstaller could not be started; its files are replaced in place."
  ${ElseIf} $R0 != 0
    ; The older version did not remove itself, so its programs are still in place. Its own host program
    ; is put back if it was replaced; only when that is confirmed is the work counted as not yet begun, and
    ; what was running started again. Otherwise nothing is started and the next run of the installer finishes.
    StrCpy $2 ""
    ${If} $AmOwned == "update"
      StrCpy $0 "0"
      ${If} ${FileExists} "$INSTDIR\resources\app\host\cli.mjs.before-update"
        !insertmacro AmRun restore-file `-File "$INSTDIR\resources\app\host\cli.mjs"`
        Pop $0
        Pop $1
      ${EndIf}
      ; Nothing here proves that every program is as it was, so the work is NOT counted as not begun: nothing
      ; is started, what should run is written down, and running the installer again finishes the work.
      !insertmacro AmRecover
    ${EndIf}
    MessageBox MB_ICONSTOP|MB_OK "$(uninstallFailed): $R0$\r$\n$\r$\n$2" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  System::Call 'kernel32::SetEnvironmentVariable(t "AM_UPDATE_PHASE", p 0)'
!macroend

!macro customInstall
  SetShellVarContext all
  ; Says that this version's uninstaller can take part in an update that holds the lock.
  ClearErrors
  FileOpen $4 "$INSTDIR\resources\app\host\owned-update-1" w
  FileWrite $4 "1"
  FileClose $4
  ${If} ${Errors}
    ; Without it the next update treats this version as an older one, which is the more careful way round.
    DetailPrint "Could not write $INSTDIR\resources\app\host\owned-update-1."
    ClearErrors
  ${EndIf}
  ${If} ${FileExists} "$APPDATA\AssetManagement\config\host.json"
    DetailPrint "This computer is a host: bringing it up to date."
    ${If} $AmLockToken != ""
      !insertmacro AmRun phase "-Phase programs-replaced"
      Pop $0
      Pop $1
      ${If} $0 != "0"
        !insertmacro AmRecover
        MessageBox MB_ICONSTOP|MB_OK "The programs were replaced, but how far the update had got could not be recorded, so it went no further.$\r$\n$\r$\n$1$\r$\n$\r$\n$2" /SD IDOK
        SetErrorLevel 1
        Abort
      ${EndIf}
    ${EndIf}
    nsExec::ExecToLog '"$INSTDIR\resources\app\runtime\node\node.exe" "$INSTDIR\resources\app\host\cli.mjs" install --lock-token "$AmLockToken" --was-running "$AmWasRunning"'
    Pop $0
    ${If} $0 == "0"
      !insertmacro AmRelease
      ${If} $5 != "0"
        Abort
      ${EndIf}
    ${Else}
      ; The lock still says which services were meant to run. It is not simply thrown away: that is written
      ; down for Repair first, and only then is the lock given up.
      ${If} $AmLockToken != ""
        !insertmacro AmRecover
      ${Else}
        StrCpy $2 ""
      ${EndIf}
      MessageBox MB_ICONSTOP|MB_OK "The programs were replaced, but this host could NOT be brought up to date. Its services may be stopped and its database may have been partly updated.$\r$\n$\r$\n$2$\r$\n$\r$\nThe details are in C:\ProgramData\AssetManagement\logs." /SD IDOK
      SetErrorLevel 1
      Abort
    ${EndIf}
  ${EndIf}
!macroend

!macro customUnInstall
  ; A removal takes the services and firewall rules away. The records, in ProgramData, are kept.
  ; As part of an update nothing of the host's is touched: only the programs are replaced.
  ${If} $AmOwned == "removal"
    !insertmacro AmRun phase "-Phase removing"
    Pop $0
    Pop $1
    ${If} $0 != "0"
      ; Nothing has been removed yet: what was running is started again, and the removal goes no further.
      !insertmacro AmRecover
      MessageBox MB_ICONSTOP|MB_OK "The removal could not be started, so nothing was removed.$\r$\n$\r$\n$1$\r$\n$\r$\n$2" /SD IDOK
      SetErrorLevel 1
      Abort
    ${EndIf}
    nsExec::ExecToLog '"$INSTDIR\resources\app\runtime\node\node.exe" "$INSTDIR\resources\app\host\cli.mjs" uninstall --lock-token "$AmLockToken"'
    Pop $0
    ${If} $0 != "0"
      !insertmacro AmRelease
      MessageBox MB_ICONSTOP|MB_OK "The Asset Management services could not be removed, so the programs were left in place. The services are stopped. Open Asset Management and choose 'Repair or update the host's services', or try the removal again." /SD IDOK
      SetErrorLevel 1
      Abort
    ${EndIf}
  ${EndIf}
!macroend

; The builder's own removal of the program files, followed by giving up the lock: a removal keeps it until
; the programs have gone.
!macro customRemoveFiles
  ${If} ${isUpdated}
    CreateDirectory "$PLUGINSDIR\old-install"
    Push ""
    Call un.atomicRMDir
    Pop $R0
    ${If} $R0 != 0
      DetailPrint "File is busy, aborting: $R0"
      Push ""
      Call un.restoreFiles
      Pop $R0
      Abort `Can't rename "$INSTDIR" to "$PLUGINSDIR\old-install".`
    ${EndIf}
  ${EndIf}
  SetOutPath $TEMP
  ClearErrors
  RMDir /r $INSTDIR
  ${If} $AmOwned == "removal"
    ${If} ${Errors}
      ; The services have gone but some programs have not: said, and the removal is not counted as done.
      !insertmacro AmRelease
      MessageBox MB_ICONSTOP|MB_OK "This host's services were removed, but some program files in $INSTDIR could not be. Close anything using them and run the removal again." /SD IDOK
      SetErrorLevel 1
      Abort
    ${EndIf}
    !insertmacro AmRelease
    ${If} $5 != "0"
      Abort
    ${EndIf}
  ${EndIf}
!macroend
