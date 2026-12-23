"use client";

import {HelpLink} from "../shell/WorkspaceNav";
import {useEffect,useRef,useState} from "react";
import type {Asset} from "./InventoryScreen";
import type {Kind} from "@/lib/domain/tags";
import type {CustomField} from "@/lib/server/assets/custom-fields";
import {FlowHeading,Glyph} from "../ui/FlowUI";
import {Field,Button} from "../ui/WorkspaceUI";
import {locationLabel} from "@/lib/domain/whole-site";
import {useWorkspaceData,useWorkspaceWrite} from "../shell/WorkspaceData";

const steps=[
  ["Choose an item type","What are you adding?","Enter details","Track an individual item by its tag or add identical items together. Supplies use a stock balance."],
  ["Enter asset details","Identify the equipment","Choose location","Use a name staff will recognise. Choose a product type to see its extra fields."],
  ["Assign a location","Where is it kept?","Review asset","The person responsible for an asset can be different from the person borrowing it."],
  ["Review new asset","Check the new record","Save asset","Check the tag before saving. A new item needs a condition assessment before it can be shown as working."]
] as const;
type Options={types:{id:string;label:string}[];places:{id:string;path:string}[];fields:CustomField[];people:{id:string;name:string}[]|null;tags?:string[]};
const options=[["equipment","Equipment","Computer, projector or printer"],["tool","Tool","Hand tools and test devices"],["supply","Supply","Items counted as stock"]] as const;

