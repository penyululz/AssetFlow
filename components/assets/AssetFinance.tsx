"use client";
import {useState} from "react";
import type {getFinance,listReplacements} from "@/lib/server/assets/finance";
import {Button,Card,Field,Problem} from "../ui/WorkspaceUI";
import {useWorkspaceData,useWorkspaceWrite} from "../shell/WorkspaceData";

type Detail=Awaited<ReturnType<typeof getFinance>> & {edit:boolean;defaultCurrency:string};
const decimal=(value:string|number)=>{const s=String(value).padStart(3,"0");return s.slice(0,-2)+"."+s.slice(-2);};
const minor=(s:string)=>/^\d+(\.\d{1,2})?$/.test(s)?Number(s.split(".")[0]+(s.split(".")[1]??"").padEnd(2,"0")):NaN;
const methods={none:"No depreciation",straight_line:"Straight line",double_declining:"Double declining"};

export function AssetFinance({id,active}:{id:string;active:boolean}){
  const [day,date]=useState(""),[revision,select]=useState("");
  const [editing,edit]=useState(false);
  const {data,refresh,fallback}=useWorkspaceData<Detail>("/api/finance?item="+id+(day?"&asOf="+day:"")+(revision?"&revision="+revision:""));
  const value=data?.selected?.valuation,plan=data?.selected?.replacement,amount=data?.calculation;
  return <div className="ws-stack">
    <Card title="Valuation">
      <div className="ws-row">
        <Field type="date" label="As of" disabled={editing} value={day||data?.asOf||""} onChange={e=>{date(e.target.value);select("");}}/>
        <label className="ws-field">Revision<select disabled={editing} value={revision} onChange={e=>select(e.target.value)}>
          <option value="">Latest effective</option>
          {data?.history.filter(h=>h.effectiveFrom<=data.asOf).map(h=><option key={h.version} value={h.version}>{h.effectiveFrom} · v{h.version}</option>)}
        </select></label>
        {(day||revision) && <Button disabled={editing} onClick={()=>{date("");select("");}}>Today</Button>}
      </div>
      {!data?fallback:<>
        {data.quantityChanged && <p role="status">Quantity has changed since this revision. Review the whole group before updating.</p>}
        {value && amount?<div className="ws-stack">
          <strong>Book value · {amount.currency} {decimal(amount.bookValueMinor)}</strong>
          <p>Original cost {amount.currency} {decimal(value.originalCostMinor)} · Accumulated depreciation {amount.currency} {decimal(amount.accumulatedMinor)}</p>
          <p>In service {value.inServiceOn} · {methods[value.depreciation.method]}</p>
          {value.depreciation.method!=="none" && <p>{value.depreciation.usefulLifeMonths} months · Residual value {value.currency} {decimal(value.depreciation.residualValueMinor)}</p>}
          {data.asset.retiredOn && <p>Retired {data.asset.retiredOn}</p>}
          {!!amount.schedule.length && <details><summary>Monthly depreciation</summary>
            {amount.schedule.map(r=><p key={r.date}>{r.date} · Charge {decimal(r.depreciationMinor)} · Balance {decimal(r.bookValueMinor)}</p>)}
          </details>}
        </div>:<p>No valuation recorded for this date.</p>}
        {plan && <p>Replace by {plan.targetDate} · {plan.budget?plan.budget.currency+" "+decimal(plan.budget.amountMinor):"No budget"} · {data.replacementStatus} {plan.notes}</p>}
        {active && data.edit && !day && !revision && !editing && <Button onClick={()=>edit(true)}>Edit finance</Button>}
        {editing && <FinanceForm data={data} cancel={()=>edit(false)} saved={()=>{edit(false);void refresh();}}/>}
      </>}
    </Card>
    {data && <ReplacementList key={data.asset.version} site={data.asset.labId}/>}
  </div>;
}

