"use client";
import {useEffect,useRef,useState} from "react";
import type {CustomField} from "@/lib/server/assets/custom-fields";
import type {Asset} from "./InventoryScreen";
import {FlowHeading,Glyph} from "../ui/FlowUI";
import {HelpLink} from "../shell/WorkspaceNav";
import {Button,Field,Problem} from "../ui/WorkspaceUI";
import {read} from "@/lib/client/api";
import {useWorkspaceData,useWorkspaceWrite} from "../shell/WorkspaceData";

type Options={types:{id:string;label:string}[];places:{id:string;path:string}[];fields:CustomField[]};
type Row={tag:string;assetNumber:string;serial:string};

/** L1-KB-001 gives L1-KB-002, L1-KB-003 and so on. A tag without a number at the end cannot continue. */
export function tagRun(first:string,count:number):string[]|null{
  const tag=first.trim();
  if(!tag)return Array.from({length:count},()=>"");
  const end=/^(.*?)(\d{1,9})$/.exec(tag);
  if(!end)return null;
  return Array.from({length:count},(_,i)=>end[1]+String(Number(end[2])+i).padStart(end[2]!.length,"0"));
}

/** Add 2 to 100 identical assets, 5:49. The list is checked before it is saved. All are saved, or none. */
export function AssetBatch({lab,site,close,saved}:{lab:string;site:string;close:()=>void;saved:()=>void}){
  const [checking,check]=useState(false);
  const [name,setName]=useState("");
  const [count,resize]=useState("2");
  const [first,start]=useState("");
  const [kind,setKind]=useState<"equipment"|"tool">("equipment");
  const [more,set]=useState({brand:"",model:"",location:"",placeId:""});
  const [type,classify]=useState("");
  const [custom,answer]=useState<Record<string,string>>({});
  const [rows,edit]=useState<Row[]>([]);
  const {data,fallback}=useWorkspaceData<Options>("/api/asset-options?lab="+lab+"&type="+type);
  const {busy,save,feedback}=useWorkspaceWrite<{items?:Asset[]}>();
  const root=useRef<HTMLDivElement>(null);
  const extra=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{
    window.scrollTo(0,0);
    root.current?.querySelector("h1")?.focus({preventScroll:true});
  },[checking]);
  const [finding,find]=useState(false);
  const [error,fail]=useState("");
  const total=Number(count);
  const enough=Number.isInteger(total)&&total>=2&&total<=100;
  const tags=tagRun(first,enough?total:2);
  async function review(){
    if(!data||!enough||!tags||finding)return;
    // Left blank, the next free tags are read now, so what is checked here is what is saved.
    let shown=tags;
    if(!first.trim()){
      find(true);fail("");
      try{shown=(await read<{tags?:string[]}>("/api/asset-options?"+new URLSearchParams({lab,type,kind,tags:String(total)}))).tags??[];}
      catch{fail("Could not get the next free tags. Check your connection and try again.");return;}
      finally{find(false);}
      if(shown.length!==total){fail("Not enough free tags were found. Enter the first tag yourself.");return;}
    }
    edit(shown.map((tag,i)=>({tag,assetNumber:rows[i]?.assetNumber??"",serial:rows[i]?.serial??""})));
    check(true);
  }
  function change(index:number,key:keyof Row,value:string){
    edit(rows.map((row,i)=>i===index?{...row,[key]:value}:row));
  }
  const text=(key:"brand"|"model"|"location",label:string)=><Field label={label} value={more[key]} onChange={e=>set({...more,[key]:e.target.value})}/>;
  return <div className={"af-wizard"+(checking?" af-batch-list":"")} ref={root}>
    <FlowHeading title="Add multiple assets" kicker={"Assets  /  "+site} subtitle="Asset register"/>
    <div className="af-panels">
      {checking?<form className="af-panel" onSubmit={e=>{
        e.preventDefault();
        if(!busy)save("item.batchCreate",{labId:lab,kind,tracking:"individual",name,...more,productTypeId:type,custom,rows},saved);
      }}>
        <h2>Check {rows.length} {name}</h2>
        {feedback}
        {rows.map((row,i)=><fieldset key={i} disabled={busy}><legend>Asset {i+1}</legend>
          <Field label="Asset tag" required maxLength={40} value={row.tag} onChange={e=>change(i,"tag",e.target.value)}/>
          <Field label="Serial number" value={row.serial} onChange={e=>change(i,"serial",e.target.value)}/>
          <Field label="Asset number" value={row.assetNumber} onChange={e=>change(i,"assetNumber",e.target.value)}/>
        </fieldset>)}
        <p>A problem in any row stops the whole save. If a tag is taken before you save, choose Back and review the list again.</p>
        <div className="ws-row">
          <button type="submit" className="af-primary" disabled={busy}>{busy?"Saving…":"Save "+rows.length+" assets"}</button>
          <Button disabled={busy} onClick={()=>check(false)}>Back</Button>
        </div>
      </form>:<form className="af-panel" onSubmit={e=>{e.preventDefault();void review();}}
        onInvalid={e=>{if(extra.current?.contains(e.target as Node))extra.current.open=true;}}>
        <h2>Add identical equipment</h2>
        <Field label="Item name" required maxLength={120} value={name} onChange={e=>setName(e.target.value)}/>
        <Field label="Site" readOnly value={site}/>
        <Field label="Quantity" type="number" required min={2} max={100} value={count} onChange={e=>resize(e.target.value)}/>
        <Field label="First tag" placeholder="Automatic" maxLength={40} value={first} onChange={e=>start(e.target.value)} aria-invalid={!tags}/>
        {!tags&&<p role="alert">End the first tag with a number, for example L1-KB-001. Leave it blank for automatic tags.</p>}
        {!data&&fallback}
        <Problem message={error}/>
        <div className="ws-row">
          <button type="submit" className="af-primary" disabled={!data||!tags||finding}>Review list</button>
          <Button onClick={close}>Cancel</Button>
        </div>
        <details ref={extra} open={data?.fields.some(f=>f.required)?true:undefined}><summary>More details</summary><div className="ws-stack">
          <label className="ws-field">Asset kind<select value={kind} onChange={e=>setKind(e.target.value as typeof kind)}>
            <option value="equipment">Equipment</option><option value="tool">Tool</option></select></label>
          {text("brand","Brand")}{text("model","Model")}
          <label className="ws-field">Place<select value={more.placeId} onChange={e=>set({...more,placeId:e.target.value})}>
            <option value="">Unknown</option><option value="site">Anywhere in the site</option>
            {data?.places.map(p=><option key={p.id} value={p.id}>{p.path}</option>)}</select></label>
          {text("location","Location details")}
          <label className="ws-field">Product type<select value={type} onChange={e=>{classify(e.target.value);answer({});}}>
            <option value="">Unclassified</option>{data?.types.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
          {data?.fields.map(f=>["yes_no","choice"].includes(f.kind)?<label className="ws-field" key={f.id}>{f.label}
            <select required={f.required} value={custom[f.id]??""} onChange={e=>answer({...custom,[f.id]:e.target.value})}><option value="">Choose</option>
              {(f.kind==="yes_no"?["yes","no"]:f.choices).map(c=><option key={c}>{c}</option>)}</select></label>:
            <Field key={f.id} label={f.label} required={f.required} type={f.kind==="date"?"date":"text"} value={custom[f.id]??""}
              onChange={e=>answer({...custom,[f.id]:e.target.value})}/>)}
        </div></details>
      </form>}
      <aside className="af-panel"><Glyph name="info"/><h2>Good to know</h2>
        <p>{checking?"These are the tags the assets will get. Check them, and add serial numbers, before saving.":"Leave First tag blank to use the next free tags. You see and check them before anything is saved."}</p>
        <HelpLink/>
      </aside>
    </div>
  </div>;
}
