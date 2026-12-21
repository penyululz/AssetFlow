"use client";

import { useSaveSettled } from "@/lib/client/save";

import {TransferDispatch,type RegisterTransfer} from "./TransferDispatch";
import {WorkspaceHelp} from "../shell/WorkspaceNav";
import {useWorkspaceWrite} from "../shell/WorkspaceData";
import {Button,Field} from "../ui/WorkspaceUI";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { ApiError, newRequestId, read, write, type Issue } from "@/lib/client/api";
import { formatDateTime } from "@/lib/client/format";
import { useEscape } from "@/lib/client/useEscape";
import type { InventoryPage, ItemRow, LabRef, TransferOrder } from "@/lib/client/types";
import { useManagement,useFormChanges } from "../shell/AppShell";
import { Icon, type IconName } from "../ui/Icon";
import {ModuleIndex,FlowRow,FlowHeading,Glyph} from "../ui/FlowUI";
import { Stepper } from "../assets/ItemFields";

const failureText = (error: unknown) =>
  error instanceof ApiError
    ? error.code === "VERSION_CONFLICT"
      ? "Someone else updated this transfer. The latest version is shown; check it and try again."
      : (error.issues[0]?.message ?? error.message)
    : "Could not confirm whether this was saved. Try again: the same request is sent, so it cannot be applied twice.";

const STATUS: Record<TransferOrder["status"], { label: string; icon: IconName; tone: string }> = {
  in_transit: { label: "In transit", icon: "move", tone: "info" },
  partially_received: { label: "Partly received", icon: "clock", tone: "warn" },
  closed_unresolved: { label: "Closed, with units unaccounted for", icon: "warning", tone: "warn" },
  received: { label: "Received", icon: "check", tone: "good" },
  cancelled: { label: "Cancelled", icon: "close", tone: "muted" },
};

const amount = (quantity: number, unit: string | null) => (unit ? `${quantity} ${unit}` : String(quantity));

const RESOLUTION_LABEL: Record<TransferOrder["resolutions"][number]["kind"], { choice: string; done: string; help: string }> = {
  found_at_destination:{choice:"Found at destination",done:"found at destination",help:"The receiving site will record the arrival."},
  returned_to_sender: { choice: "Returned to the sending site", done: "returned to the sending site", help: "They are physically back. They go back on the sending site's records." },
  never_dispatched: { choice: "Never left the sending site", done: "never dispatched", help: "They were never sent. This corrects the dispatch; it is not a return." },
  reported_lost: { choice: "Report as lost", done: "reported lost", help: "Records the report. The units stay held until you write them off or they are found." },
  written_off: { choice: "Write off as a confirmed loss", done: "written off as lost", help: "Removes the units from the organisation's records for good." },
};

