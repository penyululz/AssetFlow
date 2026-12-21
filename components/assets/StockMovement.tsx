"use client";

import {useContext,useEffect,useRef,useState} from "react";
import type {Asset} from "./InventoryScreen";
import {FlowHeading,Glyph} from "../ui/FlowUI";
import {WorkspaceHelp} from "../shell/WorkspaceNav";
import {Button,Field} from "../ui/WorkspaceUI";
import {useWorkspaceWrite} from "../shell/WorkspaceData";

const pages={
  receive:{title:"Receive stock",heading:"Receive supplies",quantity:"Quantity received",note:"Reference",submit:"Record receipt",
    advice:"Use this form for supplies received outside a purchase order. Deliveries linked to an order are recorded against the order."},
  use:{title:"Record stock use",heading:"Issue supplies",quantity:"Quantity used",note:"Used for",submit:"Record usage",
    advice:"The stock balance changes by the amount used. Review the supply and quantity before saving."},
  dispose:{title:"Dispose of stock",heading:"Dispose of damaged stock",quantity:"Quantity",note:"Reason",submit:"Confirm disposal",
    advice:"Only dispose of the damaged units. A disposal creates an entry in the stock history."},
  adjust:{title:"Adjust stock",heading:"Correct the balance",quantity:"Counted",note:"Reason",submit:"Save adjustment",
    advice:"The correction and reason are kept alongside the original stock movements."},
} as const;

export type StockMode=keyof typeof pages;

export function StockMovement({item,mode,options=[item],select,close,saved}:{
  item:Asset;mode:StockMode;options?:Asset[];select?:(asset:Asset)=>void;close:()=>void;saved:(asset:Asset)=>void;
}){
  const page=pages[mode];
  const adjusting=mode==="adjust";
  const disposing=mode==="dispose";
  const subtracting=mode==="use"||disposing;
  const help=useContext(WorkspaceHelp);
  const heading=useRef<HTMLDivElement>(null);
  const {busy,save,feedback}=useWorkspaceWrite<{item:Asset}>();
  const [quantity,setQuantity]=useState(adjusting?String(item.quantity):"1");
  const [note,setNote]=useState("");
  const n=Number(quantity);
  const valid=quantity!==""&&Number.isInteger(n)&&n>=(adjusting?0:1)&&n<=1_000_000;
  const delta=adjusting?n-item.quantity:subtracting?-n:n;
  const balance=item.quantity+delta;
  const overdraw=valid&&balance<0;
  const remaining=disposing?balance+" "+(item.stockUnit||"units"):balance;
  const preview=adjusting?(delta>0?"+":"")+delta:remaining;
  useEffect(()=>{
    window.scrollTo(0,0);
    heading.current?.querySelector("h1")?.focus({preventScroll:true});
  },[]);
  const disabled=busy||!valid||overdraw||((adjusting||disposing)&&!note.trim())||(adjusting&&delta===0);
  return <div className={"af-wizard af-movement"+(disposing?" af-decision af-review-state af-disposal":"")} ref={heading}>
    <FlowHeading title={page.title} kicker={"Movement  /  "+item.labName} subtitle={disposing?"Attention required":adjusting?"Stock adjustment":"Stock movement"}/>
    <div className="af-panels">
      <form className="af-panel" onSubmit={event=>{
        event.preventDefault();
        if(disabled)return;
        save("stock."+mode,{itemId:item.id,expectedVersion:item.version,note,...(adjusting?{countedQuantity:n}:{quantity:n})},result=>saved(result.item));
      }}>
        {disposing&&<span className="af-tile"><Glyph name="warning26"/></span>}
        <h2>{page.heading}</h2>
        {mode==="receive"&&<label className="ws-field">Supply
          <select disabled={busy||!select} value={item.id} onChange={event=>{
            const next=options.find(o=>o.id===event.target.value);
            if(next)select?.(next);
          }}>
            {options.map(o=><option key={o.id} value={o.id}>{o.name}{options.some(other=>o.id!==other.id&&o.name===other.name)?" · "+o.tag:""}</option>)}
          </select>
        </label>}
        <dl>
          {mode!=="receive"&&<div><dt>{adjusting||disposing?"Item":"Supply"}</dt><dd>{item.name}</dd></div>}
          {!disposing&&<div><dt>{adjusting?"Expected":"Current balance"}</dt><dd>{item.quantity} {item.stockUnit}</dd></div>}
        </dl>
        <Field type="number" disabled={busy} required label={page.quantity} value={quantity} min={adjusting?0:1}
          max={subtracting?Math.min(item.quantity,1_000_000):1_000_000} onChange={event=>setQuantity(event.target.value)}/>
        <Field disabled={busy} required={adjusting||disposing} label={page.note} value={note} maxLength={300} onChange={event=>setNote(event.target.value)}/>
        <dl data-testid="balance-preview" aria-live="polite">
          <div><dt>{disposing?"Remaining":adjusting?"Adjustment":"New balance"}</dt>
            <dd>{!valid?"—":overdraw?"Only "+item.quantity+" available":preview}</dd>
          </div>
        </dl>
        {feedback}
        <div className="ws-row">
          <button type="submit" className={disposing?"ws-action af-danger":"af-primary"} disabled={disabled}>{page.submit}</button>
          <Button disabled={busy} onClick={close}>Cancel</Button>
        </div>
      </form>
      <aside className="af-panel"><Glyph name={disposing?"clipboard24":"info"}/><h2>{disposing?"What happens next":"Good to know"}</h2><p>{page.advice}</p>
        <button type="button" className="af-text af-wide" onClick={help}>Help centre</button>
      </aside>
    </div>
  </div>;
}
