"use client";
import {timeZoneNames} from "@/lib/domain/zone";
import {schedule} from "@/engine/backup-schedule";
export type Plan={zone:string;time:string;weekdays:number[]};
export const days=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
export const defaultPlan=(policy:Partial<Plan>):Plan=>({
  zone:policy.zone??"Asia/Kuala_Lumpur",time:policy.time??"08:00",weekdays:policy.weekdays??[0,1,2,3,4,5,6],
});

export function BackupSchedule({plan,setPlan,heading=true}:{heading?:boolean;plan:Plan;setPlan:(p:Plan)=>void}){
  const next=plan.weekdays.length && plan.time ? schedule(plan,new Date()).next : undefined;
  return <div className="stack">
    {heading&&<h3>Choose a backup schedule</h3>}
    <div className="form-grid">
      <label className="field">Backup time
        <input style={{minHeight:44}} type="time" value={plan.time} onChange={e=>setPlan({...plan,time:e.target.value})}/>
      </label>
      <label className="field">Backup time zone
        <select value={plan.zone} onChange={e=>setPlan({...plan,zone:e.target.value})}>
          {Array.from(new Set([plan.zone,"UTC",...timeZoneNames()])).map(zone=><option key={zone}>{zone}</option>)}
        </select>
      </label>
    </div>
    <div className="actions" role="group" aria-label="Backup days">
      {days.map((name,i)=><label key={i} style={{display:"flex",alignItems:"center",gap:4,minHeight:44}}><input type="checkbox" checked={plan.weekdays.includes(i)}
        onChange={e=>setPlan({...plan,weekdays:e.target.checked?[...plan.weekdays,i].sort():plan.weekdays.filter(d=>d!==i)})}/> {name}</label>)}
    </div>
    <p aria-live="polite">{next ? "Next scheduled backup on "+new Date(next).toLocaleString("en-MY",{
      timeZone:plan.zone,dateStyle:"medium",timeStyle:"short"})+" ("+plan.zone+")" : "Choose a time and at least one day."}</p>
    <p className="hint">If the clock skips this time, the backup starts at the next valid minute. A repeated hour runs once.</p>
  </div>;
}
