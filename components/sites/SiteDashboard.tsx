"use client";
import {useState} from "react";
import {formatDate} from "@/lib/client/format";
import type {dashboard} from "@/lib/server/reports/dashboard";
import {useWorkspaceData} from "../shell/WorkspaceData";
import {Card,Field,Button} from "../ui/WorkspaceUI";

export function SiteDashboard({lab}:{lab:string}){
  const [from,start]=useState(""),[to,end]=useState("");
  const {data:d,fallback,refresh}=useWorkspaceData<Awaited<ReturnType<typeof dashboard>>>(
    "/api/dashboard?lab="+lab+(from?"&from="+from:"")+(to?"&to="+to:""));
  const site="?lab="+lab;
  return <section className="ws-stack" data-testid="dashboard" aria-label="Site dashboard">
    <Card title="Activity by date">
      <div className="ws-row">
        <Field label="From" type="date" value={from||d?.from||""} onChange={e=>start(e.target.value)}/>
        <Field label="Through" type="date" value={to||d?.to||""} onChange={e=>end(e.target.value)}/>
        <Button onClick={()=>{start("");end("");void refresh();}}>This month</Button>
      </div>
      {!d?fallback:<>
        <p className="ws-sub">Both dates included · {d.zone}</p>
        {d.weeks && <details>
          <summary>Average weekly availability · {d.availability?.meanPercent==null?"Unavailable":d.availability.meanPercent+"%"} · {d.availability?.weeksCounted} of {d.weeks.length} weeks</summary>
          <p>Each submitted week counts once. Missing figures are excluded.</p>
          {d.weeks.map(w=><div key={w.weekEnding} className="ws-row">
            <span>{w.weekEnding}</span>
            {w.percent===null?<span>Unavailable</span>:<><meter min={0} max={100} value={w.percent} aria-label={"Availability "+w.weekEnding}/><span>{w.percent}%</span></>}
            <span>{w.status.replaceAll("_"," ")}</span>
            {w.inspectionId && w.revision && <a href={"/reports/"+w.inspectionId+site+"&revision="+w.revision}>Open {w.ref}</a>}
          </div>)}
        </details>}
        {d.overdue && <details><summary>Overdue repairs at period end · {d.overdue.length}</summary>
          {d.overdue.map(o=><p key={o.ref}>{o.ref} · {o.title} · Due {o.dueDate}</p>)}
        </details>}
        {d.requests && <details><summary>My loan requests · {d.requests.length}</summary>
          <p>Submitted in this period, with current status.</p>
          {d.requests.map(r=><p key={r.ref}>{r.ref} · {r.status}</p>)}
          <a href={"/checkouts"+site}>Open loans</a>
        </details>}
      </>}
    </Card>
    {d && (d.inventory || d.purchases || d.downtime) && <Card title={"Current site totals · "+formatDate(d.today)}>
      {d.inventory && <details><summary>Equipment records · {d.inventory.length}</summary>
        <p>Units · {d.units}</p>
        <p>Active equipment and tools, including grouped units. Supplies are excluded.</p>
        {d.inventory.map(r=><a className="ws-entry" key={r.id} href={"/inventory/"+r.id+site}>{r.tag} · {r.name} · {r.quantity} units</a>)}
      </details>}
      {d.downtime && <details><summary>Repairs with active downtime · {d.downtime.length}</summary>
        {d.downtime.map(o=><a className="ws-entry" key={o.id} href={"/maintenance/"+o.id+site}>{o.tag} · {o.title}</a>)}
      </details>}
      {d.purchases && <details><summary>Purchases awaiting my review · {d.purchases.length}</summary>
        {d.purchases.map(p=><a className="ws-entry" key={p.id} href={"/purchases"+site+"&id="+p.id}>{p.ref}</a>)}
      </details>}
    </Card>}
  </section>;
}