function ReplacementList({site}:{site:string}){
  const [from,start]=useState(""),[through,end]=useState("");
  const {data,fallback}=useWorkspaceData<Awaited<ReturnType<typeof listReplacements>>>("/api/finance?view=replacements&lab="+site+(from?"&from="+from:"")+(through?"&through="+through:""));
  return <Card title="Current site replacement plan">
    <div className="ws-row"><Field type="date" label="From" value={from} onChange={e=>start(e.target.value)}/>
      <Field type="date" label="Through" value={through} onChange={e=>end(e.target.value)}/></div>
    {!data?fallback:<>
      {data.totals.map(t=><strong key={t.currency}>Budget · {t.currency} {decimal(t.amountMinor)}</strong>)}
      {!!data.unpriced && <p>Without a budget · {data.unpriced}</p>}
      {!data.replacements.length && <p>No replacements planned in this period.</p>}
      {data.replacements.map(r=><p key={r.id}>{r.plan.targetDate} · <a href={"/inventory/"+r.id+"?lab="+site}>{r.tag} {r.name}</a>
        {r.plan.budget && " · "+r.plan.budget.currency+" "+decimal(r.plan.budget.amountMinor)} {r.quantityChanged && " · Review units"}</p>)}
    </>}
  </Card>;
}

function FinanceForm({data,saved,cancel}:{data:Detail;saved:()=>void;cancel:()=>void}){
  const v=data.selected?.valuation,r=data.selected?.replacement,d=v?.depreciation;
  const [form,set]=useState({
    effective:data.asOf,cost:v?decimal(v.originalCostMinor):"",currency:v?.currency??data.defaultCurrency,
    service:v?.inServiceOn??data.asset.purchaseDate??data.asOf,method:d?.method??"none",
    months:d && d.method!=="none"?String(d.usefulLifeMonths):"60",residual:d && d.method!=="none"?decimal(d.residualValueMinor):"0",
    target:r?.targetDate??"",budget:r?.budget?decimal(r.budget.amountMinor):"",budgetCurrency:r?.budget?.currency??data.defaultCurrency,notes:r?.notes??""
  });
  const [error,fail]=useState("");
  const {save,busy,feedback}=useWorkspaceWrite();
  const field=(key:keyof typeof form,label:string,type="text")=><Field label={label} type={type} value={form[key]} disabled={busy}
    onChange={e=>set({...form,[key]:e.target.value})}/>;
  function submit(){
    const amounts=[form.cost,form.budget,...(form.method==="none"?[]:[form.residual])];
    if(amounts.some(s=>s && !Number.isSafeInteger(minor(s)))) return fail("Enter non-negative amounts with up to two decimal places.");
    if(!form.target && (form.budget||form.notes)) return fail("Enter a replacement date.");
    if((v&&!form.cost)||(r&&!form.target)){
      if(!window.confirm("Clear the omitted valuation or replacement plan in this revision?")) return;
    }
    fail("");
    save("finance.save",{id:data.asset.id,expectedVersion:data.asset.version,effectiveFrom:form.effective,
      valuation:form.cost?{originalCostMinor:minor(form.cost),currency:form.currency,inServiceOn:form.service,
        depreciation:form.method==="none"?{method:"none"}:{method:form.method,usefulLifeMonths:Number(form.months),residualValueMinor:minor(form.residual)}}:null,
      replacement:form.target?{targetDate:form.target,notes:form.notes,budget:form.budget?{amountMinor:minor(form.budget),currency:form.budgetCurrency}:null}:null
    },saved);
  }
  return <div className="ws-stack">
    <p>Use totals for all {data.asset.quantity} units. Leaving cost or replacement date blank removes that part of the plan.</p>
    <div className="ws-row">{field("effective","Effective from","date")}{field("service","In service on","date")}</div>
    <div className="ws-row">{field("cost","Original cost")}{field("currency","Cost currency")}
      <label className="ws-field">Depreciation method<select value={form.method} disabled={busy} onChange={e=>set({...form,method:e.target.value as typeof form.method})}>
        {Object.entries(methods).map(([key,name])=><option value={key} key={key}>{name}</option>)}
      </select></label></div>
    {form.method!=="none" && <div className="ws-row">{field("months","Useful life in months","number")}{field("residual","Residual value")}</div>}
    <div className="ws-row">{field("target","Replacement date","date")}{field("budget","Replacement budget")}{field("budgetCurrency","Budget currency")}</div>
    {field("notes","Replacement notes")}
    <Problem message={error}/>{feedback}
    <div className="ws-row"><Button primary disabled={busy} onClick={submit}>Save revision</Button><Button disabled={busy} onClick={cancel}>Cancel</Button></div>
  </div>;
}
