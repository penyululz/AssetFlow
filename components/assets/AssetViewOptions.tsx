"use client";
import {useEffect,useRef,useState} from "react";
import type {SavedView} from "@/lib/server/assets/views";
import {HelpLink} from "../shell/WorkspaceNav";
import {FlowHeading,FlowRow,Glyph,ModuleIndex} from "../ui/FlowUI";
import {Button,Confirm,Field} from "../ui/WorkspaceUI";
import {useWorkspaceData,useWorkspaceWrite} from "../shell/WorkspaceData";

export type Panel="Columns"|"Filters"|"Views";
export type ViewOptions={
  q:string;kind:string;sort:string;bucket:string;warranty:string;archived:boolean;
  group:string;tag:boolean;location:boolean;check:boolean;person:boolean;condition:boolean;
};
type Column="tag"|"location"|"check"|"person"|"condition";
const columns:[Column,string,string][]=[
  ["tag","Asset tag","Unique identifier"],["location","Location","Site and room"],["condition","Condition","Last recorded result"],
  ["person","Person in charge","Assigned staff member"],["check","Last check","Most recent check date"]
];
const status:Record<string,string>={"":"All",available:"Available",repair:"Needs repair",loan:"On loan",other:"Other or unknown",archived:"Archived only",equipment:"All equipment"};
const defaults:ViewOptions={q:"",kind:"",sort:"tag",bucket:"",warranty:"",archived:false,group:"",tag:true,location:true,check:true,person:false,condition:false};

