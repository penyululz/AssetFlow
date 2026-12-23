"use client";
import {useContext,useEffect,useRef,useState} from "react";
import {upload} from "@/lib/client/api";
import type {WeekRow} from "@/lib/client/types";
import {Button,Problem} from "../ui/WorkspaceUI";
import {useWorkspaceData,useWorkspaceWrite} from "../shell/WorkspaceData";
import {FlowHeading,Glyph} from "../ui/FlowUI";
import {WorkspaceHelp} from "../shell/WorkspaceNav";

type Props={item:WeekRow["item"];site:string;lab:string;inspection:{id:string;version:number};editable:boolean;refresh:()=>Promise<void>;close:()=>void};
type Findings={options:{id:string;label:string;field:string}[];raise:boolean;assessments:{ref:string;notes:string;conditions:string;attachments:{fileId:string;name:string}[]}[]};

export function WeeklyFinding({item,lab,site,inspection,editable,refresh,close}:Props){
  const {data,fallback,refresh:reload}=useWorkspaceData<Findings>("/api/items/"+item.id+"/assessments?inspection="+inspection.id);
  const {save,busy,feedback}=useWorkspaceWrite<{ref:string;issue:string|null}>();
  const [type,setType]=useState(""),[quantity,count]=useState("1"),[notes,describe]=useState("");
  const [choices,setChoices]=useState<Record<string,string>>({});
  const [file,select]=useState<File>(),[loading,working]=useState(false),[raise,track]=useState(false);
  const [message,show]=useState(""),[error,fail]=useState("");
  const root=useRef<HTMLDivElement>(null);
  const attachment=useRef<HTMLInputElement>(null);
  const evidence=useRef<HTMLDetailsElement>(null);
  const finding=useRef<HTMLSelectElement>(null);
  const affected=useRef<HTMLInputElement>(null);
  const help=useContext(WorkspaceHelp);
  useEffect(()=>{
    window.scrollTo(0,0);
    root.current?.querySelector("h1")?.focus({preventScroll:true});
  },[]);
  const pending=busy||loading;
  const validCount=Number.isInteger(Number(quantity))&&Number(quantity)>0&&Number(quantity)<=item.quantity;
  async function record(){
    if(pending||!editable||!notes.trim())return;
    if(!type||!validCount){
      fail(!type?"Choose a finding type.":"Enter a whole number from 1 to "+item.quantity+".");
      if(!type)finding.current?.focus();
      else affected.current?.focus();
      return;
    }
    working(true);fail("");show("");
    try{
      const fileId=file?(await upload(file,"assessment",lab)).id:undefined;
      save("inspection.finding",{inspectionId:inspection.id,expectedVersion:inspection.version,itemId:item.id,
        ...choices,quantity:Number(quantity),notes,issueTypeId:type,raise,fileId},result=>{
        show("Saved "+result.ref+(result.issue?" · Issue "+result.issue:""));
        if(attachment.current)attachment.current.value="";
        describe("");setChoices({});setType("");select(undefined);track(false);count("1");
        if(evidence.current)evidence.current.open=true;
        void reload();void refresh();
      });
    }catch{fail("Could not upload the evidence. Choose a photo or PDF and retry.");}
    finally{working(false);}
  }
  function choice(field:string,label:string,key:string){
    return <label className="ws-field">{label}
      <span className="af-condition-select">
        <select disabled={pending} value={choices[key]??""} onChange={e=>{
          const next={...choices};if(e.target.value)next[key]=e.target.value;else delete next[key];setChoices(next);
        }}>
          <option value="">Not recorded</option>
          {data?.options.filter(o=>o.field===field).map(o=><option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
        <Glyph name="down"/>
      </span>
    </label>;
  }
  return <div className="af-wizard af-week af-review-state af-finding" ref={root}>
    <FlowHeading title={editable?"Record an assessment":"Assessment and evidence"} kicker={"Inspections  /  "+site} subtitle="Condition assessment"/>
    <div className="af-panels">
      {!data?<div>{fallback}<Button onClick={close}>Back to inspection</Button></div>:
        <form className="af-panel" noValidate onSubmit={event=>{event.preventDefault();void record();}}>
          <h2>{editable?"Check this "+(item.tag.includes("-PC-")?"computer":item.kind):item.name}</h2>
          <dl><div><dt>Asset</dt><dd title={item.name}>{item.tag}</dd></div></dl>
          {editable&&<>
            <label className="ws-field">Finding type<select ref={finding} required disabled={pending} value={type} onChange={e=>{setType(e.target.value);fail("");}}>
              <option value="">Choose a finding</option>
              {data.options.filter(o=>o.field==="issue_types").map(o=><option key={o.id} value={o.id}>{o.label}</option>)}
            </select></label>
            {item.quantity>1&&<label className="ws-field">Affected units<input ref={affected} type="number" min={1} max={item.quantity} disabled={pending} value={quantity} onChange={e=>{count(e.target.value);fail("");}}/></label>}
            {choice("functional_condition","Functional condition","functionalConditionId")}
            {choice("physical_condition","Physical condition","physicalConditionId")}
            <label className="ws-field">Observation
              <textarea rows={1} required value={notes} maxLength={300} disabled={pending} onChange={e=>describe(e.target.value)}/>
            </label>
            {choice("recommendation","Recommendation","recommendationId")}
            {data.raise&&<label className="af-choice"><input type="checkbox" disabled={pending} checked={raise} onChange={e=>track(e.target.checked)}/>
              <span className="af-copy"><strong>Create an issue for this finding</strong><small>Tracks the problem until someone closes it.</small></span></label>}
          </>}
          <details ref={evidence} open={!editable||undefined}>
            <summary>Photos and earlier assessments{data.assessments.length>0&&" ("+data.assessments.length+")"}</summary>
            <div className="ws-stack">
              {editable&&<>
                <label className="ws-field">Photo or PDF<input ref={attachment} type="file" disabled={pending} accept="image/jpeg,image/png,application/pdf" onChange={e=>select(e.target.files?.[0])}/></label>
              </>}
              {!editable&&!data.assessments.length&&<p>No assessments for this inspection.</p>}
              {data.assessments.map(a=><div key={a.ref}><strong>{a.ref}</strong> {a.notes}<p>{a.conditions}</p>
                {a.attachments.map(f=><p key={f.fileId}><a href={"/api/files/"+f.fileId} download>{f.name}</a></p>)}</div>)}
            </div>
          </details>
          <Problem message={error}/>{feedback}{message&&<p role="status">{message}</p>}
          <div className="ws-row">
            <button type="submit" hidden={!editable} className="af-primary" disabled={pending||!editable||!notes.trim()}>Save assessment</button>
            <Button disabled={pending} onClick={close}>Back to inspection</Button>
          </div>
        </form>}
      <aside className="af-panel"><Glyph name="info24"/><h2>Good to know</h2>
        <p>The most recent assessment or weekly inspection informs availability. Keep the inspection date and evidence together.</p>
        <button type="button" className="af-text af-wide" onClick={help}>Help centre</button>
      </aside>
    </div>
  </div>;
}