export function AssetWizard({lab,site,close,batch,saved,start}:{start?:Kind;lab:string;site:string;close:()=>void;batch:()=>void;saved:()=>void}){
  // Opened for one kind, such as from Stock, the first question is already answered.
  const [step,go]=useState(start?1:0);
  const [title,question,next,help]=steps[step]!;
  const [kind,pick]=useState<Kind>(start??"equipment");
  const [type,classify]=useState("");
  const [group,track]=useState(false);
  const [place,locate]=useState("");
  const [person,assign]=useState("");
  const [review,show]=useState<Record<string,string>>({});
  const heading=useRef<HTMLHeadingElement>(null);
  const {data,fallback}=useWorkspaceData<Options>("/api/asset-options?lab="+lab+"&type="+type+"&kind="+kind+"&tags=1");
  const [registered,finish]=useState<Asset>();
  const {busy,save,feedback}=useWorkspaceWrite<{item:Asset}>();
  const supply=kind==="supply";
  useEffect(()=>{heading.current?.focus({preventScroll:true});window.scrollTo(0,0);},[step]);
  const info=Object.entries({
    Name:review.name,"Asset tag":review.tag||(data?.tags?.[0]?data.tags[0]+" (next free tag)":"Automatic"),Site:site,
    Place:[place==="site"?"Anywhere in the site":data?.places.find(p=>p.id===place)?.path,review.location].filter(Boolean).join(" · ")||"Unknown",
    ...(data?.people?{"In charge":data.people.find(p=>p.id===person)?.name??"Unassigned"}:{}),
    ...((group||supply)?{Quantity:[review.quantity,review.unit].filter(Boolean).join(" ")}:{Condition:"Not checked yet"})
  });
  if(registered)return <div className="af-wizard">
    <FlowHeading title={supply?"Supply registered":"Asset registered"} kicker={"Assets  /  "+site} subtitle="Saved"/>
    <div className="af-panels">
      <section className="af-panel">
        <span className="af-tile"><Glyph name="check"/></span>
        <h2 role="status">{registered.tag} registered</h2>
        <dl><div><dt>Asset</dt><dd>{registered.name}</dd></div>
          <div><dt>Site</dt><dd>{site}</dd></div>
          <div><dt>Location</dt><dd>{locationLabel(registered)}</dd></div>
        </dl>
        <div className="ws-row">
          <a className="ws-action ws-primary" href={"/inventory?lab="+lab+"&add=1"+(supply?"&kind=supply":"")}>Add another</a>
          {supply?<a className="ws-action" href={"/inventory?lab="+lab+"&view=stock"}>View stock</a>:<Button onClick={saved}>View assets</Button>}
        </div>
      </section>
      <aside className="af-panel"><Glyph name="clipboard"/><h2>What happens next</h2>
        <p>{supply?"Use Stock to record receipts and usage.":"Your item has been added. Record its condition before handing it to a borrower."}</p>
        <a className="af-text" href={"/inventory/"+registered.id+"?lab="+lab}>Open asset</a>
        <HelpLink/>
      </aside>
    </div>
  </div>;
  return <div className="af-wizard">
    <FlowHeading title={title} kicker={"Assets  /  "+site} subtitle={supply?"Add a supply":"Add an asset"}/>
    <div className="af-meter">
      <strong>{supply?"Add a supply":"Add an asset"}</strong><span>Step {step+1} of 4</span>
      <div>{steps.map(([label],i)=><i data-done={i<=step} key={label}/>)}</div>
    </div>
    <div className="af-panels">
      <form className="af-panel" onSubmit={e=>{
        e.preventDefault();
        if(busy||!data)return;
        if(step<3){
          if(step===2)show(Object.fromEntries(Array.from(new FormData(e.currentTarget),([k,v])=>[k,String(v).trim()])));
          go(step+1);return;
        }
        const {name,tag,location,serial,assetNumber,brand,model,quantity,unit}=review;
        save("item.create",{labId:lab,name,tag,location,serial,assetNumber,brand,model,kind,tracking:group?"group":"individual",
          ...(supply||group?{quantity:Number(quantity)}:{}),stockUnit:supply?unit:"",productTypeId:type,placeId:place,
          ...(person?{personId:person}:{}),custom:Object.fromEntries(data.fields.map(f=>[f.id,review[f.id]??""]))},result=>{finish(result.item);window.scrollTo(0,0);});
      }}>
        <h2 ref={heading} tabIndex={-1}>{step===1&&kind!=="equipment"?"Identify the "+kind:question}</h2>
        {feedback}
        {step===0&&<>
          {options.map(([key,label,hint])=><label className="af-choice" key={key}>
            <input type="radio" name="kind" checked={kind===key} value={key} onChange={()=>{pick(key);track(false);classify("");}}/>
            <span className="af-copy"><strong>{label}</strong><small>{hint}</small></span>
          </label>)}
          <button type="button" className="af-text" onClick={batch}>Add several at once</button>
        </>}
        {/* Keep inputs mounted between steps for Back and for the final review. */}
        <div className="ws-stack" hidden={step!==1}>
          <Field name="name" label={supply?"Supply name":"Asset name"} maxLength={120} required pattern=".*\S.*"/>
          <label className="ws-field">Product type<select value={type} onChange={e=>classify(e.target.value)}>
            <option value="">Unclassified</option>{data?.types.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}
          </select></label>
          <Field name="brand" label="Brand"/>
          <Field name="serial" label="Serial number"/>
          {supply?<Field label="Stock unit" name="unit" required placeholder="For example box, metre or piece"/>:<label><input type="checkbox" checked={group} onChange={e=>track(e.target.checked)}/> Track identical units together</label>}
          {(group||supply)&&<Field type="number" min={supply?0:1} name="quantity" label={supply?"How many you have now":"Quantity"} required defaultValue={1}/>}
          {data?.fields.map(f=>["yes_no","choice"].includes(f.kind)?<label className="ws-field" key={f.id}>{f.label}
            <select name={f.id} required={f.required}><option value="">Choose</option>
              {(f.kind==="yes_no"?["yes","no"]:f.choices).map(c=><option key={c}>{c}</option>)}</select></label>:
            <Field key={f.id} label={f.label} name={f.id} required={f.required} type={f.kind==="date"?"date":"text"}/>)}
          <details><summary>More details</summary><Field name="model" label="Model"/><Field name="assetNumber" label="Asset number"/></details>
        </div>
        <div className="ws-stack" hidden={step!==2}>
          <Field label="Site" value={site} readOnly/>
          <label className="ws-field">Room or storage<select value={place} onChange={e=>locate(e.target.value)}>
            <option value="">Unknown</option><option value="site">Anywhere in the site</option>
            {data?.places.map(p=><option key={p.id} value={p.id}>{p.path}</option>)}
          </select></label>
          <Field name="location" label="Spot in the room" placeholder="Optional, for example shelf 2"/>
          <Field name="tag" label="Asset tag" placeholder="Automatic"/>
          {data?.people&&<label className="ws-field">Person in charge<select value={person} onChange={e=>assign(e.target.value)}>
            <option value="">Unassigned</option>{data.people.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
          </select></label>}
        </div>
        {!data&&fallback}
        {step===3&&<dl>{info.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
        <div className="ws-row">
          <button type="submit" formNoValidate={step===0} className="ws-action ws-primary" disabled={!data||busy}>{next}</button>
          <Button disabled={busy} onClick={()=>step?go(step-1):close()}>{step?"Back":"Cancel"}</Button>
        </div>
      </form>
      <aside className="af-panel"><Glyph name="info"/><h2>Good to know</h2><p>{help}</p>
        <HelpLink/>
      </aside>
    </div>
  </div>;
}
