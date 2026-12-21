"use client";

import {useEffect,useRef,useState,type ReactNode} from "react";
import {formatDateTime} from "@/lib/client/format";
import type {GoogleStatus} from "@/lib/server/backup/google-link";
import {BackupFrame,Facts,historyURL,overview} from "./BackupFrame";
import {BackupSchedule,days,defaultPlan} from "./BackupSchedule";
import type {BackupReply} from "./BackupHistory";
import {FlowPanel,FlowRow,Glyph} from "../ui/FlowUI";

type Props={
  data:GoogleStatus;busy:boolean;feedback:ReactNode;
  act:(body:Record<string,unknown>,done?:(reply:BackupReply)=>void)=>Promise<void>;
};
type View="schedule"|"limits"|"current"|"saved"|"retained";
const initial=(data:GoogleStatus)=>({
  ...defaultPlan(data.policy),localKeep:data.policy.localKeep,driveKeep:data.policy.driveKeep,revision:data.policy.revision,
});

export function DriveOptions({data,busy,act,feedback}:Props){
  const [view,show]=useState<View>("current");
  const [draft,edit]=useState(()=>initial(data));
  const [preview,review]=useState<BackupReply["preview"]>();
  const root=useRef<HTMLDivElement>(null);
  const limits=view==="limits";
  const editing=limits||view==="schedule";
  const saved=view==="retained"||view==="saved";
  const stale=editing&&draft.revision!==data.policy.revision;
  const current=initial(data);
  const daysText=current.weekdays.length===7?"Every day":current.weekdays.map(d=>days[d]).join(", ");
  const time=current.time+" · "+current.zone;
  const counts=current.localKeep+" local · "+current.driveKeep+" in Drive";
  const valid=draft.weekdays.length>0&&!!draft.time&&[draft.localKeep,draft.driveKeep].every(n=>Number.isInteger(n)&&n>=1&&n<=365);
  const title={current:"Automatic backups",limits:"Copies to keep",schedule:"Choose days and time",saved:"Schedule saved",retained:"Limits saved"}[view];
  useEffect(()=>{
    root.current?.querySelector("h1")?.focus({preventScroll:true});
    window.scrollTo(0,0);
  },[view]);
  function change(next:View){
    if(busy)return;
    edit(initial(data));review(undefined);show(next);
  }
  function update(values:Partial<typeof draft>){
    review(undefined);
    edit({...draft,...values});
  }
  function save(){
    if(!preview||busy||stale||!valid)return;
    void act({action:"save",...draft,proof:preview.proof},()=>{
      review(undefined);
      show(limits?"retained":"saved");
    });
  }
  const limit=(key:"localKeep"|"driveKeep",label:string)=><label className="field">{label}
    <input type="number" min={1} max={365} required value={draft[key]||""} onChange={e=>update({[key]:Number(e.target.value)})}/>
  </label>;
  const related=!saved&&<FlowPanel title="Related actions">
    {data.linked&&<FlowRow title="Manage Drive uploads" detail="Pause, resume or disconnect" icon="upload" href={overview}/>}
    <FlowRow title="Back to overview" detail="Review the most recent copies" icon="archive" href={overview}/>
    <FlowRow title="Backup history" detail="Review recorded backups" icon="history" href={historyURL}/>
  </FlowPanel>;
  return <div ref={root}><BackupFrame title={title} related={related}
    subtitle={saved?"The backup policy has been saved on this host.":limits?"Choose how many successful automatic backups to keep in each location.":editing?"Choose a reliable time when the host is usually on.":"Set when this workspace is backed up. Times follow the backup time zone."}
    note={saved?"Settings saved":limits?"Keep a known good copy":editing?"Choose a frequency":"While the app is closed"}
    tip={saved?"The host will check for a missed backup when it starts again.":limits?"Manual and unresolved copies stay. Only eligible automatic copies are removed after a successful backup.":editing?"Select every day or choose individual days of the week. The next run uses the selected time zone.":"Standalone backups resume when you reopen the desktop app."}>
    <section className="af-panel af-drive-content" aria-busy={busy}>
      <h2><span className="af-tile"><Glyph name={limits?"archive":"clock"}/></span>
        {saved?"Next automatic backup":limits?"Automatic cleanup":editing?"Edit backup schedule":"Current schedule"}</h2>
      {editing?<form onSubmit={event=>{
        event.preventDefault();
        if(!busy&&valid&&!stale)void act({action:"preview",...draft},reply=>review(reply.preview));
      }}>
        <fieldset className="af-plan-fields" disabled={busy||stale}>
          <legend className="visually-hidden">{title}</legend>
          {limits?<><Facts rows={[["Manual backups","Kept until removed"],["Copies to remove",preview?preview.local+" local · "+preview.remote+" in Drive":"Review before saving"]]}/>
            {limit("localKeep","On this host")}{limit("driveKeep","In Google Drive")}
          </>:<>
            <Facts rows={[["On a missed run","Back up at next start"]]}/>
            <BackupSchedule heading={false} plan={{time:draft.time,zone:draft.zone,weekdays:draft.weekdays}} setPlan={update}/>
          </>}
        </fieldset>
        {stale?<p role="alert">The backup policy changed. Cancel and reopen to review the latest settings.</p>:
          preview&&<p role="status">Up to {preview.local} local copies and {preview.remote} Drive copies will be removed after the next successful backup.</p>}
        <div className="actions">
          <button type="submit" className={preview?"button":"button primary"} disabled={busy||!valid||stale}>Review changes</button>
          {preview&&!stale&&<button type="button" className="button primary" disabled={busy} onClick={save}>{limits?"Save limits":"Save schedule"}</button>}
          <button type="button" className="button" disabled={busy} onClick={()=>change("current")}>Cancel</button>
        </div>
      </form>:<>
        <Facts rows={saved?[
          ["Time",data.nextRun?formatDateTime(data.nextRun):"Not scheduled"],["Schedule",daysText+" · "+time],["Copies kept",counts],
        ]:[["Frequency",daysText],["Time",time],["Automatic copies",counts],["Missed runs","Catch up on startup"]]}/>
        <div className="actions">
          {saved&&<button type="button" className="button primary" onClick={()=>change("current")}>Done</button>}
          <button type="button" className={saved?"button":"button primary"} onClick={()=>change("schedule")}>Edit schedule</button>
          {!saved&&<button type="button" className="button" onClick={()=>change("limits")}>Copies to keep</button>}
        </div>
      </>}
      {feedback}
    </section>
  </BackupFrame></div>;
}