export function TransfersScreen({lab,dispatch,receive,register}:{register?:RegisterTransfer;lab?:string;dispatch?:boolean;receive?:boolean}={}) {
  const endpoint=lab ? "/api/transfers?lab="+lab : "/api/transfers";
  const shell = useManagement();
  const canWrite = shell.summary.canAddItems;
  const [orders, setOrders] = useState<TransferOrder[] | null>(null);
  const [destinations, setDestinations] = useState<LabRef[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Every transfer with something outstanding is always loaded. Finished ones come 50 at a time; this is where the next 50 start.
  const [older, setOlder] = useState<number | null>(null);
  async function showOlder() {
    if (!older) return;
    try {
      const result = await read<{ transfers: TransferOrder[]; nextCursor: number | null }>(`${endpoint}${lab?"&":"?"}before=${older}`);
      setOrders((current) => [...(current ?? []), ...result.transfers.filter((order) => !(current ?? []).some((shown) => shown.id === order.id))]);
      setOlder(result.nextCursor);
    } catch (error) {
      setLoadError(failureText(error));
    }
  }
  const [detail,select]=useState("");
  const [incoming,filter]=useState(false);
  const [creating, setCreating] = useState(()=>!!(lab&&canWrite&&dispatch&&(register||new URLSearchParams(location.search).has("new"))));
  const [open, setOpen] = useState<{ id: string; mode: "receive" | "close" | "cancel" | "resolve" } | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await read<{ transfers: TransferOrder[]; nextCursor: number | null; destinations: LabRef[] }>(endpoint);
      setOrders(result.transfers);
      setOlder(result.nextCursor);
      setDestinations(result.destinations);
      setLoadError(null);
    } catch (error) {
      setLoadError(failureText(error));
      setOrders((current) => current ?? []);
    }
  }, [endpoint]);
  useEffect(() => void load(), [load]);
  // A save that finished after its form was closed and opened again still shows up here.
  useSaveSettled(load);
  useFormChanges(load);

  const apply = (order: TransferOrder) => {
    setOrders((current) => {
      const list = current ?? [];
      return list.some((entry) => entry.id === order.id) ? list.map((entry) => (entry.id === order.id ? order : entry)) : [order, ...list];
    });
    setOpen(null);
  };

  const site=shell.summary.labs.find(s=>s.id===lab)?.name??"All sites";
  const shown=orders?.filter(o=>!incoming||o.toLab.id===lab&&["in_transit","partially_received","closed_unresolved"].includes(o.status));
  const isIndex=lab&&!detail&&!open;
  const sent=(order:TransferOrder)=>{
    apply(order);
    filter(false);
    setCreating(false);
    shell.toast({ message: `Sent ${order.ref} to ${order.toLab.name}. It is in transit until someone there receives it.` });
  };
  if(register&&!orders)return <p role="status">Loading transfer destinations…</p>;
  if(lab&&creating&&canWrite&&dispatch&&orders){
    return <TransferDispatch loadError={loadError} reload={()=>void load()} lab={lab} site={site} destinations={destinations}
      initialItems={register?.items} onClose={register?.cancel??(()=>setCreating(false))} onSent={register?.sent??sent}/>;
  }
  const receiving=open?.mode==="receive"&&orders?.find(o=>o.id===open.id);
  if(lab&&receive&&receiving&&receiving.toLab.id===lab&&receiving.lines.some(l=>l.unresolved>0)){
    return <TransferReceipt key={receiving.id+":"+receiving.version} order={receiving} site={site}
      onCancel={()=>setOpen(null)} onStale={()=>{
        setOpen(null);
        shell.toast({message:"This transfer changed. Check the latest quantities before recording a receipt."});
        void load();
      }} onDone={order=>{
        apply(order);
        if(order.lines.some(l=>l.unresolved>0))setOpen({id:order.id,mode:"resolve"});
      }}/>;
  }
  const resolving=open?.mode==="resolve"&&orders?.find(o=>o.id===open.id);
  if(lab&&resolving&&resolving.lines.some(l=>l.unresolved>0)){
    const canReturn=!!dispatch&&resolving.fromLab.id===lab;
    const canReceive=!!receive&&resolving.toLab.id===lab;
    if(canReturn||canReceive)return <TransferResolution key={resolving.id+":"+resolving.version}
      order={resolving} site={site} canReceive={canReceive} canReturn={canReturn}
      onCancel={()=>setOpen(null)} onDone={apply}/>;
  }
  return (
    <div className="stack-lg">
      {isIndex?<ModuleIndex group="Resources" site={site} title="Transfers" subtitle="Send equipment between sites and confirm arrivals."
        list={incoming?"Incoming transfers":"Transfers"} count={shown?.length}
        primary={canWrite?"New transfer":undefined} run={()=>setCreating(true)}
        related={<>
          {receive&&<FlowRow title={incoming?"All transfers":"Receive equipment"} detail={incoming?"Show all records":"Check delivered quantities"} icon="check" onClick={()=>filter(!incoming)}/>}
          <FlowRow title="Sites" detail="Review storage locations" icon="pin" href={"/settings?view=sites&lab="+lab}/>
        </>}>
          {!shown?<p role="status">Loading transfers…</p>:!shown.length?<p>{incoming?"No deliveries are waiting.":"No transfers yet."}</p>:
            <div data-testid="transfers">{shown.map(order=><FlowRow key={order.id} title={order.ref+" · "+(order.toLab.id===lab?order.fromLab.name:order.toLab.name)}
              icon={order.discrepancy?"warning":"move"} detail={order.lines.map(l=>amount(l.quantity,l.stockUnit)+" "+l.name).join(", ")+" · "+STATUS[order.status].label}
              onClick={()=>select(order.id)}/>)}</div>}
      </ModuleIndex>:lab?<FlowHeading title="Transfer details" kicker={"Resources / "+site}
        action={<button type="button" className="button" onClick={()=>{select("");setOpen(null);filter(false);}}>All transfers</button>}/>:<header className="page-head">
        <div>
          {!lab && <h1>Transfers</h1>}
          <p className="muted">{lab && !dispatch ? "Record what arrived. Report missing units to the sending site." : "Send items to another site. They count for the destination only once someone there receives them."}</p>
        </div>
        {(!lab || canWrite) && <button type="button" className="button primary" onClick={() => setCreating(true)} disabled={!canWrite}>
          <Icon name="plus" /> New transfer
        </button>}
      </header>}

      {loadError && (
        <p className="notice" role="status">
          <Icon name="info" /> {loadError}
          <button type="button" className="button quiet" onClick={() => void load()}>
            Refresh
          </button>
        </p>
      )}

      {isIndex?null:orders === null ? (
        <div className="skeleton" role="status" aria-busy="true" aria-label="Loading transfers" />
      ) : loadError && orders.length === 0 ? null : orders.length === 0 ? (
        <div className="empty">
          <Icon name="move" size={32} />
          <p>No transfers yet.</p>
          {canWrite && (
            <button type="button" className="button primary" onClick={() => setCreating(true)}>
              Send your first transfer
            </button>
          )}
        </div>
      ) : (
        <ul className="transfer-list" data-testid="transfers">
          {orders.filter(o=>!detail||o.id===detail).map((order) => {
            const status = STATUS[order.status];
            const closed = order.status === "closed_unresolved";
            const isOpen = order.status === "in_transit" || order.status === "partially_received" || closed;
            const unresolvedTotal = order.lines.reduce((sum, line) => sum + line.unresolved, 0);
            const canReceive = isOpen && (lab ? !!receive && order.toLab.id===lab : canWrite);
            const canFinish = isOpen && (lab ? !!dispatch && order.fromLab.id===lab : canWrite);
            return (
              <li key={order.id} className="card stack" data-ref={order.ref}>
                <div className="transfer-head">
                  <span className="tag plain">{order.ref}</span>
                  <strong>
                    {order.fromLab.code} – {order.fromLab.name} <span aria-hidden="true">→</span>
                    <span className="visually-hidden"> to </span> {order.toLab.code} – {order.toLab.name}
                  </strong>
                  <span className="status-chip" data-tone={status.tone}>
                    <Icon name={status.icon} size={16} /> {status.label}
                  </span>
                  {order.discrepancy && !closed && (
                    <span className="status-chip" data-tone="warn">
                      <Icon name="warning" size={16} /> Discrepancy
                    </span>
                  )}
                </div>
                <p className="muted">
                  Sent by {order.createdBy}, {formatDateTime(order.createdAt)}
                  {order.note ? `. ${order.note}` : ""}
                  {order.closeNote ? `. Closing note: ${order.closeNote}` : ""}
                </p>
                <table className="plain-table transfer-lines">
                  <thead>
                    <tr>
                      <th scope="col">Item</th>
                      <th scope="col" className="num">Sent</th>
                      <th scope="col" className="num">Received</th>
                      <th scope="col" className="num">Back with sender</th>
                      <th scope="col" className="num">Written off</th>
                      <th scope="col" className="num">Unaccounted for</th>
                    </tr>
                  </thead>
                  <tbody>
                    {order.lines.map((line) => (
                      <tr key={line.id}>
                        <td data-label="Item">
                          <span className="tag small">{line.tag}</span> {line.name}
                        </td>
                        <td data-label="Sent" className="num">{amount(line.quantity, line.stockUnit)}</td>
                        <td data-label="Received" className="num">{line.receivedQuantity}</td>
                        <td data-label="Back with sender" className="num">{line.returnedQuantity}</td>
                        <td data-label="Written off" className="num">{line.writtenOffQuantity}</td>
                        <td data-label="Unaccounted for" className="num">
                          {line.unresolved > 0 ? <strong>{line.unresolved}</strong> : 0}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {isOpen && unresolvedTotal > 0 && (
                  <p className={closed ? "notice" : "notice plain"} data-testid="unresolved-note">
                    <Icon name={closed ? "warning" : "move"} />
                    {closed
                      ? `${unresolvedTotal} ${unresolvedTotal === 1 ? "unit is" : "units are"} unaccounted for. They are held: not available to either site until someone records what happened.`
                      : `${unresolvedTotal} ${unresolvedTotal === 1 ? "unit is" : "units are"} on the way and not available to either site yet.`}
                  </p>
                )}
                {order.legacyRestored && (
                  <p className="notice">
                    <Icon name="warning" /> Closed under an earlier rule that put undelivered units back on the sender's balance without proof. Count the sender's stock and correct it if needed.
                  </p>
                )}
                {order.resolutions.length > 0 && (
                  <ul className="resolution-list" aria-label="What was recorded about missing units">
                    {order.resolutions.map((entry, index) => (
                      <li key={index}>
                        <strong>
                          {entry.quantity} {RESOLUTION_LABEL[entry.kind].done}
                        </strong>{" "}
                        <span className="muted">
                          {entry.actor}, {formatDateTime(entry.at)}. {entry.note}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {open?.id === order.id ? (
                  open.mode === "receive" ? (
                    lab?<Button onClick={()=>setOpen(null)}>Back to transfer</Button>:<ReceiveForm order={order} onDone={apply} onCancel={() => setOpen(null)} onStale={load} />
                  ) : open.mode === "resolve" ? (
                    <ResolveForm order={order} canReturn={canFinish} onDone={apply} onCancel={() => setOpen(null)} onStale={load} />
                  ) : (
                    <FinishForm order={order} mode={open.mode} onDone={apply} onCancel={() => setOpen(null)} onStale={load} />
                  )
                ) : (
                  (canReceive || canFinish) && (
                    <div className="actions">
                      {canReceive && (
                        <button type="button" className="button primary small" onClick={() => setOpen({ id: order.id, mode: "receive" })} aria-label={`${closed ? "Receive a late arrival" : "Receive"} ${order.ref}`}>
                          <Icon name="check" size={16} /> {closed ? "Receive a late arrival" : "Receive"}
                        </button>
                      )}
                      {(canFinish || canReceive) && unresolvedTotal > 0 && (
                        <button type="button" className="button small" onClick={() => setOpen({ id: order.id, mode: "resolve" })} aria-label={`Record what happened to missing units on ${order.ref}`}>
                          Record what happened
                        </button>
                      )}
                      {canFinish && (order.status === "partially_received" || order.status === "in_transit") && (
                        <button type="button" className="button small" onClick={() => setOpen({ id: order.id, mode: "close" })} aria-label={`Close transfer ${order.ref}`}>
                          Close transfer
                        </button>
                      )}
                      {canFinish && order.status === "in_transit" && (
                        <button type="button" className="button small" onClick={() => setOpen({ id: order.id, mode: "cancel" })} aria-label={`Nothing was sent: cancel ${order.ref}`}>
                          Nothing was sent: cancel
                        </button>
                      )}
                    </div>
                  )
                )}
              </li>
            );
          })}
        </ul>
      )}
      {older && (
        <button type="button" className="button start" onClick={() => void showOlder()}>
          Show older finished transfers
        </button>
      )}

      {!lab&&creating&&<NewTransferPanel destinations={destinations} onClose={()=>setCreating(false)} onSent={sent}/>}
    </div>
  );
}

function TransferReceipt({order,site,onCancel,onDone,onStale}:{
  order:TransferOrder;site:string;onCancel:()=>void;onDone:(order:TransferOrder)=>void;onStale:()=>void;
}){
  const pending=order.lines.filter(l=>l.unresolved>0);
  const [counts,setCounts]=useState<Record<string,string>>(()=>Object.fromEntries(pending.map(l=>[l.id,String(l.unresolved)])));
  const [reviewing,review]=useState(false);
  const {busy,save,feedback}=useWorkspaceWrite<{transfer:TransferOrder}>(onStale);
  const help=useContext(WorkspaceHelp);
  const root=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    window.scrollTo(0,0);
    root.current?.querySelector("h1")?.focus({preventScroll:true});
  },[reviewing]);
  const lines=pending.map(l=>({lineId:l.id,quantity:Number(counts[l.id])}));
  const invalid=pending.some(l=>!/^\d+$/.test(counts[l.id]??"")||Number(counts[l.id])>l.unresolved);
  const remaining=pending.reduce((n,l)=>n+l.unresolved-Number(counts[l.id]),0);
  const received=lines.filter(l=>l.quantity>0);
  const missing=!invalid&&remaining>0;
  const multi=pending.length>1;
  return <div className="af-wizard af-resolve" ref={root}>
    <FlowHeading title={reviewing?"Review discrepancy":"Receive transfer"} kicker={"Movement  /  "+site}/>
    <div className="af-meter">
      <strong>Transfer equipment</strong><span>Step 2 of 3</span>
      <div><i data-done="true"/><i data-done="true"/><i data-done="false"/></div>
    </div>
    <div className="af-panels">
      <form className="af-panel" onSubmit={event=>{
        event.preventDefault();
        if(busy||invalid||!received.length)return;
        if(missing&&!reviewing){review(true);return;}
        save("transfer.receive",{id:order.id,expectedVersion:order.version,lines:received},result=>onDone(result.transfer));
      }}>
        <h2>{reviewing?"Confirm the quantities received":"Count what arrived"}</h2>
        <dl>
          <div><dt>Transfer</dt><dd>{order.ref}</dd></div>
          {pending.map(l=><div key={l.id}>
            <dt>{multi?l.tag:"Expected"}</dt>
            <dd>{reviewing?counts[l.id]+" of ":""}{amount(l.unresolved,l.stockUnit)} · {l.name}</dd>
          </div>)}
        </dl>
        {!reviewing&&pending.map(l=>{
          const set=(value:string)=>setCounts(c=>({...c,[l.id]:value}));
          return l.tracking==="stock"||l.split?
            <Field key={l.id} label={multi?"Received · "+l.tag:"Received"} type="number" min={0} max={l.unresolved} required
              value={counts[l.id]} disabled={busy} onChange={event=>set(event.target.value)}/>:
            <label key={l.id} className="af-choice">
              <input type="checkbox" disabled={busy} checked={Number(counts[l.id])>0}
                onChange={event=>set(event.target.checked?String(l.unresolved):"0")}/>
              {l.tag} · {l.name} arrived
            </label>;
        })}
        {invalid?<p role="alert">Enter whole counts from zero to the expected quantity.</p>:
          missing&&<div role="status" className="af-advice"><Glyph name="info"/><span>
            <strong>{remaining===1?"One item is missing":remaining+" units are missing"}</strong>
            {received.length?"Record only what arrived. Resolve the discrepancy afterwards or leave it open while the sender checks.":
              "Nothing arrived. Go back to record what happened or leave the transfer open."}
          </span></div>}
        {feedback}
        <div className="ws-row">
          <button type="submit" className="af-primary" disabled={busy||invalid||!received.length}>
            {missing&&!reviewing?"Review discrepancy":"Record receipt"}
          </button>
          <Button disabled={busy} onClick={()=>reviewing?review(false):onCancel()}>{reviewing?"Edit counts":"Back"}</Button>
        </div>
      </form>
      <aside className="af-panel"><Glyph name="info"/><h2>Good to know</h2>
        <p>Only received quantities become available at the destination. Missing units stay on hold.</p>
        <button type="button" className="af-text af-wide" onClick={help}>Help centre</button>
      </aside>
    </div>
  </div>;
}

function ReceiveForm({ order, onDone, onCancel, onStale }: { order: TransferOrder; onDone: (order: TransferOrder) => void; onCancel: () => void; onStale: () => void }) {
  const pending = order.lines.filter((line) => line.unresolved > 0);
  const [arrived, setArrived] = useState<Record<string, number>>(() => Object.fromEntries(pending.map((line) => [line.id, line.unresolved])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(newRequestId());

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const lines = pending.filter((line) => (arrived[line.id] ?? 0) > 0).map((line) => ({ lineId: line.id, quantity: arrived[line.id]! }));
    if (lines.length === 0) return setError("Enter what arrived for at least one line.");
    setBusy(true);
    setError(null);
    try {
      onDone((await write<{ transfer: TransferOrder }>("transfer.receive", { id: order.id, expectedVersion: order.version, lines }, requestId.current)).transfer);
    } catch (failure) {
      setError(failureText(failure));
      if (failure instanceof ApiError && failure.code === "VERSION_CONFLICT") onStale();
      // Keep the same request ID while the outcome is unknown, so trying again cannot apply it twice.
      if (failure instanceof ApiError) requestId.current = newRequestId();
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="stack inset" noValidate>
      <h3>What arrived?</h3>
      {pending.map((line) =>
        line.tracking === "stock" || line.split ? (
          <div className="field" key={line.id}>
            <label className="label" htmlFor={`arrived-${line.id}`}>
              {line.name} ({line.stockUnit ?? "units"}), up to {line.unresolved}
            </label>
            <Stepper id={`arrived-${line.id}`} value={arrived[line.id] ?? 0} min={0} onChange={(value) => setArrived({ ...arrived, [line.id]: Math.min(value, line.unresolved) })} />
          </div>
        ) : (
          <label className="choice" key={line.id}>
            <input type="checkbox" checked={(arrived[line.id] ?? 0) > 0} onChange={(event) => setArrived({ ...arrived, [line.id]: event.target.checked ? line.quantity : 0 })} />
            <span className="tag small">{line.tag}</span> {line.name} arrived
          </label>
        ),
      )}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? "Saving…" : "Record receipt"}
        </button>
        <button type="button" className="button quiet" onClick={onCancel}>
          Not now
        </button>
      </div>
    </form>
  );
}

function FinishForm({ order, mode, onDone, onCancel, onStale }: { order: TransferOrder; mode: "close" | "cancel"; onDone: (order: TransferOrder) => void; onCancel: () => void; onStale: () => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(newRequestId());
  const id = `finish-${order.id}`;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onDone((await write<{ transfer: TransferOrder }>(`transfer.${mode}`, { id: order.id, expectedVersion: order.version, note }, requestId.current)).transfer);
    } catch (failure) {
      setError(failureText(failure));
      if (failure instanceof ApiError && failure.code === "VERSION_CONFLICT") onStale();
      // Keep the same request ID while the outcome is unknown, so trying again cannot apply it twice.
      if (failure instanceof ApiError) requestId.current = newRequestId();
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="stack inset" noValidate>
      <h3>{mode === "close" ? "Close this transfer" : "Cancel: nothing was sent"}</h3>
      <p className="muted">
        {mode === "close"
          ? "Closing does not change any stock. Whatever has not arrived stays unaccounted for and is held, not available to either site, until someone records what happened to it."
          : "Use this only if the items never left. Everything on the transfer goes back on the sending site's records as never dispatched."}
      </p>
      <div className="field">
        <label className="label" htmlFor={id}>
          {mode === "close" ? "What did not arrive, and why if known" : "How you know nothing was sent"}
        </label>
        <input id={id} type="text" value={note} onChange={(event) => setNote(event.target.value)} autoComplete="off" aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : undefined} />
        {error && (
          <span className="field-error" id={`${id}-error`} role="alert">
            {error}
          </span>
        )}
      </div>
      <div className="actions">
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? "Saving…" : mode === "close" ? "Close transfer" : "Cancel transfer"}
        </button>
        <button type="button" className="button quiet" onClick={onCancel}>
          Keep it open
        </button>
      </div>
    </form>
  );
}

function TransferResolution({order,site,canReturn,canReceive,onDone,onCancel}:{
  order:TransferOrder;site:string;canReturn:boolean;canReceive:boolean;onDone:(order:TransferOrder)=>void;onCancel:()=>void;
}){
  type Choice=keyof typeof RESOLUTION_LABEL;
  const pending=order.lines.filter(l=>l.unresolved>0);
  const [selected,pick]=useState(pending[0]?.id);
  const line=pending.find(l=>l.id===selected);
  const [choice,choose]=useState<Choice>(canReceive?"found_at_destination":"returned_to_sender");
  const [quantity,count]=useState(line?.unresolved??0);
  const [note,explain]=useState("");
  const [confirmed,confirm]=useState(false);
  const {save,busy,feedback}=useWorkspaceWrite<{transfer:TransferOrder}>();
  const help=useContext(WorkspaceHelp);
  const root=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    window.scrollTo(0,0);
    root.current?.querySelector("h1")?.focus({preventScroll:true});
  },[]);
  const options=(Object.keys(RESOLUTION_LABEL) as Choice[]).filter(k=>k==="found_at_destination"?canReceive:k==="reported_lost"||canReturn);
  const found=choice==="found_at_destination";
  const loss=choice==="written_off";
  return <div className="af-wizard af-resolve" ref={root}>
    <FlowHeading title="Resolve discrepancy" kicker={"Movement  /  "+site}/>
    <div className="af-meter">
      <strong>Transfer equipment</strong><span>Step 3 of 3</span>
      <div><i data-done="true"/><i data-done="true"/><i data-done="true"/></div>
    </div>
    <div className="af-panels">
      {!line?<div className="af-panel"><p>This line has been resolved.</p><Button onClick={onCancel}>Back to transfer</Button></div>:
      <form className="af-panel" onSubmit={event=>{
        event.preventDefault();
        if(!options.includes(choice)||!note.trim()||busy||(loss&&!confirmed))return;
        const ref={id:order.id,expectedVersion:order.version};
        const part={lineId:line.id,quantity};
        save(found?"transfer.receive":"transfer.resolve",found?
          {...ref,lines:[part],resolutionNote:note}:{...ref,...part,kind:choice,note},result=>onDone(result.transfer));
      }}>
        <h2>Resolve the missing {line.unresolved===1?"unit":"units"}</h2>
        <dl>
          <div><dt>Reference</dt><dd>{order.ref}</dd></div>
          <div><dt>Outstanding</dt><dd>{line.unresolved} {line.stockUnit??(line.unresolved===1?"unit":"units")}</dd></div>
        </dl>
        {pending.length>1&&<label className="ws-field">Which item
          <select value={line.id} disabled={busy} onChange={event=>{
            const next=pending.find(l=>l.id===event.target.value)!;
            pick(next.id);count(next.unresolved);confirm(false);explain("");
          }}>{pending.map(l=><option key={l.id} value={l.id}>{l.tag} · {l.name}</option>)}</select>
        </label>}
        <label className="ws-field">Resolution
          <select disabled={busy} value={choice} onChange={event=>{choose(event.target.value as Choice);confirm(false);}}>
            {options.map(k=><option key={k} value={k}>{RESOLUTION_LABEL[k].choice}</option>)}
          </select>
        </label>
        {(line.tracking==="stock"||line.split)&&<Field label="Quantity" required type="number" min={1} max={line.unresolved} value={quantity}
          disabled={busy} onChange={event=>{count(Number(event.target.value));confirm(false);}}/>}
        <Field disabled={busy} label="Notes" required maxLength={300} value={note} onChange={event=>explain(event.target.value)}/>
        {loss&&<label className="af-choice"><input type="checkbox" required disabled={busy} checked={confirmed}
          onChange={event=>confirm(event.target.checked)}/>I confirm the loss of {quantity} from {line.tag}. This write-off cannot be undone here.</label>}
        {feedback}
        <div className="ws-row">
          <button className="af-primary" type="submit" disabled={busy||!note.trim()||(loss&&!confirmed)}>Confirm resolution</button>
          <Button disabled={busy} onClick={onCancel}>Leave open</Button>
        </div>
      </form>}
      <aside className="af-panel"><Glyph name="info"/><h2>Good to know</h2>
        <p>The transfer history retains the original shortfall and its final outcome.</p>
        {line&&<p>{line.tag} · {line.name}. {RESOLUTION_LABEL[choice].help}</p>}
        <button type="button" className="af-text af-wide" onClick={help}>Help centre</button>
      </aside>
    </div>
  </div>;
}

function ResolveForm({ order, canReturn, onDone, onCancel, onStale }: { order: TransferOrder; canReturn: boolean; onDone: (order: TransferOrder) => void; onCancel: () => void; onStale: () => void }) {
  const shell = useManagement();
  const pending = order.lines.filter((line) => line.unresolved > 0);
  const [lineId, setLineId] = useState(pending[0]?.id ?? "");
  const [kind, setKind] = useState<TransferOrder["resolutions"][number]["kind"]>(canReturn ? "returned_to_sender" : "reported_lost");
  const line = pending.find((entry) => entry.id === lineId) ?? pending[0];
  const whole = line ? line.tracking !== "stock" && !line.split : false;
  const [quantity, setQuantity] = useState(line?.unresolved ?? 1);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(newRequestId());
  const id = `resolve-${order.id}`;
  // Returns are offered only while the transfer can still be finished; a loss can always be reported or written off.
  const kinds = (Object.keys(RESOLUTION_LABEL) as (keyof typeof RESOLUTION_LABEL)[]).filter((entry) =>
    entry !== "found_at_destination" && (entry === "reported_lost" || canReturn),
  );

  useEffect(() => {
    if (line) setQuantity(line.unresolved);
  }, [line?.id, line?.unresolved]); // eslint-disable-line react-hooks/exhaustive-deps

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!line) return;
    setBusy(true);
    setError(null);
    try {
      const amountNow = whole && kind !== "reported_lost" ? line.quantity : quantity;
      onDone((await write<{ transfer: TransferOrder }>("transfer.resolve", { id: order.id, expectedVersion: order.version, lineId: line.id, kind, quantity: amountNow, note }, requestId.current)).transfer);
      shell.toast({ message: `Recorded: ${amountNow} ${RESOLUTION_LABEL[kind].done}.` });
    } catch (failure) {
      setError(failureText(failure));
      if (failure instanceof ApiError && failure.code === "VERSION_CONFLICT") onStale();
      // Keep the same request ID while the outcome is unknown, so trying again cannot apply it twice.
      if (failure instanceof ApiError) requestId.current = newRequestId();
      setBusy(false);
    }
  }

  if (!line) return null;
  return (
    <form onSubmit={submit} className="stack inset" noValidate>
      <h3>What happened to the missing units?</h3>
      {pending.length > 1 && (
        <div className="field">
          <label className="label" htmlFor={`${id}-line`}>
            Which item
          </label>
          <select id={`${id}-line`} value={line.id} onChange={(event) => setLineId(event.target.value)}>
            {pending.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.tag} {entry.name} ({entry.unresolved} unaccounted for)
              </option>
            ))}
          </select>
        </div>
      )}
      <fieldset className="field">
        <legend className="label">
          {line.name} <span className="tag small">{line.tag}</span>: {line.unresolved} unaccounted for
        </legend>
        {kinds.map((entry) => (
          <label key={entry} className="choice top">
            <input type="radio" name={`${id}-kind`} checked={kind === entry} onChange={() => setKind(entry)} />
            <span>
              <strong>{RESOLUTION_LABEL[entry].choice}</strong>
              <span className="hint block">{RESOLUTION_LABEL[entry].help}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {!whole && (
        <div className="field">
          <label className="label" htmlFor={`${id}-quantity`}>
            How many ({line.stockUnit ?? "units"}), up to {line.unresolved}
          </label>
          <Stepper id={`${id}-quantity`} value={quantity} min={1} onChange={(value) => setQuantity(Math.min(value, line.unresolved))} />
        </div>
      )}
      <div className="field">
        <label className="label" htmlFor={`${id}-note`}>
          How do you know?
        </label>
        <input id={`${id}-note`} type="text" value={note} onChange={(event) => setNote(event.target.value)} autoComplete="off" aria-invalid={Boolean(error)} aria-describedby={`${id}-note-hint`} />
        <span className={error ? "field-error" : "hint"} id={`${id}-note-hint`} role={error ? "alert" : undefined}>
          {error ?? "For example Counted back into the store by Farah on 08-Oct, or Courier confirmed loss, reference C-118."}
        </span>
      </div>
      {kind === "written_off" && (
        <p className="notice" role="note">
          <Icon name="warning" /> This removes {whole ? "this item" : `${quantity} ${line.stockUnit ?? "units"}`} from the organisation's records for good. It cannot be undone here.
        </p>
      )}
      <div className="actions">
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? "Saving…" : kind === "written_off" ? "Write off the loss" : "Record this"}
        </button>
        <button type="button" className="button quiet" onClick={onCancel}>
          Not now
        </button>
      </div>
    </form>
  );
}
type Picked = { item: ItemRow; quantity: number };

