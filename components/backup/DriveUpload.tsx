"use client";

import {useState,type ReactNode} from "react";
import {formatDateTime} from "@/lib/client/format";
import {backupProblems} from "@/lib/domain/backup-problems";
import type {GoogleStatus} from "@/lib/server/backup/google-link";
import {BackupFrame,Facts,historyURL,overview} from "./BackupFrame";
import {inQueue,RestoreHelp} from "./DriveStatus";
import {FlowPanel,FlowRow,Glyph} from "../ui/FlowUI";
import type {BackupReply} from "./BackupHistory";

type Props={
  data:GoogleStatus;copyId?:string|null;feedback:ReactNode;busy:boolean;
  refresh:()=>Promise<void>;
  act:(body:Record<string,unknown>,done?:(reply:BackupReply)=>void)=>Promise<void>;
};
const date=(value:string)=>formatDateTime(value);
const size=(bytes:number)=>bytes>=1048576?(bytes/1048576).toLocaleString("en",{maximumFractionDigits:1})+" MB":bytes.toLocaleString()+" bytes";
const link=(text:string,url:string,primary=false)=><a className={primary?"button primary":"button"} href={url}>{text}</a>;
const badge=(text:string,ok=false)=><span className="af-drive-badge" data-ok={ok}>{text}</span>;

