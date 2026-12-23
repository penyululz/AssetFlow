"use client";

import {useContext,type ReactNode} from "react";
import type {WeekRow,WeekView} from "@/lib/client/types";
import {formatDate} from "@/lib/client/format";
import {locationLabel} from "@/lib/domain/whole-site";
import {FlowHeading,FlowPanel,FlowRow,Glyph} from "../ui/FlowUI";
import {WorkspaceHelp,WorkspaceScanner} from "../shell/WorkspaceNav";

export type InspectionFocus={
  week:WeekView;intake:boolean;next?:string;previous?:string;
  select:(id?:string)=>void;step:(step:1|2|3|4)=>void;
};

export function EquipmentEntry({row,focus,children}:{row:WeekRow;focus:InspectionFocus;children:ReactNode}){
  const {week,select,step}=focus;
  const help=useContext(WorkspaceHelp),scan=useContext(WorkspaceScanner);
  const grouped=row.item.tracking==="group";
  const progress=week.progress;
  const percent=progress.units?Math.round(100*progress.checkedUnits/progress.units):0;
  const site=week.lab.name;
  return <div className={"af-wizard af-week af-equipment "+(grouped?"af-review-state":"af-individual")}>
    <FlowHeading title={grouped?"Check a group":"Inspect equipment"} kicker={"Inspections  /  "+site}
      subtitle={!grouped?site+"  /  Week ending "+formatDate(week.weekEnding):undefined}/>
    {grouped?<div className="af-meter">
      <strong>Weekly inspection</strong><span>Step 1 of 4</span>
      <div>{[1,2,3,4].map(i=><i key={i} data-done={i===1}/>)}</div>
    </div>:<section className="af-panel af-inspected">
      <div><strong>{progress.checkedUnits} of {progress.units} units checked</strong>
        <button type="button" className="af-text" onClick={()=>step(4)}>Review</button></div>
      <div className="progress-bar" role="progressbar" aria-label="Units checked this week" aria-valuenow={percent}>
        <span style={{width:percent+"%"}}/>
      </div>
    </section>}
    <div className="af-panels">
      <section className="af-panel">
        {grouped?<><h2>Check grouped equipment</h2>
          <dl><div><dt>Item</dt><dd>{row.item.name}</dd></div>
            <div><dt>Registered</dt><dd>{row.item.quantity} units</dd></div></dl>
        </>:<>
          <div className="af-equipment-tag"><code>{row.item.tag}</code>
            <button type="button" className="af-text" onClick={scan}>Scan label</button></div>
          <h2>{row.item.name}</h2>
          <p className="af-sub">{[locationLabel(row.item),row.previous?"Last checked "+formatDate(row.previous.checkedAt):"No previous check"].filter(Boolean).join("  ·  ")}</p>
        </>}
        {children}
      </section>
      {grouped?<aside className="af-panel">
        <Glyph name="info24"/><h2>Good to know</h2>
        <p>Account for all {row.item.quantity} units. Split units with different results so the faulty quantity stays accurate.</p>
        <button type="button" className="af-text af-wide" onClick={help}>Help centre</button>
      </aside>:<FlowPanel title="Inspection steps" aside={<button type="reset" form={"inspect-"+row.item.id+"-form"} className="af-text">Cancel</button>}>
        <FlowRow title="01　Equipment" detail="Current step" icon="clipboard" onClick={()=>select()}/>
        <FlowRow title="02　Maintenance" detail="Review open issues" icon="wrench" onClick={()=>step(2)}/>
        <FlowRow title="03　Checklist" detail="Complete site checks" icon="check16" onClick={()=>step(3)}/>
        <FlowRow title="04　Review" detail="Preview and submit" icon="file" onClick={()=>step(4)}/>
      </FlowPanel>}
    </div>
  </div>;
}