function NewTransferPanel({ destinations, onClose, onSent }: { destinations: LabRef[]; onClose: () => void; onSent: (order: TransferOrder) => void }) {
  const shell = useManagement();
  const labs = shell.summary.labs;
  const [fromLabId, setFromLabId] = useState(labs.length === 1 ? labs[0]!.id : "");
  const [toLabId, setToLabId] = useState("");
  const [note, setNote] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ItemRow[]>([]);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const requestId = useRef(newRequestId());
  useEscape(onClose);

  useEffect(() => {
    if (!fromLabId) return setResults([]);
    const timer = setTimeout(() => {
      read<InventoryPage>(`/api/inventory?lab=${fromLabId}&q=${encodeURIComponent(query)}&sort=tag`, { timeoutMs: 8_000 })
        .then((page) => setResults(page.items))
        .catch(() => undefined);
    }, 200);
    return () => clearTimeout(timer);
  }, [fromLabId, query]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (picked.length === 0) return setError("Add at least one item to send.");
    setBusy(true);
    setError(null);
    setIssues([]);
    try {
      const lines = picked.map((entry) => ({ itemId: entry.item.id, quantity: entry.item.tracking === "individual" ? undefined : entry.quantity, expectedVersion: entry.item.version }));
      onSent((await write<{ transfer: TransferOrder }>("transfer.dispatch", { fromLabId, toLabId, note, lines }, requestId.current)).transfer);
    } catch (failure) {
      setError(failureText(failure));
      if (failure instanceof ApiError) setIssues(failure.issues);
      setBusy(false);
    }
  }

  const issue = (path: string) => issues.find((entry) => entry.path === path && entry.row === undefined)?.message;
  const available = results.filter((item) => !item.inTransit && !picked.some((entry) => entry.item.id === item.id));

  return (
    <aside className="panel wide" role="dialog" aria-labelledby="new-transfer-title">
      <header className="panel-head">
        <h2 id="new-transfer-title">New transfer</h2>
        <button type="button" className="button quiet icon-button" onClick={onClose} aria-label="Close New transfer">
          <Icon name="close" />
        </button>
      </header>
      <form onSubmit={submit} className="panel-form" noValidate>
        <div className="panel-body stack">
          <div className="field-row">
            <div className="field">
              <label className="label" htmlFor="transfer-from">
                From
              </label>
              <select
                id="transfer-from"
                value={fromLabId}
                onChange={(event) => {
                  setFromLabId(event.target.value);
                  setPicked([]);
                }}
                aria-invalid={Boolean(issue("fromLabId"))}
                autoFocus
              >
                <option value="">Choose a site</option>
                {labs.map((lab) => (
                  <option key={lab.id} value={lab.id}>
                    {lab.code} – {lab.name}
                  </option>
                ))}
              </select>
              {issue("fromLabId") && <span className="field-error">{issue("fromLabId")}</span>}
            </div>
            <div className="field">
              <label className="label" htmlFor="transfer-to">
                To
              </label>
              <select id="transfer-to" value={toLabId} onChange={(event) => setToLabId(event.target.value)} aria-invalid={Boolean(issue("toLabId"))}>
                <option value="">Choose a site</option>
                {destinations
                  .filter((lab) => lab.id !== fromLabId)
                  .map((lab) => (
                    <option key={lab.id} value={lab.id}>
                      {lab.code} – {lab.name}
                    </option>
                  ))}
              </select>
              {issue("toLabId") && <span className="field-error">{issue("toLabId")}</span>}
            </div>
          </div>

          <fieldset className="field">
            <legend className="label">Items to send ({picked.length})</legend>
            {picked.length === 0 ? (
              <p className="muted">Nothing added yet. Find items below and add them.</p>
            ) : (
              <ul className="picked" data-testid="picked">
                {picked.map((entry, index) => (
                  <li key={entry.item.id}>
                    <span className="tag small">{entry.item.tag}</span>
                    <span className="picked-name">{entry.item.name}</span>
                    {entry.item.tracking !== "individual" ? (
                      <span className="picked-qty">
                        <label className="visually-hidden" htmlFor={`send-${entry.item.id}`}>
                          How many {entry.item.stockUnit ?? "units"} of {entry.item.name} to send, up to {entry.item.quantity}
                        </label>
                        <Stepper
                          id={`send-${entry.item.id}`}
                          value={entry.quantity}
                          min={1}
                          onChange={(value) => setPicked(picked.map((row, i) => (i === index ? { ...row, quantity: Math.min(value, entry.item.quantity) } : row)))}
                        />
                        <span className="muted">of {entry.item.quantity} {entry.item.stockUnit ?? "units"}</span>
                      </span>
                    ) : (
                      <span className="muted">1 asset</span>
                    )}
                    <button type="button" className="button quiet small" onClick={() => setPicked(picked.filter((_, i) => i !== index))} aria-label={`Remove ${entry.item.name} ${entry.item.tag}`}>
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>

          {fromLabId && (
            <div className="field">
              <label className="label" htmlFor="transfer-find">
                Find items in the sending site
              </label>
              <input id="transfer-find" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Name, tag or serial" autoComplete="off" />
              <ul className="pick-results" aria-label="Items you can add">
                {available.slice(0, 12).map((item) => (
                  <li key={item.id}>
                    <span className="tag small">{item.tag}</span>
                    <span className="picked-name">{item.name}</span>
                    <span className="muted">{item.tracking === "stock" ? `${item.quantity} ${item.stockUnit}` : item.tracking === "group" ? `group of ${item.quantity}` : ""}</span>
                    <button
                      type="button"
                      className="button small"
                      disabled={item.tracking === "stock" && item.quantity === 0}
                      onClick={() => setPicked([...picked, { item, quantity: item.tracking === "group" ? item.quantity : 1 }])}
                      aria-label={`Add ${item.name} ${item.tag}`}
                    >
                      <Icon name="plus" size={16} /> Add
                    </button>
                  </li>
                ))}
                {available.length === 0 && <li className="muted">No more items match.</li>}
              </ul>
            </div>
          )}

          <div className="field">
            <label className="label" htmlFor="transfer-note-new">
              Note (optional)
            </label>
            <input id="transfer-note-new" type="text" value={note} onChange={(event) => setNote(event.target.value)} autoComplete="off" />
          </div>
          {error && (
            <p className="error-summary" role="alert" data-testid="transfer-error">
              <Icon name="warning" /> {error}
            </p>
          )}
        </div>
        <footer className="panel-foot">
          <button type="submit" className="button primary" disabled={busy}>
            {busy ? "Sending…" : `Send ${picked.length || ""} ${picked.length === 1 ? "item" : "items"}`.replace("  ", " ")}
          </button>
          <button type="button" className="button quiet" onClick={onClose}>
            Cancel
          </button>
        </footer>
      </form>
    </aside>
  );
}
