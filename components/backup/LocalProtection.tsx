"use client";

import {useRef,useState,type ReactNode} from "react";
import type {GoogleStatus} from "@/lib/server/backup/google-link";
import {formatDateTime} from "@/lib/client/format";
import {FlowHeading,FlowPanel,FlowRow,Glyph} from "../ui/FlowUI";
import {historyURL,overview,options,settings} from "./BackupFrame";
import {defaultPlan} from "./BackupSchedule";
import type {BackupReply} from "./BackupHistory";

const presets={daily:[0,1,2,3,4,5,6],weekdays:[1,2,3,4,5]};
type Change={revision:number;frequency:keyof typeof presets;preview?:BackupReply["preview"]};

export function LocalProtection({data,busy,feedback,act}:{data:GoogleStatus;busy:boolean;feedback:ReactNode;
  act:(body:Record<string,unknown>,done?:(reply:BackupReply)=>void)=>Promise<void>;
}){
  const [change,edit]=useState<Change>();
  const [notice,say]=useState("");
  const [tip,explain]=useState("Recovery options");
  const dialog=useRef<HTMLDialogElement>(null);
  const plan=defaultPlan(data.policy);
  const {localKeep,driveKeep,revision}=data.policy;
  const current=Object.entries(presets).find(([,days])=>days.join()===plan.weekdays.join())?.[0]??"custom";
  const linked=!!data.linked;
  const paused=data.policy.pauseUntil==="forever"||Date.parse(data.policy.pauseUntil??"")>Date.now();
  const stale=!!change&&change.revision!==revision;
  const setup="/settings?backups=drive";
  function help(title:string){
    explain(title);
    dialog.current?.showModal();
  }
  function apply(){
    if(!change||busy||stale)return;
    const draft={...plan,weekdays:presets[change.frequency],localKeep,driveKeep,revision};
    if(!change.preview){
      void act({action:"preview",...draft},reply=>edit({...change,preview:reply.preview}));
    }else{
      void act({action:"save",...draft,proof:change.preview.proof},()=>{edit(undefined);say("Schedule saved.");});
    }
  }
  return <div className="af-wizard af-preferences af-protection">
    <FlowHeading kicker="Settings  /  On this PC" title="Backups and recovery" subtitle="Keep copies of your records, and test that they can be restored."/>
    <div className="af-panels">
      <section className="af-panel">
        <h2>Automatic backups</h2>
        <dl>
          <div><dt>Last restore test</dt><dd>{data.lastTest?formatDateTime(data.lastTest):"Not tested yet"}</dd></div>
          <div><dt>Copies to keep</dt><dd><a href={options} aria-label={"Schedule and retention, "+localKeep+" local copies"}>{localKeep}</a></dd></div>
        </dl>
        <label className="ws-field">Frequency
          <select disabled={busy} value={change?.frequency??current} onChange={e=>{
            const value=e.target.value;
            say("");
            if(value==="custom"){location.assign(options);return;}
            edit(value===current?undefined:{revision,frequency:value==="daily"?"daily":"weekdays"});
          }}>
            <option value="daily">Daily</option>
            <option value="weekdays">Weekdays</option>
            <option value="custom">Custom days and time</option>
          </select>
        </label>
        {current==="custom"&&<a className="af-text" href={options}>Edit custom schedule</a>}
        {change&&<>
          <p>{stale?"Schedule changed. Cancel and review the latest settings.":change.preview?
            "The next successful backup may remove up to "+change.preview.local+" local and "+change.preview.remote+" Drive copies.":
            "Scheduled at "+plan.time+" ("+plan.zone+")."}</p>
          <div className="ws-row">
            <button type="button" className="af-primary" disabled={busy||stale} onClick={apply}>{change.preview?"Save schedule":"Review changes"}</button>
            <button type="button" className="button" disabled={busy} onClick={()=>edit(undefined)}>Cancel</button>
          </div>
        </>}
        {notice&&<p role="status">{notice}</p>}
        {feedback}
        <label className="ws-field">Destination
          <select disabled={busy} value={linked?"both":"local"} onChange={e=>{
            if(change&&!window.confirm("Discard the schedule change?"))return;
            location.assign(e.target.value==="both"?setup:"/settings?backups=disconnect");
          }}>
            <option value="local">Local backup folder</option>
            <option value="both">This PC and Google Drive</option>
          </select>
        </label>
        <div className="af-local-info"><Glyph name="info"/><span className="af-copy">
          <strong>{linked?"Google Drive":"Google Drive optional"}</strong>
          <small>{data.needsRelink?"Reconnect to resume uploads.":linked?paused?"Uploads are paused.":"Encrypted copies are on.":"Encrypted cloud copies are currently off."}</small>
        </span></div>
        <div className="ws-row">
          <a className="af-primary" href={linked||data.needsRelink?overview:setup}>{linked||data.needsRelink?"Google Drive status":"Set up Google Drive"}</a>
          <button className="button" type="button" onClick={()=>help("Recovery options")}>Recovery options</button>
        </div>
        {!data.copies.length&&<p>No copies recorded yet.</p>}
        <a href={settings} className="af-text">Back to settings</a>
      </section>
      <div className="af-stack">
        <aside className="af-panel"><Glyph name="info"/><h2>Good to know</h2>
          <p>Test a copy on this computer before replacing any records. Check the backup date first.</p>
          <button type="button" className="af-text" onClick={()=>help("Help centre")}>Help centre</button>
        </aside>
        <FlowPanel title="Google Drive">
          <FlowRow icon="archive" title="View backup status" detail="Review saved and pending copies" href={overview}/>
          <FlowRow icon="history" title="Backup history" detail="Check earlier recovery points" href={historyURL}/>
          <FlowRow icon="undo" title="Restore a Drive copy" detail="Test it before replacing data" onClick={()=>help("Restore a Drive copy")}/>
          <FlowRow icon="monitor" title="Using another device?" detail="What you can do on the host" onClick={()=>help("Using another device?")}/>
        </FlowPanel>
      </div>
    </div>
    <dialog className="ws-dialog" ref={dialog} aria-label={tip}>
      <h2>{tip}</h2>
      <p>On the host computer, open AssetFlow and choose File → Test or restore a backup. For an encrypted Drive copy, open the file with its original backup password.</p>
      <p>Choose Finish test to keep your current records. Replacement is a separate step on the host.</p>
      <div className="ws-row"><a className="af-primary" href={historyURL}>View history</a>
        <button type="button" className="button" onClick={()=>dialog.current?.close()}>Close</button></div>
    </dialog>
  </div>;
}
