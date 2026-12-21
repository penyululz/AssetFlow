"use client";

import {backupProblems} from "@/lib/domain/backup-problems";
import {useState,type ReactNode} from "react";
import {formatDateTime} from "@/lib/client/format";
import type {GoogleStatus} from "@/lib/server/backup/google-link";
import {BackupFrame,Facts,overview,historyURL,options,uploadURL} from "./BackupFrame";
import {FlowPanel,FlowRow,Glyph} from "../ui/FlowUI";
import type {BackupReply} from "./BackupHistory";

type Copy=GoogleStatus["copies"][number];
type Props={
  data:GoogleStatus;page:"history"|"overview"|"details"|"drive"|"pause"|"disconnect";copyId?:string|null;
  busy:boolean;feedback:ReactNode;act:(body:Record<string,unknown>,done?:(reply:BackupReply)=>void)=>Promise<void>;
};
const date=(value:string)=>formatDateTime(value);
const size=(bytes:number)=>bytes>=1048576?(bytes/1048576).toLocaleString("en",{maximumFractionDigits:1})+" MB":bytes.toLocaleString()+" bytes";
const details=(copy:Copy)=>"/settings?backups=details&copy="+encodeURIComponent(copy.id);
const labels={verified:"Verified",pending:"Waiting",checking:"Checking",held:"On hold",local:"Local only",failed:"Needs attention"};
const status=(copy:Copy)=>copy.remoteRemoved?"Drive copy removed":labels[copy.state];
export const inQueue=(copy:Copy)=>!copy.localRemoved&&!copy.remoteRemoved&&copy.state!=="verified"&&copy.state!=="local";

export function RestoreHelp(){
  return <details className="af-restore-help">
    <summary className="button">How to test a backup</summary>
    <p>In the desktop app, choose File → Test or restore a backup. For a downloaded .afbackup file, choose Unlock a Drive backup first. Use the password from when this copy was made. Finish test keeps your current records.</p>
  </details>;
}

