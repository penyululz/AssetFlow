"use client";

import {useEffect} from "react";
import type {WeekView} from "@/lib/server/inspections/inspections";
import {fridayOnOrAfter} from "@/lib/domain/weeks";

import { FlowPanel, Glyph, type GlyphName } from "../ui/FlowUI";
import {useWorkspaceData} from "../shell/WorkspaceData";

export type Shortcut={href:string;title:string;detail:string;icon:GlyphName;mobile?:string};
export function Shortcuts({items}:{items:Shortcut[]}){
  if(!items.length)return null;
  return <div className="af-shortcuts">{items.map(({href,title,detail,icon,mobile})=>
    <a key={title} href={href}><span className="af-tile"><Glyph name={icon}/></span>
      <span className="af-copy"><strong>{mobile?<><span className="af-wide">{title}</span><span className="af-small">{mobile}</span></>:title}</strong><small>{detail}</small></span><Glyph name="chevron"/></a>)}</div>;
}
export function WorkShortcuts({assets,inspect,loans}:{assets?:string;inspect?:string;loans?:string}){
  const items:Shortcut[]=[];
  if(assets)items.push({href:assets,title:"Find equipment",mobile:"Assets",detail:"Search the asset list",icon:"box26"});
  if(inspect)items.push({href:inspect,title:"Inspect a site",detail:"Continue weekly checks",icon:"clipboard26"});
  if(loans)items.push({href:loans,title:"Lend or return",mobile:"Loans",detail:"Manage equipment loans",icon:"handout26"});
  return <Shortcuts items={items}/>;
}

export function InspectionProgress({site,day,local=false}:{site:{id:string;name:string};day:string;local?:boolean}){
  const friday=fridayOnOrAfter(day);
  const {data,fallback,refresh}=useWorkspaceData<WeekView>("/api/labs/"+site.id+"/week/"+friday);
  useEffect(()=>{
    const reload=()=>void refresh(true);
    window.addEventListener("workspace-changes",reload);
    return ()=>window.removeEventListener("workspace-changes",reload);
  },[refresh]);
  const next=local?"/labs/"+site.id+"/week/"+friday:"/inspections?lab="+site.id+"&week="+friday;
  const all=local?"/labs?view=inspections":"/inspections?lab="+site.id+"&view=sites";
  const date=new Intl.DateTimeFormat("en-GB",{day:"numeric",month:"short",timeZone:"UTC"}).format(new Date(friday+"T00:00:00Z"));
  if(!data)return <section className="af-progress">{fallback}</section>;
  const {checkedUnits,units}=data.progress;
  const percent=units?Math.round(100*checkedUnits/units):0;
  const closed=data.inspection?.status==="submitted"||data.inspection?.status==="approved";
  return <section className="af-progress">
    <p className="af-cap">Weekly inspection  /  {date}</p><h2>{site.name}</h2>
    <div><strong>{checkedUnits} of {units} units checked</strong><b>{percent}%</b></div>
    <progress aria-label="Weekly inspection" max={units||1} value={checkedUnits}/>
    <div><a className="af-primary" href={next}>{closed?"View inspection":data.inspection?"Continue inspection":"Start inspection"}</a>
      <a className="af-text" href={all}>All sites</a></div>
  </section>;
}

const labels={available:"Available",loan:"On loan",repair:"Needs repair",other:"Not checked or other"};
export function Equipment({lab=""}:{lab?:string}){
  const {data,fallback,refresh}=useWorkspaceData<{counts:Record<keyof typeof labels,number>}>("/api/inventory?summary=equipment&lab="+lab);
  useEffect(()=>{
    const reload=()=>void refresh(true);
    window.addEventListener("workspace-changes",reload);
    return ()=>window.removeEventListener("workspace-changes",reload);
  },[refresh]);
  const total=data?Object.values(data.counts).reduce((sum,n)=>sum+n,0):0;
  const keys=(Object.keys(labels) as (keyof typeof labels)[]).filter(k=>k!=="other"||data?.counts.other);
  const href="/inventory?lab="+lab;
  return <FlowPanel title="Equipment" aside={<a href={href+"&bucket=equipment"}>View all</a>}>
    {!data?fallback:<div className="af-counts">
      <strong>{total} {total===1?"asset":"assets"}</strong>
      <div className="af-chart" aria-hidden="true">{keys.map(k=>data.counts[k]>0&&<i key={k} data-group={k} style={{flex:data.counts[k]}}/>)}</div>
      {keys.map(k=><a key={k} href={href+"&bucket="+k}><i data-group={k}/>{labels[k]}<b>{data.counts[k]}</b></a>)}
    </div>}
  </FlowPanel>;
}
