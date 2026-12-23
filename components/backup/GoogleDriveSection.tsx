"use client";

import {follow,type BackupMark} from "@/lib/domain/backup-progress";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, post, read } from "@/lib/client/api";
import { formatDateTime } from "@/lib/client/format";
import type { GoogleStatus } from "@/lib/server/backup/google-link";
import {LocalProtection} from "./LocalProtection";
import {DriveOptions} from "./DriveOptions";
import type {BackupPage} from "./BackupFrame";
import {DriveChange} from "./DriveChange";
import {DriveUpload} from "./DriveUpload";
import {DriveStatus} from "./DriveStatus";
import {DriveSetup} from "./DriveSetup";
import {BackupHistory,type BackupReply} from "./BackupHistory";

type Issue = { path: string; message: string };

const marks=(status:GoogleStatus|null|undefined):BackupMark=>({lastAt:status?.backups.lastLocalAt,failedAt:status?.backups.lastErrorAt});

/**
 * Settings → Google Drive: this computer's link to one Google account, and its automatic backups.
 * Each computer links its own account, so each person's backups go to their own Drive (owner, 14 Dec 2026).
 */
export function GoogleDriveSection({centre,copyId}:{centre?:BackupPage|"protection";copyId?:string|null}) {
  const [status, setStatus] = useState<GoogleStatus | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const sequence=useRef(0);
  // What was known when a backup was asked for, so the page can say when it has ended.
  const [asked,ask]=useState<{before:BackupMark}>();
  const pending=useRef(false);

  const load = useCallback(async () => {
    if(pending.current)return;
    const id=++sequence.current;
    try {
      const result=await read<GoogleStatus>("/api/google",{background:true});
      if(sequence.current===id){setStatus(result);setLoadFailed(false);}
    } catch {
      if(sequence.current===id)setLoadFailed(true);
    }
  }, []);
  useEffect(() => void load(), [load]);
  // While a sign-in is in progress in the browser, look every two seconds for its outcome.
  const waiting = status?.signIn?.outcome === "waiting";
  const progress=asked&&follow(asked.before,marks(status));
  const quick=waiting||progress==="running"||(centre==="upload"&&status?.copies.some(c=>c.working));
  useEffect(() => {
    const timer = setInterval(() => {if(!document.hidden) void load();},quick?2000:30000);
    return () => clearInterval(timer);
  }, [quick, load]);

  const act = async (body: Record<string, unknown>, done?: (result: BackupReply) => void) => {
    if(pending.current)return;
    pending.current=true;
    sequence.current++;
    setBusy(true);
    setIssues([]);
    setProblem(null);
    try {
      const result = await post<{ status: GoogleStatus; url?: string }>("/api/google", body);
      setStatus(result.status);
      setLoadFailed(false);
      if(body.action==="backupNow")ask({before:marks(status)});
      done?.(result);
    } catch (failure) {
      if (failure instanceof ApiError && failure.issues.length) setIssues(failure.issues);
      else setProblem(failure instanceof Error ? failure.message : "That did not work. Try again.");
    } finally {
      pending.current=false;
      setBusy(false);
    }
  };

  if (!status)
    return (
      <section className="card stack" aria-labelledby="settings-google">
        <h2 id="settings-google">Google Drive backups</h2>
        <p className={loadFailed ? "error-text" : "muted"}>{loadFailed ? "The Google Drive settings could not be loaded. Reload the page to try again." : "Loading…"}</p>
      </section>
    );

  const backups = status.backups;
  const feedback=<>
    {loadFailed&&<p role="alert">Could not refresh backup status. Check your connection.</p>}
    {issues.map((issue,i)=><p key={i} role="alert">{issue.message}</p>)}
    {problem&&<p role="alert">{problem}</p>}
    {progress==="running"&&<p role="status">Backup requested. It starts within a minute, and this page says when it is done.</p>}
    {progress==="done"&&<p role="status">Backup finished. Saved {formatDateTime(backups.lastLocalAt!)}.</p>}
    {progress==="failed"&&<p role="alert">The backup did not finish. Check free space and backup storage, then try again.</p>}
  </>;
  if(centre==="protection")return <LocalProtection data={status} busy={busy} act={act} feedback={feedback}/>;
  if(centre==="drive"&&!status.linked&&!status.needsRelink)return <DriveSetup status={status} busy={busy} refresh={load} act={act} feedback={feedback}/>;
  if(centre==="change")return <DriveChange data={status} busy={busy} feedback={feedback} refresh={load} act={act}/>;
  if(centre==="upload")return <DriveUpload key={copyId} data={status} copyId={copyId} busy={busy} refresh={load} act={act} feedback={feedback}/>;
  if(centre==="options")return <DriveOptions data={status} busy={busy} act={act} feedback={feedback}/>;
  if(centre)return <DriveStatus data={status} page={centre} copyId={copyId} busy={busy} act={act} feedback={feedback}/>;
  const active=!status.linked&&(waiting||status.signIn?.outcome==="review");
  return (
    <section className="card stack" aria-labelledby="settings-google" data-testid="settings-google">
      <h2 id="settings-google">Google Drive backups</h2>
      <p className="muted">
        {status.automatic
          ? `AssetFlow keeps ${status.kept} automatic copies on this computer. Backups run at ${status.policy.time ?? "08:00"} (${status.policy.zone ?? "Asia/Kuala_Lumpur"}) on the selected days while AssetFlow is open.`
          : "Automatic backups are made by the installed desktop program. You can still link an account here."}
      </p>
      <dl className="facts">
        <div>
          <dt>Last automatic backup</dt>
          <dd>{backups.lastLocalAt ? formatDateTime(backups.lastLocalAt) : "None yet"}</dd>
        </div>
        <div>
          <dt>Last copy in Google Drive</dt>
          <dd>{backups.lastUploadAt ? `${formatDateTime(backups.lastUploadAt)} (${backups.lastUploadEmail ?? "linked account"})` : "None yet"}</dd>
        </div>
      </dl>
      {backups.lastError && (
        <p className="error-text" role="status">
          The last try did not work{backups.lastErrorAt ? ` (${formatDateTime(backups.lastErrorAt)})` : ""}: {backups.lastError}
          {backups.uploadPending ? " Open backup history to check the next retry." : ""}
        </p>
      )}

      {!active&&<BackupHistory data={status} busy={busy} act={act}/>}
      {status.needsRelink ? <div className="stack">
        <p role="alert">This Windows account cannot open the previous link. Reconnect to keep sending backups.</p>
        <button type="button" className="button" disabled={busy} onClick={()=>void act({action:"unlink",linkedAt:status.unavailableSince})}>Forget unavailable link</button>
      </div> : status.linked ? <div className="stack">
        <p>Linked to <strong>{status.linked.email}</strong> since {formatDateTime(status.linked.linkedAt)}. Encrypted copies go to <strong>{status.folder}</strong>. Keep the newest {status.policy.driveKeep} automatic Drive copies.</p>
        <p className="hint">To open a copy from Drive, download it, then use File → Unlock a Drive backup… and type the backup password.</p>
      </div> : <div className="stack">
        <h3>{active?"Connection pending":"Local backups only"}</h3>
        <p>Drive is optional. You can keep backups on this computer without connecting a Google account.</p>
        <div className="actions"><a className="button" href="/settings?backups=drive">{active?"Continue setup":"Set up Google Drive"}</a></div>
      </div>}
      {feedback}
    </section>
  );
}
