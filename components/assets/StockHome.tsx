"use client";
import {useState} from "react";

import { FlowHeading, FlowPanel, FlowRow } from "../ui/FlowUI";
import {locationLabel} from "@/lib/domain/whole-site";
import {useWorkspaceData} from "../shell/WorkspaceData";
import type {Asset} from "./InventoryScreen";
import {StockMovement,type StockMode} from "./StockMovement";
import {Button} from "../ui/WorkspaceUI";

export function StockHome({lab,write,create,addLocalSupply}:{lab:string;write:boolean;create:boolean;addLocalSupply?:()=>void}){
  const local=!!addLocalSupply;
  const [cursor,go]=useState("");
  const [mode,choose]=useState<StockMode>();
  const [item,select]=useState<Asset>();
  const [notice,tell]=useState("");
  const {data,refresh,fallback}=useWorkspaceData<{items:Asset[];total:number;nextCursor:string|null}>("/api/inventory?kind=supply&lab="+lab+"&cursor="+cursor);
  const prompt="Manage consumables by quantity.";
  const receive=()=>{choose("receive");tell("");};
  const rows=data?.items.filter(i=>i.tracking==="stock");
  if(write&&item&&mode){
    const close=()=>{select(undefined);choose(undefined);void refresh();};
    return <StockMovement item={item} key={item.id} select={select} mode={mode}
      options={rows?.filter(i=>!i.archived&&i.lifecycle==="active"&&!i.inTransit)??[item]}
      close={close} saved={asset=>{tell(asset.name+" updated.");close();}}/>;
  }
  return <>
    <FlowHeading title="Stock and supplies" kicker={"Resources / "+(data?.items[0]?.labName??"Stock")} subtitle={prompt}
      action={write&&!!rows?.length&&<Button primary onClick={receive}>Receive stock</Button>}/>
    {notice&&<p role="status">{notice}</p>}
    <div className="af-panels">
      <FlowPanel title={mode?"Choose a supply":"Stock and supplies"} aside={<small>{data?.total}</small>}>
        {mode&&<div className="ws-row"><strong>{{use:"Record usage",adjust:"Adjust balance",dispose:"Dispose of stock",receive:"Receive stock"}[mode]}</strong><Button onClick={()=>choose(undefined)}>Cancel</Button></div>}
        {!data&&fallback}
        {rows?.map(i=><FlowRow key={i.id} title={i.name} icon="stack" detail={[locationLabel(i),i.quantity+" "+(i.stockUnit||"units")].join(" · ")}
          href={mode&&!i.archived&&i.lifecycle==="active"&&!i.inTransit?undefined:"/inventory/"+i.id+(local?"":"?lab="+lab+"&ledger=1")}
          onClick={()=>select(i)}/>)}
        {data&&!rows?.length&&<p>No supplies here yet.</p>}
        {!!cursor&&<Button onClick={()=>go("")}>First page</Button>}
        {data?.nextCursor&&<Button onClick={()=>go(data.nextCursor!)}>More supplies</Button>}
      </FlowPanel>
      <div className="af-stack">
        <FlowPanel title="Related actions">
          {write&&!!rows?.length&&<>
            <FlowRow icon="minus" title="Record usage" detail="Issue supplies" onClick={()=>choose("use")}/>
            <FlowRow icon="pencil" title="Adjust balance" detail="Correct a stock count" onClick={()=>choose("adjust")}/>
            <FlowRow icon="trash" title="Dispose of stock" detail="Record damaged units" onClick={()=>choose("dispose")}/>
          </>}
          {create&&!local&&<FlowRow icon="box" title="Add supply" detail="Start a new stock record" href={"/inventory?lab="+lab+"&add=1&kind=supply"}/>}
          {(!write||!rows?.length)&&<FlowRow icon="box" title="View assets" href={"/inventory?lab="+lab}/>}
        </FlowPanel>
      </div>
    </div>
    {create&&addLocalSupply&&<button type="button" className="button" onClick={addLocalSupply}>Add a supply</button>}
  </>;
}
