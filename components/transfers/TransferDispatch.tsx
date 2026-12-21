"use client";

import {useContext,useEffect,useRef,useState} from "react";
import type {InventoryPage,ItemRow,LabRef,TransferOrder} from "@/lib/client/types";
import {WorkspaceHelp} from "../shell/WorkspaceNav";
import {useWorkspaceData,useWorkspaceWrite} from "../shell/WorkspaceData";
import {Button,Field} from "../ui/WorkspaceUI";
import {FlowHeading,Glyph} from "../ui/FlowUI";

type DispatchItem=Pick<ItemRow,"id"|"tag"|"name"|"tracking"|"quantity"|"stockUnit"|"version">;
type Selection={item:DispatchItem;count:string};
export type RegisterTransfer={items:DispatchItem[];cancel:()=>void;sent:(order:TransferOrder)=>void};
function selection(item:DispatchItem):Selection{
  return {item,count:item.tracking==="group"?String(item.quantity):"1"};
}
type Props={initialItems?:DispatchItem[];loadError:string|null;reload:()=>void;lab:string;site:string;destinations:LabRef[];onClose:()=>void;onSent:(order:TransferOrder)=>void};

export function TransferDispatch({initialItems,loadError,reload,lab,site,destinations,onClose,onSent}:Props){
  const help=useContext(WorkspaceHelp);
  const [destination,choose]=useState("");
  const [query,find]=useState(()=>new URLSearchParams(location.hash.slice(1)).get("tag")?.slice(0,80)??"");
  const [term,search]=useState(query);
  const [picked,pick]=useState<Selection[]>(()=>initialItems?.map(selection)??[]);
  const [note,edit]=useState("");
  const [preview,show]=useState(false);
  const root=useRef<HTMLDivElement>(null);
  const {data,fallback,refresh}=useWorkspaceData<InventoryPage>("/api/inventory?lab="+lab+"&q="+encodeURIComponent(term)+"&sort=tag");
  const {busy,feedback,save}=useWorkspaceWrite<{transfer:TransferOrder}>(()=>{show(false);void refresh();});
  useEffect(()=>{
    const timer=setTimeout(()=>search(query),200);
    return ()=>clearTimeout(timer);
  },[query]);
  useEffect(()=>{
    window.scrollTo(0,0);
    root.current?.querySelector("h1")?.focus({preventScroll:true});
  },[preview]);
  const choices=destinations.filter(s=>s.id!==lab);
  const target=choices.find(s=>s.id===destination);
  const available=data?.items.filter(i=>!i.inTransit&&i.quantity>0&&!picked.some(p=>p.item.id===i.id)).slice(0,12);
  const valid=!loadError&&!!target&&picked.length>0&&picked.every(p=>/^[1-9]\d*$/.test(p.count)&&Number(p.count)<=p.item.quantity);
  return <div className="af-wizard af-resolve af-dispatch" ref={root}>
    <FlowHeading title={preview?"Preview receipt":"Dispatch equipment"} kicker={"Movement  /  "+site}/>
    <div className="af-meter">
      <strong>Transfer equipment</strong><span>Step 1 of 3</span>
      <div><i data-done="true"/><i data-done="false"/><i data-done="false"/></div>
    </div>
    <div className="af-panels">
      <form className="af-panel" onSubmit={event=>{
        event.preventDefault();
        if(!valid||busy)return;
        const lines=picked.map(({item,count})=>({itemId:item.id,expectedVersion:item.version,
          quantity:item.tracking==="individual"?undefined:Number(count)}));
        save("transfer.dispatch",{fromLabId:lab,toLabId:destination,note,lines},result=>onSent(result.transfer));
      }}>
        <h2>{preview?"Check the transfer":"Send equipment to a site"}</h2>
        {loadError&&<div role="alert" className="af-advice">
          <span>Could not refresh the destinations. Check the list before dispatching.</span>
          <Button disabled={busy} onClick={reload}>Refresh destinations</Button>
        </div>}
        {preview?<dl>
          <div><dt>Origin</dt><dd>{site}</dd></div>
          <div><dt>Destination</dt><dd>{target?.name}</dd></div>
          {picked.map(({item,count})=><div key={item.id}><dt>{item.tag} · {item.name}</dt><dd>{count} {item.stockUnit}</dd></div>)}
          {note&&<div><dt>Note</dt><dd>{note}</dd></div>}
          <div><dt>Reference</dt><dd>Assigned on dispatch</dd></div>
        </dl>:<>
          <Field label="Origin" readOnly value={site}/>
          <label className="ws-field">Destination
            <select value={destination} onChange={event=>choose(event.target.value)} disabled={busy} required>
              <option value="">Choose a site</option>
              {choices.map(s=><option key={s.id} value={s.id}>{s.code} – {s.name}</option>)}
            </select>
          </label>
          {!loadError&&!choices.length&&<p role="status">There are no other active sites to send to.</p>}
          <Field label="Item" type="search" id="transfer-find" disabled={busy} value={query}
            onChange={e=>find(e.target.value)} onKeyDown={e=>{if(e.key==="Enter")e.preventDefault();}} placeholder="Name, tag or serial"/>
          {query!==term?<p role="status">Searching…</p>:!available?fallback:
            available.length?<div>{available.map(item=><div key={item.id} className="af-dispatch-line">
              <span>{item.tag} · {item.name}</span>
              <Button disabled={busy||picked.length>=100} aria-label={"Add "+item.name+" "+item.tag} onClick={()=>{
                pick([...picked,selection(item)]);
                find("");
              }}>Add</Button>
            </div>)}</div>:!picked.length&&<p>No available items match.</p>}
          {picked.map(({item,count})=><div key={item.id} className="af-dispatch-picked">
            <div className="af-dispatch-line">
              <strong>{item.tag} · {item.name}</strong>
              <Button disabled={busy} aria-label={"Remove "+item.name+" "+item.tag} onClick={()=>pick(picked.filter(p=>p.item.id!==item.id))}>Remove</Button>
            </div>
            <Field type="number" label={picked.length===1?"Quantity":"Quantity · "+item.tag}
              min={1} max={item.quantity} value={count} readOnly={item.tracking==="individual"} required disabled={busy}
              onChange={e=>pick(picked.map(p=>p.item.id===item.id?{item,count:e.target.value}:p))}/>
          </div>)}
          {picked.length>=100&&<p role="status">A transfer can contain up to 100 items.</p>}
          <Field label="Note (optional)" value={note} disabled={busy} onChange={e=>edit(e.target.value)}/>
          <button type="button" disabled={!valid||busy} className="af-text" onClick={()=>show(true)}>Preview receipt</button>
        </>}
        {feedback}
        <div className="ws-row">
          <button className="af-primary" type="submit" disabled={busy||!valid}>Dispatch items</button>
          <Button disabled={busy} onClick={()=>preview?show(false):onClose()}>{preview?"Edit transfer":"Cancel"}</Button>
        </div>
      </form>
      <aside className="af-panel"><Glyph name="info"/><h2>Good to know</h2>
        <p>The equipment remains in transit until the receiving site confirms what arrived. The reference is assigned when you dispatch the items.</p>
        <button type="button" className="af-text af-wide" onClick={help}>Help centre</button>
      </aside>
    </div>
  </div>;
}
