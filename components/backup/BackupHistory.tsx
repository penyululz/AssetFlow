"use client";
import {useEffect,useState} from "react";
import type {GoogleStatus} from "@/lib/server/backup/google-link";
import {formatDateTime} from "@/lib/client/format";
import {BackupSchedule,defaultPlan} from "./BackupSchedule";
export type BackupReply={status:GoogleStatus;url?:string;revoked?:boolean;reconnected?:boolean;preview?:{local:number;remote:number;proof:string}};
type Props={data:GoogleStatus;busy:boolean;act:(body:Record<string,unknown>,done?:(reply:BackupReply)=>void)=>Promise<void>};
const labels={verified:"Upload verified",local:"Local only",held:"On hold",checking:"Checking upload",pending:"Waiting for upload",failed:"Needs attention"};

export function BackupHistory({data,busy,act}:Props){
  const [view,open]=useState("");
  const [note,say]=useState("");
  const [duration,pause]=useState("hour");
  const [password,setPassword]=useState("");
  const [confirm,repeat]=useState("");
  const [saved,acknowledge]=useState(false);
  const [preview,review]=useState<BackupReply["preview"]>();
  const [plan,edit]=useState(defaultPlan(data.policy));
  const [localKeep,local]=useState(data.policy.localKeep);
  const [driveKeep,drive]=useState(data.policy.driveKeep);
  const options={...plan,localKeep,driveKeep,revision:data.policy.revision};
  const paused=data.policy.pauseUntil==="forever" || Date.parse(data.policy.pauseUntil??"")>Date.now();
  useEffect(()=>{const page=new URLSearchParams(location.search).get("backups");if(page==="history")open("history");if(page==="options")open("settings");},[]);
  function change(next:string){
    open(view===next?"":next);say("");review(undefined);
    setPassword("");repeat("");acknowledge(false);
    edit(defaultPlan(data.policy));local(data.policy.localKeep);drive(data.policy.driveKeep);
  }
  const action=(title:string,fn:()=>void)=><button className="button" disabled={busy} type="button" onClick={fn}>{title}</button>;
  return <div className="stack">
    <div className="actions">
      <button type="button" className="button" aria-expanded={view==="history"} onClick={()=>change("history")}>Backup history</button>
      <button type="button" className="button" aria-expanded={view==="settings"} onClick={()=>change("settings")}>Schedule and retention</button>
      {data.automatic && action("Back up now",()=>void act({action:"backupNow"},()=>say("Backup requested. Check history within a minute.")))}
    </div>
    {data.linked && <div className="actions">
      {paused ? action("Resume uploads",()=>void act({action:"resume"})) : action("Pause uploads",()=>change("pause"))}
      {action("Change backup password",()=>change("rotate"))}
      <a className="button" href="/settings?backups=change">Change backup account</a>
      {action("Disconnect Google Drive",()=>change("disconnect"))}
    </div>}
    {data.nextRun && <p>Next scheduled run · {formatDateTime(data.nextRun)}</p>}
    {data.copies[0] && Date.now()-Date.parse(data.copies[0].at)>48*3600000 && <p role="status">The latest backup is over two days old. Check your schedule.</p>}
    {paused && <p role="status">Drive uploads paused {data.policy.pauseUntil==="forever"?"until resumed":"until "+formatDateTime(data.policy.pauseUntil!)}. Local backups continue.</p>}
    {view==="pause" && <div className="stack">
      <label className="field">Pause Drive uploads
        <select value={duration} onChange={e=>pause(e.target.value)}>
          <option value="hour">One hour</option><option value="day">One day</option><option value="forever">Until resumed</option>
        </select>
      </label>
      {action("Confirm pause",()=>void act({action:"pause",duration},()=>open("")))}
    </div>}
    {view==="rotate" && <div className="stack">
      <p>Older copies and uploads already in progress need their original password. Use at least 10 characters.</p>
      <label className="field">New backup password<input type="password" autoComplete="new-password" value={password} onChange={e=>setPassword(e.target.value)}/></label>
      <label className="field">Repeat new password<input type="password" autoComplete="new-password" value={confirm} onChange={e=>repeat(e.target.value)}/></label>
      <label><input type="checkbox" checked={saved} onChange={e=>acknowledge(e.target.checked)}/> I saved the new password safely.</label>
      {action("Save new password",()=>void act({action:"rotate",password,confirm,saved},()=>{change("");say("New password saved for future copies.");}))}
    </div>}
    {view==="disconnect" && <div className="stack">
      <p>Disconnect {data.linked?.email}? Copies in Drive stay there. Waiting copies stay on hold.</p>
      {action("Confirm disconnect",()=>void act({action:"unlink",linkedAt:data.linked?.linkedAt},reply=>{
        open("");say(reply.revoked?"Disconnected.":"Disconnected locally. Remove AssetFlow access from the Google account when online.");
      }))}
    </div>}
    {view==="settings" && <div className="stack">
      <BackupSchedule plan={plan} setPlan={value=>{edit(value);review(undefined);}}/>
      <div className="form-grid">
        <label className="field">Local copies to keep<input type="number" min={1} max={365} value={localKeep||""} onChange={e=>{local(Number(e.target.value));review(undefined);}}/></label>
        <label className="field">Drive copies to keep<input type="number" min={1} max={365} value={driveKeep||""} onChange={e=>{drive(Number(e.target.value));review(undefined);}}/></label>
      </div>
      {action("Review changes",()=>void act({action:"preview",...options},r=>review(r.preview)))}
      {preview && <>
        <p>Up to {preview.local} local copies and {preview.remote} Drive copies will be removed after the next successful backup. Manual and unresolved copies stay.</p>
        {action("Save schedule",()=>void act({action:"save",...options,proof:preview.proof},()=>{open("");say("Schedule saved.");}))}
      </>}
    </div>}
    {view==="history" && <div className="stack">
      <h3>Backup history</h3>
      <p>Use File → Test or restore a backup… to check a local folder. For a downloaded .afbackup file, choose Unlock a Drive backup first. Finish test keeps your current records.</p>
      <p>Last test restore · {data.lastTest?formatDateTime(data.lastTest):"Not tested yet"}</p>
      {data.missed.length>0 && <p>Missed dates · {data.missed.join(", ")}</p>}
      {data.warnings.map((warning,i)=><p role="alert" key={i}>{warning}</p>)}
      {data.copies.length===0 && <p>No copies recorded yet.</p>}
      {data.copies.map(c=><details key={c.id} className="card">
        <summary>{formatDateTime(c.at)} · {c.remoteRemoved?"Drive copy removed":labels[c.state]}</summary>
        <p>{c.automatic?"Automatic":"Manual or retained"} · {c.localRemoved?"Local copy removed":"Local copy recorded"} · {c.bytes.toLocaleString()} bytes</p>
        {c.uploadedAt && <p>Uploaded {formatDateTime(c.uploadedAt)}</p>}
        {c.problem && <p role="status">{c.problem}</p>}
        {c.state!=="local" && c.state!=="verified" && <div className="stack">
          <p>{c.progress}% transferred. {c.retryAt && "Next retry "+formatDateTime(c.retryAt)}</p>
          <div className="actions">
            {data.linked && action("Retry original destination",()=>void act({action:"retry",id:c.id}))}
            {action("Keep locally only",()=>void act({action:"keep",id:c.id}))}
          </div>
        </div>}
      </details>)}
    </div>}
    {note && <p role="status">{note}</p>}
  </div>;
}
