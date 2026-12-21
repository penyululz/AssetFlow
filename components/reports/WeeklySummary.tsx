"use client";
import {useLayoutEffect,useRef,useState} from "react";
import type {RevisionMeta,WeekReport} from "@/lib/client/types";
import {formatDate} from "@/lib/client/format";
import {weeklyBreakdown} from "@/lib/domain/weekly-breakdown";
import {FlowHeading,FlowRow,Glyph} from "../ui/FlowUI";

export function WeeklySummary({meta,report,canExport,canReport,secondary}:{
  meta:RevisionMeta;report:WeekReport;canExport:boolean;canReport:boolean;secondary:boolean;
}){
  const root=useRef<HTMLDivElement>(null);
  const {eligibleUnits,checkedUnits,carriedUnits,unknownUnits}=report.availability;
  const {working,repair}=weeklyBreakdown(report.rows);
  const totals=[["Registered",eligibleUnits],["Checked",checkedUnits],["Carried",carriedUnits??"—"]] as const;
  const bars=[
    ["Checked and working",working,"var(--am-accent)"],
    ["Needs repair",repair,"var(--am-info)"],
    ["Carried forward",carriedUnits,"var(--warn)"],
    ["Other checked results",Math.max(0,checkedUnits-working-repair),"var(--steel)"],
    ["No recorded result",unknownUnits,"var(--am-danger)"]
  ] as const;
  const library="/reports?lab="+meta.labId+"&library=1";
  const [destination,open]=useState<{selector:string}>();
  const summaryOnly=!secondary&&meta.decision==="approved"&&!destination;
  useLayoutEffect(()=>{
    if(!destination)return;
    const target=root.current?.parentElement?.querySelector<HTMLElement>(destination.selector);
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:"start"});
  },[destination]);
  const subtitle=meta.lab+"  /  Week ending "+formatDate(meta.weekEnding);
  const action=canExport&&<button type="button" className="af-primary" onClick={()=>open({selector:".page-head a[download]"})}>Export report</button>;
  return <div className="af-module af-reports af-weekly-summary no-print" data-summary-only={summaryOnly} ref={root}>
    {secondary?<div className="af-heading"><div><h2>Weekly report</h2><p className="af-sub">{subtitle}</p></div>{action}</div>:
      <FlowHeading title="Weekly report" kicker={"Reports  /  "+meta.lab} subtitle={subtitle} action={action}/>}
    <div className="af-report-counts">
      {totals.map(([label,count])=><div key={label} className="af-panel"><span>{label}</span><strong>{count}</strong></div>)}
    </div>
    <div className="af-panels">
      <div className="af-stack">
        <section className="af-panel" aria-labelledby="weekly-breakdown">
          <h2 id="weekly-breakdown">Breakdown</h2>
          {bars.map(([label,count,color],index)=>count===undefined||(!count&&index>=3)?null:
            <div className="af-report-line" key={label}>
              <span>{label}</span><strong>{count} {count===1?"unit":"units"}</strong>
              <div><i style={{width:Math.min(100,100*count/Math.max(1,eligibleUnits))+"%",background:color}}/></div>
            </div>)}
          <p className="af-sub">Includes {eligibleUnits} registered {eligibleUnits===1?"unit":"units"} for this week.</p>
        </section>
        {carriedUnits===undefined?<p>Carried results were not counted separately in this revision.</p>:
          carriedUnits>0&&<div className="af-advice"><Glyph name="warning"/><div><strong>{carriedUnits} carried forward</strong>
            <p>Previous results retain their original dates. These units were not checked this week.</p></div></div>}
      </div>
      <section className="af-panel">
        <div className="af-panel-title"><h2>Report actions</h2></div>
        <FlowRow title="Review report" detail="Open related records" icon="file" onClick={()=>open({selector:".report"})}/>
        {canReport&&<FlowRow title="Choose period" detail="Select a different date range" icon="calendar" href={library+"&period=1"}/>}
        <FlowRow title={canReport?"All reports":"Weekly inspections"} detail={canReport?"Browse report types":"View submitted reports"} icon="file"
          href={canReport?library:"/reports?lab="+meta.labId+"&review=1"}/>
      </section>
    </div>
  </div>;
}