export function DriveStatus({data,page,copyId,busy,feedback,act}:Props){
  const [notice,say]=useState("");
  const [duration,choose]=useState("day");
  const [opened]=useState(data.linked?.linkedAt);
  const copies=data.copies;
  const queue=copies.filter(inQueue);
  const localFailed=data.backups.lastError===backupProblems.local;
  const local=copies.find(c=>!c.localRemoved);
  const remote=copies.find(c=>c.state==="verified"&&!c.remoteRemoved);
  const selected=copies.find(c=>c.id===copyId);
  const link=(text:string,url:string,primary=false)=><a className={primary?"button primary":"button"} href={url}>{text}</a>;
  const result=<>{feedback}{notice&&<p role="status">{notice}</p>}</>;
  const setup="/settings?backups=drive";
  const warnings=<>
    {data.warnings.map((message,i)=><p role="alert" key={i}>{message}</p>)}
    {data.missed.length>0&&<p>Missed dates · {data.missed.join(", ")}</p>}
    {data.backups.lastError&&<p role="status">{data.backups.lastError}</p>}
  </>;
  if(page==="details"){
    const copy=selected;
    const verified=copy?.state==="verified"&&!copy.remoteRemoved;
    return <BackupFrame title="Backup details" subtitle={copy?date(copy.at):"Backup history"}
      note="Before restoring" tip="A test opens the backup in a separate workspace. It does not replace your current data."
      related={<FlowPanel title="Related actions"><FlowRow icon="archive" title="Choose another copy" href={historyURL}/></FlowPanel>}>
      <section className="af-panel af-drive-content">
        {!copy?<p role="alert">This backup is no longer listed.</p>:<>
          <h2><span className="af-tile"><Glyph name="archive"/></span>{verified?"Verified backup":status(copy)}</h2>
          <Facts rows={[
            ["Local copy",copy.localRemoved?"Removed":"Recorded "+date(copy.at)],
            ["Drive copy",verified&&copy.uploadedAt?"Verified · "+date(copy.uploadedAt):status(copy)],
            ["Size",size(copy.bytes)],["Type",copy.automatic?"Automatic":"Manual or retained"],
            ["Restore test",copy.testedAt?date(copy.testedAt):"No matching test recorded"],
          ]}/>
          {copy.problem&&<p role="status">{copy.problem}</p>}
          {inQueue(copy)&&<>
            <p>{copy.progress}% transferred</p>
            {link("Upload status",uploadURL(copy.id))}
            {copy.retryAt&&<p>Next retry · {date(copy.retryAt)}</p>}
            <div className="actions">
              {data.linked&&<button type="button" className="button primary" disabled={busy} onClick={()=>
                void act({action:"retry",id:copy.id},()=>say("Retry requested for the original destination."))}>Retry upload</button>}
              <button type="button" className="button" disabled={busy} onClick={()=>{
                if(window.confirm("Keep this copy locally and stop its upload?"))
                  void act({action:"keep",id:copy.id},()=>say("Kept on this computer."));
              }}>Keep locally only</button>
            </div>
          </>}
        </>}
        {result}
        <div className="actions">{copy&&(!copy.localRemoved||verified)&&<RestoreHelp/>}{link("Back to history",historyURL)}</div>
      </section>
    </BackupFrame>;
  }
  if(page==="history")return <BackupFrame title="Backup history" subtitle="Compare the copies on this host and in Google Drive."
    note="What does verified mean?" tip="The uploaded file matches its encrypted source. A restore test checks that you can unlock it and recover your records."
    related={<FlowPanel title="Related actions">
      {queue.map(copy=><FlowRow key={copy.id} icon="clock" title={status(copy)} detail={date(copy.at)} href={uploadURL(copy.id)}/>)}
      <FlowRow icon="calendar" title="Schedule and retention" detail="Review backup settings" href={options}/>
    </FlowPanel>}>
    <div className="af-stack">
      <FlowPanel title="Recent backups">
        {!copies.length&&<p>No copies recorded yet.</p>}
        {copies.map(copy=>{
          const verified=copy.state==="verified"&&!copy.remoteRemoved;
          const where=copy.localRemoved?verified?"Drive only":"Local copy removed":verified?"Host and Drive":"Local copy";
          return <FlowRow key={copy.id} href={details(copy)} icon={inQueue(copy)?"warning":"archive"}
            title={date(copy.at)} detail={where+" · "+size(copy.bytes)}
            end={<span className="af-drive-badge" data-ok={verified}>{status(copy)}</span>}/>;
        })}
      </FlowPanel>
      {warnings}{result}
      <div className="actions">{link("Back to overview",overview,true)}<RestoreHelp/></div>
    </div>
  </BackupFrame>;
  const paused=data.policy.pauseUntil==="forever"||Date.parse(data.policy.pauseUntil??"")>Date.now();
  if((page==="disconnect"||page==="pause")&&data.linked&&opened!==data.linked.linkedAt)
    return <BackupFrame title="Backup account changed" subtitle="Review the current destination." related={null}
      note="No changes made" tip="The account changed while this page was open.">
      <section className="af-panel">{link("Back to overview",overview)}</section>
    </BackupFrame>;
  if(page==="disconnect"&&data.linked)return <BackupFrame title="Disconnect Google Drive"
    subtitle="Disconnecting stops new uploads without deleting the copies you already have."
    note="Save your backup password" tip="You still need your original backup password to download and restore an older copy." warning
    related={<FlowPanel title="Related actions"><FlowRow icon="people" title="Change account instead" detail="Choose a different destination" href="/settings?backups=change"/></FlowPanel>}>
    <section className="af-panel af-drive-content">
      <h2><span className="af-tile"><Glyph name="archive"/></span>Disconnect this account?</h2>
      <Facts rows={[["Account",data.linked.email],["Local backups","Stay on"],["Existing Drive files","Keep"],["Pending files","Remain on host"]]}/>
      {result}
      <div className="actions">
        <button type="button" className="button danger" disabled={busy} onClick={()=>void act({action:"unlink",linkedAt:opened},reply=>{
          say(reply.revoked?"Disconnected. Existing copies are kept.":"Disconnected locally. Remove AssetFlow access from the Google account when online.");
        })}>Disconnect account</button>
        {link("Cancel",overview)}
      </div>
    </section>
  </BackupFrame>;
  if(page==="pause"&&data.linked){
    const until=data.policy.pauseUntil;
    const resumeAt=until&&until!=="forever"?date(until):"When resumed manually";
    return <BackupFrame title={paused?"Drive uploads paused":"Pause Google Drive uploads"}
      subtitle={paused?"Local backups continue. Uploads will restart when the pause ends.":"Stop uploads temporarily without interrupting local backups."}
      note={paused&&queue.length?"A local copy is waiting":"While uploads are paused"}
      warning={paused&&!!queue.length}
      tip={paused&&queue.length?"Keep pending files on this host until uploads resume.":"New local backups stay on this host. Existing Drive copies remain available."}
      related={null}>
      <section className="af-panel af-drive-content">
        <h2><span className="af-tile"><Glyph name="archive"/></span>{paused?"Uploads paused":"Pause Drive uploads?"}</h2>
        {paused?<Facts rows={[["Local backup",local?date(local.at):"None yet"],["Last Drive copy",remote?date(remote.uploadedAt??remote.at):"None yet"],
          ["Pending uploads",String(queue.length)],["Resume",resumeAt]]}/>:<>
          <Facts rows={[["Local schedule",data.nextRun?date(data.nextRun):"Unchanged"],["Existing Drive copies","Keep"]]}/>
          <label className="field">Resume uploads
            <select disabled={busy} value={duration} onChange={e=>choose(e.target.value)}>
              <option value="hour">In one hour</option><option value="day">In one day</option><option value="forever">When resumed manually</option>
            </select>
          </label>
        </>}
        {result}
        <div className="actions">
          <button type="button" className="button primary" disabled={busy} onClick={()=>{
            if(paused)void act({action:"resume"},()=>location.replace(overview));
            else void act({action:"pause",duration});
          }}>{paused?"Resume now":"Pause uploads"}</button>
          {paused?link("Backup history",historyURL):link("Cancel",overview)}
        </div>
      </section>
    </BackupFrame>;
  }
  return <BackupFrame title="Google Drive backups" subtitle="This PC  /  Automatic backups"
    note="Encrypted before upload" tip="Local backups and Drive uploads are checked separately. A successful upload still needs a restore test."
    related={<FlowPanel title="Manage backups">
      <FlowRow icon="calendar" title="Schedule and retention" detail={data.policy.localKeep+" local · "+data.policy.driveKeep+" in Drive"} href={options}/>
      <FlowRow icon="upload" title="Upload status" detail={localFailed?"Local backup failed":queue.length+" waiting for upload or review"} href={uploadURL(localFailed?undefined:(queue.find(c=>c.working)??queue[0]??remote)?.id)}/>
      {data.linked&&<FlowRow icon={paused?"play":"pause"} title={paused?"Resume uploads":"Pause uploads"} detail="Keep local backups running" href="/settings?backups=pause"/>}
      <FlowRow icon="info" title="Connection help" detail="Review access and sign-in" href="/settings#settings-google"/>
    </FlowPanel>}>
    <div className="af-stack">
      <FlowPanel title="Latest copies">
        <FlowRow icon="monitor" title="On this host" detail={local?date(local.at):"No local copies recorded"} href={local?details(local):historyURL}/>
        <FlowRow icon="upload" title="Google Drive" detail={remote?date(remote.uploadedAt??remote.at):"No verified uploads"} href={remote?details(remote):historyURL}
          end={remote&&<span className="af-drive-badge" data-ok>Verified</span>}/>
        <div className="af-next-run"><small>Next automatic backup</small>
          <strong>{!data.automatic?"Made by the installed app":data.nextRun?date(data.nextRun):"Not scheduled"}</strong>
        </div>
        {paused&&<p role="status">Drive uploads paused. Local backups continue.</p>}
        {warnings}{result}
        <div className="actions">
          {data.automatic&&<button type="button" className="button primary" disabled={busy}
            onClick={()=>void act({action:"backupNow"},()=>say("Backup requested. Check history within a minute."))}>Back up now</button>}
          {link("Backup history",historyURL)}<RestoreHelp/>
        </div>
      </FlowPanel>
      <FlowPanel title="Destination">
        {data.linked?<><FlowRow icon="people" title={data.linked.email} detail={data.folder} href="/settings#settings-google"/>
          <FlowRow icon="people" title="Change backup account" detail="Review a new destination" href="/settings?backups=change"/>
          <FlowRow icon="unlink" title="Disconnect Google Drive" detail="Review before disconnecting" href="/settings?backups=disconnect"/></>:
          <FlowRow icon={data.needsRelink?"link":"upload"} title={data.needsRelink?"Review unavailable link":data.signIn?"Continue setup":"Set up Google Drive"}
            detail="Local backups remain available" href={data.needsRelink?"/settings#settings-google":setup}/>}
      </FlowPanel>
    </div>
  </BackupFrame>;
}