export function DriveUpload({data,copyId,busy,feedback,act,refresh}:Props){
  const [notice,say]=useState("");
  const queue=data.copies.filter(inQueue);
  const copy=data.copies.find(c=>c.id===copyId);
  const history=link("View history",historyURL);
  const panel=(title:string,rows:[string,ReactNode][],actions:ReactNode,progress?:ReactNode)=>
    <section className="af-panel af-drive-content">
      <h2><span className="af-tile"><Glyph name={progress?"upload":"archive"}/></span>{title}</h2>
      {progress}
      <Facts rows={rows}/>
      {feedback}
      {notice&&<p role="status">{notice}</p>}
      <div className="actions">{actions}</div>
    </section>;
  if(!copyId&&data.backups.lastError===backupProblems.local)
    return <BackupFrame title="Local backup failed" subtitle="This backup was not created. Check the host before retrying."
      note="Check the host first" tip="Check free space and access to the backup folder. Uploads need a successful local copy." warning related={null}>
      {panel("Host storage problem",[
        ["On this host",badge("Not saved")],["Google Drive","No new copy"],["Reason","Check space and storage access"],
        ["Last local backup",data.backups.lastLocalAt?date(data.backups.lastLocalAt):"None recorded"],
      ],<>{data.automatic&&<button className="button primary" type="button" disabled={busy}
        onClick={()=>void act({action:"backupNow"},()=>say("Backup requested. Check history within a minute."))}>Try again</button>}{history}</>)}
    </BackupFrame>;
  if(!copy||copy.remoteRemoved||copy.state==="local")
    return <BackupFrame title={copyId&&!copy?"Backup no longer listed":"No current upload"}
      subtitle="Use backup history to check available copies." note="Local and Drive backups" related={null}
      tip="A local backup can exist without a matching file in Drive.">
      <section className="af-panel">{feedback}{notice&&<p role="status">{notice}</p>}{history}</section>
    </BackupFrame>;
  const details="/settings?backups=details&copy="+encodeURIComponent(copy.id);
  const local=copy.localRemoved?"Removed":date(copy.at);
  const related=<FlowPanel title="Related actions">
    <FlowRow icon="history" title="Backup history" detail="View previous copies" href={historyURL}/>
    <FlowRow icon="info" title="Backup details" detail="Check the selected copy" href={details}/>
  </FlowPanel>;
  if(copy.state==="verified")return <BackupFrame title="Backup complete"
    subtitle="The encrypted Drive file passed verification." note="Upload verified" success
    tip="The saved file matches the encrypted copy. Test a restore periodically to confirm you can open the records." related={<FlowPanel title="Related actions">
      <FlowRow icon="history" title="Backup history" detail="View previous copies" href={historyURL}/>
      <RestoreHelp/>
    </FlowPanel>}>
    {panel("Backup complete",[
      ["Local copy",local],["Google Drive",copy.uploadedAt?date(copy.uploadedAt)+" · Verified":"Verified"],
      ["Size",size(copy.bytes)],["Next backup",data.nextRun?date(data.nextRun):"Not scheduled"],
    ],<>{link("View backup details",details,true)}{link("Done",overview)}</>)}
  </BackupFrame>;
  const paused=data.policy.pauseUntil==="forever"||Date.parse(data.policy.pauseUntil??"")>Date.now();
  const checking=copy.state==="checking";
  if(copy.working&&!paused)return <BackupFrame title="Backup in progress"
    subtitle="Keep working while AssetFlow saves and checks your backup." note="If the internet drops"
    tip="The local copy stays on the host. AssetFlow can resume the upload or retry when the connection returns." related={related}>
    {panel("Backup in progress",[
      ["Local copy",badge("Saved",true)],["Encryption",copy.transferBytes?badge("Complete",true):"Preparing"],
      ["Google Drive",copy.transferBytes?size(copy.sentBytes??0)+" of "+size(copy.transferBytes):"Waiting"],["Verification",checking?"Checking":"Waiting"],
    ],<><button className="button primary" type="button" onClick={()=>void refresh()}>Check progress</button>
      {link("Run in background",overview)}</>,
    <div className="af-transfer">
      <strong>{checking?"Checking Drive copy":copy.transferBytes?"Uploading to Drive":"Preparing upload"}</strong>
      <strong>{copy.progress}%</strong>
      <progress max={100} value={copy.progress} aria-label="Upload progress"/>
    </div>)}
  </BackupFrame>;
  const reconnect=data.linked?"/settings?backups=change":data.needsRelink?"/settings#settings-google":"/settings?backups=drive";
  if(!data.linked||copy.problem===backupProblems.reconnect)return <BackupFrame title="Reconnect Google Drive"
    subtitle="Review the connection on the host before resuming uploads." warning note="Use the same account"
    tip="Reconnect the original account and folder to retry pending copies." related={related}>
    {panel("Upload paused",[
      ["Local copy",local],["Drive access",badge(data.linked?"Sign in again":"Disconnected")],["Pending uploads",queue.length],
    ],<>{link(data.linked?"Review connection":"Reconnect with Google",reconnect,true)}{history}</>)}
  </BackupFrame>;
  if(paused)return <BackupFrame title="Drive uploads paused" subtitle="Local backups continue."
    note="Pending copy" tip="Leave the file on this host until uploads resume." related={related}>
    {panel("Uploads paused",[["On this host",local],["Pending copies",queue.length]],link("Review pause","/settings?backups=pause",true))}
  </BackupFrame>;
  const retry=(label:string)=><button className="button primary" type="button" disabled={busy||!!copy.localRemoved}
    onClick={()=>void act({action:"retry",id:copy.id},()=>say("Retry requested for the original destination."))}>{label}</button>;
  if(copy.problem===backupProblems.quota)return <BackupFrame title="Google Drive storage is full"
    subtitle="Google Drive could not accept the new encrypted file." warning note="Make room in Google Drive"
    tip="Check your account storage. Keep the pending copy on this host while you free space." related={related}>
    {panel("Storage limit reached",[
      ["Local copy",local],["Upload size",size(copy.transferBytes??copy.bytes)],["Drive upload",badge("Pending")],
    ],<>{retry("Retry after freeing space")}{link("Change account",reconnect)}</>)}
  </BackupFrame>;
  if(checking&&copy.problem)return <BackupFrame title="Backup could not be verified"
    subtitle="The Drive copy has not passed verification." warning note="Keep the working copy"
    tip="Keep the original local backup while you retry verification or select another verified copy." related={null}>
    {panel(date(copy.at),[
      ["Local copy",local],["Google Drive",badge("Check failed")],["Recovery from Drive","Blocked"],
    ],<>{retry("Retry verification")}{link("Choose another copy",historyURL)}</>)}
  </BackupFrame>;
  const held=copy.state==="held";
  const failed=copy.state==="failed";
  return <BackupFrame title={held?"Upload on hold":failed?"Upload needs attention":"Upload pending"}
    subtitle={copy.problem??"Waiting for the host to process this copy."} note="Local copy saved" warning
    tip={held?"Retry only with the original account and folder. You can also keep this copy locally from its details.":"You can keep working. Do not remove the pending file from this host."} related={related}>
    {panel(held?"On hold":failed?"Review this copy":"Upload pending",[
      ["On this host",local],["Google Drive",badge(held||failed?"Needs review":"Waiting")],["Pending copies",queue.length],
      ["Next attempt",held||failed?"After review":copy.retryAt?date(copy.retryAt):"Next available run"],
    ],<>{retry("Retry upload")}{history}</>)}
  </BackupFrame>;
}