export function AssetViewOptions({panel,initial,lab,site,warranty,people,close,apply}:{
  panel:Panel;initial:ViewOptions;lab:string;site:string;warranty:boolean;people:boolean;
  close:()=>void;apply:(v:ViewOptions,message?:string)=>void;
}){
  const [page,open]=useState<Panel|"Save">(panel);
  const [v,set]=useState(initial);
  const [name,rename]=useState("");
  const {data,fallback,refresh}=useWorkspaceData<{views:SavedView[]}>("/api/views?screen=inventory&lab="+lab);
  const {busy,feedback,save}=useWorkspaceWrite();
  const header=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    window.scrollTo(0,0);
    header.current?.querySelector("h1")?.focus({preventScroll:true});
  },[page]);
  function load(view:SavedView){
    const p=new URLSearchParams(view.query);
    apply({q:p.get("q")??"",kind:p.get("kind")??"",sort:p.get("sort")??"tag",bucket:p.get("bucket")??"",
      warranty:warranty?p.get("warranty")??"":"",archived:p.get("archived")==="1",group:p.get("group")??"",
      tag:!view.hiddenColumns.includes("tag"),location:!view.hiddenColumns.includes("location"),
      check:!view.hiddenColumns.includes("check"),person:people&&p.get("showPerson")==="1",condition:p.get("showCondition")==="1"});
  }
  const filters=page==="Filters",saving=page==="Save";
  const title=filters?"Filter assets":saving?"Save current view":"Table columns";
  const kicker="Assets  /  "+site;
  return <div className="af-view-options" ref={header}>
    {page==="Views"?<ModuleIndex group="Assets" site={site} title="Saved views" count={data?.views.length}
      subtitle="Select a saved combination of filters and columns." primary="Save current view" run={()=>open("Save")}
      related={<>
        <FlowRow title="All equipment" detail="Remove filters" icon="box" onClick={()=>apply({...defaults,bucket:"equipment"})}/>
        <FlowRow title="Edit filters" detail="Change criteria" icon="filter18" onClick={()=>open("Filters")}/>
        <FlowRow title="Table columns" detail="Choose visible columns" icon="columns18" onClick={()=>open("Columns")}/>
      </>}>
      {feedback}
      {!data?fallback:!data.views.length?<p>No saved views for this site yet.</p>:data.views.map(view=>{
        const p=new URLSearchParams(view.query),bucket=p.get("bucket")??"";
        return <div className="af-view-row" key={view.id}>
          <FlowRow title={view.name} detail={site+" · "+(status[bucket]??"Assets")} icon="bookmark18" onClick={()=>load(view)}/>
          <Confirm disabled={busy} title="Delete view" accept={()=>save("view.delete",{id:view.id,lab},()=>void refresh())}>
            <p>Remove {view.name} from your list? Assets will stay unchanged.</p>
          </Confirm>
        </div>;
      })}
    </ModuleIndex>:<div className="af-wizard">
      <FlowHeading title={title} kicker={kicker} subtitle="Asset list"/>
      <div className="af-panels">
        <form className="af-panel" onSubmit={e=>{
          e.preventDefault();
          if(busy)return;
          if(!saving)return apply(v);
          const {q,kind,sort,bucket,archived,group,warranty}=v;
          save("view.save",{screen:"inventory",name,
            query:new URLSearchParams({lab,q,kind,sort,bucket,archived:archived?"1":"0",group,warranty,
              showPerson:people&&v.person?"1":"0",showCondition:v.condition?"1":"0"}).toString(),
            hiddenColumns:columns.filter(([key])=>!v[key]).map(([key])=>key)},()=>apply(v,"View saved."));
        }}>
          <h2>{filters?"Narrow the results":saving?"Name this view":"Choose visible columns"}</h2>
          {feedback}
          {saving?<Field label="View name" value={name} maxLength={60} required onChange={e=>rename(e.target.value)}/>:filters?<>
            <Field label="Site" value={site} readOnly/>
            <label className="ws-field">Category<select value={v.kind} onChange={e=>set({...v,kind:e.target.value,bucket:""})}>
              <option value="">All categories</option><option value="equipment">Equipment</option><option value="tool">Tools</option><option value="supply">Supplies</option>
            </select></label>
            <label className="ws-field">Condition<select value={v.bucket} onChange={e=>set({...v,bucket:e.target.value,archived:false})}>
              {Object.entries(status).filter(([key])=>!v.kind||v.kind==="equipment"||!key||key==="archived").map(([key,label])=><option key={key} value={key}>{label}</option>)}
            </select></label>
            <label className="ws-field">Sort by<select value={v.sort} onChange={e=>set({...v,sort:e.target.value})}>
              <option value="tag">Asset tag</option><option value="name">Name</option><option value="newest">Newest</option>
            </select></label>
            <label className="af-choice"><input type="checkbox" aria-label="Include archived items" checked={v.archived} onChange={e=>set({...v,archived:e.target.checked,bucket:""})}/>
              <span className="af-copy"><strong>Include archived items</strong><small>Show inactive records</small></span></label>
            {warranty&&<details><summary>Warranty</summary><label className="ws-field">Warranty<select value={v.warranty} onChange={e=>set({...v,warranty:e.target.value})}>
              <option value="">All</option><option value="soon">Ends within 30 days</option><option value="expired">Expired</option><option value="none">No end date</option>
            </select></label></details>}
            <button type="button" className="af-text" onClick={()=>open("Save")}>Save as a view</button>
          </>:<>
            {columns.filter(([key])=>key!=="person"||people).map(([key,label,hint])=><label key={key} className="af-choice">
              <input type="checkbox" aria-label={label} checked={v[key]} onChange={e=>set({...v,[key]:e.target.checked})}/>
              <span className="af-copy"><strong>{label}</strong><small>{hint}</small></span>
            </label>)}
            <label className="ws-field">Group by<select value={v.group} onChange={e=>set({...v,group:e.target.value})}>
              <option value="">No groups</option><option value="kind">Kind on this page</option><option value="location">Location on this page</option>
            </select></label>
          </>}
          <div className="ws-row">
            <button type="submit" className="ws-action ws-primary" disabled={busy||saving&&!name.trim()}>{saving?"Save view":filters?"Apply filters":"Apply columns"}</button>
            {filters&&<Button onClick={()=>apply({...v,q:"",kind:"",sort:"tag",bucket:"",warranty:"",archived:false})}>Clear filters</Button>}
            <Button disabled={busy} onClick={close}>Cancel</Button>
          </div>
        </form>
        <aside className="af-panel"><Glyph name="info"/><h2>Good to know</h2>
          <p>{saving?"Views are personal to this site. Using the same name replaces your previous view.":filters?
            "Condition groups apply to equipment at this site. Clearing filters keeps your original records.":"Column preferences change the table display. They do not edit any asset."}</p>
          <HelpLink/>
        </aside>
      </div>
    </div>}
    {page==="Views"&&<div><Button onClick={close}>Back to assets</Button></div>}
  </div>;
}
