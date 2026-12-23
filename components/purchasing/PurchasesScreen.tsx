"use client";

import { useCallback, useEffect, useRef, useState, type InputHTMLAttributes, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { missingRequired } from "@/lib/client/required";
import { SuppliersPanel, useSuppliers } from "./SuppliersPanel";
import { blankWarranty, WarrantyFields } from "../assets/AcquisitionFields";
import { read, type Issue } from "@/lib/client/api";
import { formatDate, formatDateTime } from "@/lib/client/format";
import { saveFailureText, useKept, useSaveSettled } from "@/lib/client/save";
import type { ItemRow, Purchase, Supplier } from "@/lib/client/types";
import { useManagement } from "../shell/AppShell";
import { TextField, PlacementFields } from "../assets/ItemFields";

import {FlowHeading,FlowRow,Glyph,ModuleIndex,type GlyphName} from "../ui/FlowUI";
import {HelpLink} from "../shell/WorkspaceNav";
import {pageURL} from "@/lib/domain/hosted-path";
import { useForm } from "../ui/useForm";

type Loaded = { purchases: (Purchase & {own?:boolean;stockLinked?:boolean})[]; nextCursor: string | null };
type OpenForm = { kind: "new" | "decide" | "order" | "receive" | "cancel"; id?: string };
type Saved = { purchase: Purchase };

type Entry = Loaded["purchases"][number];

const STATUS: Record<Purchase["status"], { label: string; icon: GlyphName }> = {
  requested: { label: "Awaiting approval", icon: "cart" },
  approved: { label: "Approved", icon: "check" },
  rejected: { label: "Rejected", icon: "close" },
  ordered: { label: "Ordered", icon: "cart" },
  partly_received: { label: "Partly delivered", icon: "box" },
  received: { label: "Delivered", icon: "box" },
  cancelled: { label: "Cancelled", icon: "close" },
};
const money = (minor: number, currency: string | null) => `${currency} ${(minor / 100).toFixed(2)}`;
const count = (quantity: number, unit: string | null) => `${quantity}${unit ? ` ${unit}` : ""}`;
const estimate = (entry: Purchase) => entry.estimateMinor == null ? "" : money(entry.estimateMinor, entry.estimateCurrency);
const whole = (text: string): number | "" => /^\d{1,7}$/.test(text) ? Number(text) : "";

/** One label, control, hint and message in the step screen size. */
function InputField({ id, label, hint, error, ...props }: { id: string; label: string; hint?: string; error?: string } & InputHTMLAttributes<HTMLInputElement>) {
  return <div className="ws-field">
    <label htmlFor={id}>{label}</label>
    <input id={id} type="text" autoComplete="off" aria-invalid={!!error || undefined}
      aria-describedby={[hint && id + "-hint", error && id + "-error"].filter(Boolean).join(" ") || undefined} {...props}/>
    {hint && <small id={id + "-hint"}>{hint}</small>}
    {error && <span className="error-text" id={id + "-error"}>{error}</span>}
  </div>;
}

/** Request, review, order and delivery, 5:102 to 5:105. */
function Step({ step, title, site, tip, testId, children }: { step?: number; title: string; site: string; tip: string; testId?: string; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    window.scrollTo(0, 0);
    root.current?.querySelector("h1")?.focus({ preventScroll: true });
  }, []);
  return <div className="af-wizard af-purchase" ref={root} data-testid={testId}>
    <FlowHeading title={title} kicker={"Resources  /  " + site}/>
    {step && <div className="af-meter"><strong>Purchase</strong><span>Step {step} of 4</span>
      <div>{[1, 2, 3, 4].map(n => <i key={n} data-done={n <= step}/>)}</div></div>}
    <div className="af-panels">
      {children}
      <aside className="af-panel"><Glyph name="info"/><h2>Good to know</h2><p>{tip}</p><HelpLink/></aside>
    </div>
  </div>;
}

/** Procurement: what has been asked for, what was decided, what is on order and what has arrived. */
export function PurchasesScreen({Approval,waiting,lab,access,approver,inspection}:{Approval?: React.ComponentType<{purchase: Purchase; site: string; lab: string; inspection?: string; unordered?: boolean}>; approver?:boolean;inspection?:string;lab?:string;access?:PurchaseAccess;
  /** Shown on a purchase whose next step belongs to somebody else. */
  waiting?:(step: "order" | "receive") => ReactNode}={}) {
  const shell = useManagement();
  const canWrite = !access && shell.summary.canAddItems;
  const order=access?.order ?? canWrite,receive=access?.receive ?? canWrite;
  const manageSuppliers=access?.suppliers ?? canWrite;
  const directory = useSuppliers(order,lab);
  const suppliersOpen = useKept(shell.user.id, "suppliers:visible", false);
  const focus = useSearchParams().get("id");
  const router = useRouter();
  const labs = shell.summary.labs;
  const [stage,setStage]=useState<"order"|"receive"|null>(null);
  const [approval,confirmApproval]=useState<Purchase>();
  const site=labs[0]?.name??"Site";
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState({ lab: lab ?? "", open: true });
  const openKept = useKept<OpenForm | null>(shell.user.id, "purchases:open", null);
  const [partRequest,setPartRequest]=useState(()=>!!lab&&!!access?.request&&!focus&&new URLSearchParams(location.search).get("new")==="1");
  const open = openKept.value??(partRequest?{kind:"new" as const,id:undefined}:null);
  const setOpen = (next: OpenForm | null) => {
    if(partRequest){
      setPartRequest(false);
      const url=new URL(location.href);
      for(const key of ["new","order","ref"])url.searchParams.delete(key);
      history.replaceState(history.state,"",url);
    }
    if(next)openKept.set(next);
    else openKept.clear();
  };
  const url = focus ? `/api/purchases?id=${encodeURIComponent(focus)}${lab?"&lab="+lab:""}` : `/api/purchases?lab=${filter.lab}${filter.open ? "&open=1" : ""}`;

  // A response from Open only must not replace a newer request opened by its link.
  const generation = useRef(0);
  const load = useCallback(async () => {
    const current = ++generation.current;
    try {
      const result = await read<Loaded>(url);
      if (current !== generation.current) return;
      setData(result);
      setError(null);
    } catch (failure) {
      if (current !== generation.current) return;
      setError(saveFailureText(failure));
      setData((current) => current ?? { purchases: [], nextCursor: null });
    }
  }, [url]);
  useEffect(() => void load(), [load]);
  // Somebody else's decision, order or delivery shows up here without reloading the page.
  useEffect(() => {
    const changed = () => void load();
    window.addEventListener("workspace-changes", changed);
    return () => window.removeEventListener("workspace-changes", changed);
  }, [load]);
  // A save that finished after its form was closed and opened again still shows up here.
  useSaveSettled(load);
  async function showMore() {
    if (!data?.nextCursor) return;
    const current = generation.current;
    try {
      const next = await read<Loaded>(`${url}&after=${encodeURIComponent(data.nextCursor)}`);
      if (current !== generation.current) return;
      setData({ ...data, purchases: [...data.purchases, ...next.purchases], nextCursor: next.nextCursor });
    } catch (failure) {
      setError(saveFailureText(failure));
    }
  }
  const done = (message: string) => {
    setOpen(null);
    shell.toast({ message });
    void load();
  };

  function decided({purchase}:Saved){
    if(approver&&access?.approve&&purchase.status==="approved"){
      setOpen(null);
      confirmApproval(purchase);
    }else done(purchase.ref+(purchase.status==="rejected"?" rejected.":" approved."));
  }
  if(Approval&&approval&&lab&&approver&&access?.approve){
    return <Approval purchase={approval} site={site} lab={lab} inspection={inspection} unordered={access.nobodyOrders}/>;
  }
  const siteOf = (entry: Entry) => lab ? site : entry.lab;
  const own = (entry: Entry) => entry.own ?? entry.requesterId === shell.user.id;
  const mayDecide = (entry: Entry) => entry.status === "requested" && (!access || (access.approve && !own(entry)));
  const mayCancel = (entry: Entry) => !["received", "rejected", "cancelled"].includes(entry.status) &&
    (access ? access.request && own(entry) && entry.status === "requested" : own(entry) || canWrite);
  const mayOrder = (entry: Entry) => order && entry.status === "approved";
  const mayReceive = (entry: Entry) => receive && (entry.status === "ordered" || entry.status === "partly_received");
  const page = (id?: string) => "/purchases" + (lab ? "?lab=" + lab : "") + (id ? (lab ? "&" : "?") + "id=" + id : "");
  const root = (children: ReactNode) => <div className={lab ? undefined : "ws af-local-stock af-layout"}>{children}</div>;
  const canRequest = (access?.request ?? canWrite) && labs.length > 0;

  if (!focus && canRequest && open?.kind === "new") return root(<RequestForm key="new" site={lab ? site : undefined} inventory={access?.inventory ?? true} labs={labs}
    currency={access?.currency ?? shell.summary.settings?.defaultCurrency ?? ""} onCancel={() => setOpen(null)} onStale={load}
    onSaved={(saved) => done(`Requested as ${saved.purchase.ref}.`)}/>);
  const active = open?.id ? data?.purchases.find((entry) => entry.id === open.id) : undefined;
  const chosen = focus ? data?.purchases[0] : undefined;
  // A review link opens the decision itself. Someone who can only review has nothing else to do here.
  const reviewing = active && open?.kind === "decide" ? active : chosen && access && !active ? chosen : undefined;
  if (reviewing && mayDecide(reviewing)) return root(<DecideForm key={reviewing.id} entry={reviewing} site={siteOf(reviewing)} back={approver ? "Return to reviews" : "Back"}
    onCancel={() => { setOpen(null); if (approver && lab) location.assign(pageURL("home", lab)); else if (access && focus) location.assign(page()); }}
    onStale={load} onSaved={(saved) => decided({ purchase: { ...saved.purchase, estimateMinor: reviewing.estimateMinor, estimateCurrency: reviewing.estimateCurrency } })}/>);
  if (active && open?.kind === "order" && mayOrder(active)) return root(<OrderForm key={active.id} site={siteOf(active)} access={access} suppliers={directory.suppliers} entry={active}
    onCancel={() => setOpen(null)} onStale={load} onSaved={() => done(`${active.ref} recorded as ordered.`)}/>);
  if (active && open?.kind === "receive" && mayReceive(active)) return root(<ReceiveForm key={active.id} site={siteOf(active)} registerAllowed={access?.register ?? true} entry={active}
    onCancel={() => setOpen(null)} onStale={load} onSaved={({ purchase }) => {
      done(purchase.status === "received" ? `${active.ref}: everything delivered.` : `${active.ref}: ${purchase.outstanding} still to come.`);
      if (purchase.status === "received" && (lab || purchase.receipts.some(r => r.registered.length))) router.push(page(active.id));
    }}/>);
  if (active && open?.kind === "cancel" && mayCancel(active)) return root(<CancelForm key={active.id} site={siteOf(active)} entry={active} onCancel={() => setOpen(null)} onStale={load}
    onSaved={() => done(`${active.ref} cancelled.`)}/>);

  const problems = <>
    {error && <p className="notice" role="status">{error} <button type="button" className="button quiet" onClick={() => void load()}>Refresh</button></p>}
    {directory.error && <p className="notice" role="status">{directory.error} <button type="button" className="button quiet" onClick={() => void directory.load()}>Refresh suppliers</button></p>}
  </>;

  if (focus) return root(<div className="af-wizard af-purchase">
    <FlowHeading title={chosen ? "Purchase " + chosen.ref : "Purchase"} kicker={"Resources  /  " + (chosen ? siteOf(chosen) : site)}/>
    {problems}
    <div className="af-panels" data-testid="purchases">
      {!data ? <div className="skeleton" role="status" aria-busy="true" aria-label="Loading purchase requests"/> :
        !chosen ? !error && <section className="af-panel"><h2>Purchase request not found.</h2><p>It may have been removed, or you may not have access to it.</p></section> :
        <Details entry={chosen}>
          {chosen.status === "approved" && !order && waiting?.("order")}
          {["ordered", "partly_received"].includes(chosen.status) && !receive && waiting?.("receive")}
          <div className="ws-row">
            {mayDecide(chosen) && <button type="button" className="ws-action ws-primary" aria-label={`Review purchase ${chosen.ref}`} onClick={() => setOpen({ kind: "decide", id: chosen.id })}>Review purchase</button>}
            {mayOrder(chosen) && <button type="button" className="ws-action ws-primary" aria-label={`Place order for ${chosen.ref}`} onClick={() => setOpen({ kind: "order", id: chosen.id })}>Place order</button>}
            {mayReceive(chosen) && <button type="button" className="ws-action ws-primary" aria-label={`Record delivery for ${chosen.ref}`} onClick={() => setOpen({ kind: "receive", id: chosen.id })}>Record delivery</button>}
            {mayCancel(chosen) && <button type="button" className="ws-action" aria-label={`Cancel request ${chosen.ref}`} onClick={() => setOpen({ kind: "cancel", id: chosen.id })}>Cancel request</button>}
          </div>
        </Details>}
      <section className="af-panel af-purchase-links"><h2>Related actions</h2>
        <FlowRow icon="cart" title="All purchase requests" detail="Return to the list" href={page()}/>
      </section>
    </div>
  </div>);

  const shown = data?.purchases.filter((entry) => stage === "order" ? entry.status === "approved" : stage === "receive" ? ["ordered", "partly_received"].includes(entry.status) : true) ?? [];
  const begin = (kind: "order" | "receive", fits: (entry: Entry) => boolean) => {
    const ready = data?.purchases.filter(fits) ?? [];
    if (ready.length === 1 && !data?.nextCursor) setOpen({ kind, id: ready[0]!.id });
    else setStage(kind);
  };
  const empty = stage === "order" ? "No approved purchase is waiting to be ordered." : stage === "receive" ? "No ordered purchase is waiting for delivery." :
    filter.open ? "No purchase request is open." : "No purchase requests yet.";
  return root(<>
    {(error || directory.error) && <div className="af-stack af-purchase-problems">{problems}</div>}
    <ModuleIndex testId="purchases" group="Resources" site={site} title="Purchases" subtitle="Track a purchase from request to delivery." count={data && !error ? shown.length : undefined}
      list={stage === "order" ? "Ready to order" : stage === "receive" ? "Awaiting delivery" : undefined}
      primary={canRequest ? "New purchase" : undefined} run={canRequest ? () => setOpen({ kind: "new" }) : undefined}
      related={<>
        {/* What these open depends on the list, so they wait for it. */}
        {order && <FlowRow icon="cart" title="Place order" detail="Record a supplier order" disabled={!data} onClick={() => begin("order", mayOrder)}/>}
        {receive && <FlowRow icon="box" title="Receive purchase" detail="Record delivery" disabled={!data} onClick={() => begin("receive", mayReceive)}/>}
        {(access?.inventory ?? true) && <FlowRow icon="stack" title="Stock" detail="View current balance" href={lab ? pageURL("inventory", lab) + "&view=stock" : "/inventory?kind=supply"}/>}
        {manageSuppliers && <FlowRow icon="building" title="Suppliers" detail={suppliersOpen.value ? "Hide the supplier list" : "View and edit saved suppliers"} onClick={() => suppliersOpen.set(!suppliersOpen.value)}/>}
        <FlowRow icon="cart" title={stage ? "All purchases" : filter.open ? "Show closed purchases" : "Hide closed purchases"} detail={stage ? "Return to the list" : "Delivered, rejected and cancelled"}
          onClick={() => stage ? setStage(null) : setFilter({ ...filter, open: !filter.open })}/>
      </>}>
      {labs.length > 1 && <div className="ws-field af-purchase-site">
        <label htmlFor="purchase-lab">Site</label>
        <select id="purchase-lab" value={filter.lab} onChange={(event) => setFilter({ ...filter, lab: event.target.value })}>
          <option value="">All sites</option>
          {labs.map((entry) => <option key={entry.id} value={entry.id}>{entry.code} – {entry.name}</option>)}
        </select>
      </div>}
      {!data ? <p role="status" aria-busy="true">Loading purchase requests…</p> : !shown.length ? !error && <p className="af-purchase-empty">{empty}</p> :
        shown.map((entry) => <FlowRow key={entry.id} icon={STATUS[entry.status].icon} href={page(entry.id)}
          title={entry.description + " · " + (estimate(entry) || "Qty " + count(entry.quantity, entry.unit))}
          detail={entry.ref + " · " + STATUS[entry.status].label + (entry.late ? " • Late" : "") + (lab || labs.length < 2 ? "" : " · " + entry.lab)}/>)}
      {data?.nextCursor && <button type="button" className="ws-action" onClick={() => void showMore()}>Show more</button>}
    </ModuleIndex>
    {manageSuppliers && suppliersOpen.value && <SuppliersPanel directory={directory}/>}
  </>);
}

/** Everything recorded for one purchase. Fields this person may not see arrive empty from the server. */
function Details({ entry, children }: { entry: Entry; children: ReactNode }) {
  const closed = ["received", "rejected", "cancelled"].includes(entry.status);
  const lines: [string, ReactNode][] = [
    ["Status", STATUS[entry.status].label + (entry.late ? " · Late" : "")],
    ["Quantity", count(entry.quantity, entry.unit)],
    ["Estimated cost", estimate(entry)],
    ["Requested by", `${entry.requester}, ${formatDateTime(entry.createdAt)}`],
    ["Needed by", entry.neededBy && formatDate(entry.neededBy)],
    ["Reason", entry.reason],
    ["Adds to stock", entry.item],
    ["Issue", entry.issueRef],
    ["Work order", entry.workOrderRef],
    ["Decision", entry.decidedBy && `${entry.status === "rejected" ? "Rejected" : `Approved for ${count(entry.approvedQuantity ?? 0, entry.unit)}`} by ${entry.decidedBy}, ${formatDateTime(entry.decidedAt!)}`],
    ["Decision note", entry.decisionNote],
    ["Supplier", entry.supplier],
    ["Order reference", entry.orderReference],
    ["Price of one", entry.unitCostMinor !== null && money(entry.unitCostMinor, entry.currency)],
    ["Ordered", entry.orderedAt && formatDate(entry.orderedAt)],
    ["Expected", entry.expectedDate && formatDate(entry.expectedDate)],
    ["Buyer", entry.owner],
    ["Cancelled", entry.closeNote],
  ];
  return <section className="af-panel" data-ref={entry.ref}>
    <h2>{entry.description}</h2>
    <dl>{lines.filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {entry.receipts.length > 0 && <ul className="resolution-list" aria-label={`Deliveries on ${entry.ref}`}>
      {entry.receipts.map((receipt, index) => <li key={index}>
        <strong>{count(receipt.quantity, entry.unit)} delivered</strong>{" "}
        <span className="muted">
          {receipt.receivedBy}, {formatDateTime(receipt.receivedAt)}. {receipt.invoiceNumber && `Invoice ${receipt.invoiceNumber}. `}
          {receipt.addedToStock ? "Added to stock." : receipt.registered.length ? "Added to Assets." : "Delivery only."} {receipt.note}
        </span>
        {receipt.registered.map(unit => <span key={unit.tag}> {unit.id ? <Link href={`/inventory/${unit.id}`}>{unit.tag}</Link> : `${unit.tag} (deleted)`}</span>)}
      </li>)}
    </ul>}
    {entry.approvedQuantity !== null && !closed && entry.status !== "approved" && <p data-testid="outstanding">
      {entry.receivedQuantity} of {count(entry.approvedQuantity, entry.unit)} delivered; {entry.outstanding} still to come.
    </p>}
    {children}
  </section>;
}

/** The repair that asked for a part, when the request was started from its work form. */
function linkedOrder() {
  const query = new URLSearchParams(location.search), id = query.get("order"), ref = query.get("ref");
  return id && ref && /^WO-\d+$/.test(ref) ? { id, ref } : null;
}

function RequestForm({ site, currency, inventory, labs, onCancel, onSaved, onStale }: { site?: string; currency: string; inventory:boolean; labs: { id: string; code: string; name: string }[]; onCancel: () => void; onSaved: (saved: Saved) => void; onStale: () => void }) {
  const shell = useManagement();
  const form = useForm("purchases:new", { labId: labs[0]?.id ?? "", description: "", quantity: 1 as number | "", unit: "", itemId: "", reason: "", neededBy: "", estimatedCost: "", currency });
  const value = form.value;
  const set = (change: Partial<typeof value>) => form.set({ ...value, ...change });
  const [supplies, setSupplies] = useState<ItemRow[]>([]);
  const [issues, setIssues] = useState<{ path: string; message: string }[]>([]);
  const [preview, show] = useState(false);
  const [repair] = useState(linkedOrder);
  useEffect(() => {
    if (!inventory || !value.labId) return;
    read<{ items: ItemRow[] }>(`/api/inventory?lab=${value.labId}&kind=supply&sort=name`)
      .then((result) => setSupplies(result.items))
      .catch(() => setSupplies([]));
  }, [inventory,value.labId]);
  const errorFor = (path: string) => issues.find((issue) => issue.path === path)?.message;
  // Drafts saved before estimates were added have no cost or currency.
  const cost = value.estimatedCost ?? "", code = value.currency ?? currency;
  return <Step step={1} title="Request a purchase" site={site ?? labs.find((entry) => entry.id === value.labId)?.name ?? "Site"} tip={shell.hosted ? "A different authorised person must review this request before an order can be placed." : "Approve the request before you place the order."}>
    <form className="af-panel" noValidate data-testid="purchase-form" onSubmit={(event) => {
      event.preventDefault();
      setIssues([]);
      void form.save<Saved>("purchase.request", { ...value, estimatedCost: cost, currency: code, itemId: value.itemId || null, workOrderId: repair?.id ?? null }, onSaved, onStale, (failure) => { show(false); setIssues(failure.issues); });
    }}>
      <h2>{preview ? "What the approver sees" : repair ? "Request a replacement part" : "Request an item"}</h2>
      {preview ? <dl>
        <div><dt>Request</dt><dd>{value.description || "Not entered"}</dd></div>
        <div><dt>Quantity</dt><dd>{count(Number(value.quantity), value.unit)}</dd></div>
        <div><dt>Total</dt><dd>{cost ? code + " " + cost : "No estimate given"}</dd></div>
        {value.reason && <div><dt>Reason</dt><dd>{value.reason}</dd></div>}
        {value.neededBy && <div><dt>Needed by</dt><dd>{formatDate(value.neededBy)}</dd></div>}
        {repair && <div><dt>Work order</dt><dd>{repair.ref}</dd></div>}
      </dl> : <>
        {labs.length > 1 && <div className="ws-field">
          <label htmlFor="purchase-new-lab">Site</label>
          <select id="purchase-new-lab" value={value.labId} onChange={(event) => set({ labId: event.target.value, itemId: "" })}>
            {labs.map((lab) => <option key={lab.id} value={lab.id}>{lab.code} – {lab.name}</option>)}
          </select>
        </div>}
        <InputField id="purchase-what" label="Item" value={value.description} error={errorFor("description")} onChange={(event) => set({ description: event.target.value })}/>
        <InputField id="purchase-quantity" label="Quantity" type="number" inputMode="numeric" min={1} step={1} value={value.quantity} error={errorFor("quantity")} onChange={(event) => set({ quantity: whole(event.target.value) })}/>
        <InputField id="purchase-cost" label="Estimated cost" inputMode="decimal" placeholder={"Total" + (code ? " in " + code : "") + " (optional)"} value={cost} error={errorFor("estimatedCost")} onChange={(event) => set({ estimatedCost: event.target.value })}/>
        {!currency && <InputField id="purchase-currency" label="Currency" placeholder="MYR" value={code} error={errorFor("currency")} onChange={(event) => set({ currency: event.target.value.toUpperCase().slice(0, 3) })}/>}
        <InputField id="purchase-reason" label="Reason" value={value.reason} onChange={(event) => set({ reason: event.target.value })}/>
        {repair && <dl><div><dt>Work order</dt><dd>{repair.ref}</dd></div></dl>}
        <details open={!!(value.unit || value.itemId || value.neededBy) || undefined}>
          <summary>More details</summary>
          <div className="ws-stack">
            <InputField id="purchase-unit" label="Counted in" placeholder="boxes, reels, pieces" value={value.unit} onChange={(event) => set({ unit: event.target.value })}/>
            {supplies.length > 0 && <div className="ws-field">
              <label htmlFor="purchase-supply">Is it more of a supply already recorded?</label>
              <select id="purchase-supply" value={value.itemId} onChange={(event) => set({ itemId: event.target.value })} aria-describedby="purchase-supply-hint">
                <option value="">No, or not sure</option>
                {supplies.map((item) => <option key={item.id} value={item.id}>{item.tag} {item.name}</option>)}
              </select>
              <small id="purchase-supply-hint">Each delivery is then added to its stock.</small>
            </div>}
            <InputField id="purchase-needed" label="Needed by" type="date" value={value.neededBy} onChange={(event) => set({ neededBy: event.target.value })}/>
          </div>
        </details>
        <button type="button" className="af-text" onClick={() => show(true)}>See what the approver sees</button>
      </>}
      {form.problem}
      <div className="ws-row">
        <button type="submit" className="ws-action ws-primary" disabled={form.busy}>{form.busy ? "Saving…" : "Submit request"}</button>
        <button type="button" className="ws-action" disabled={form.busy} onClick={() => { if (preview) { show(false); return; } form.abandon(); onCancel(); }}>{preview ? "Edit request" : "Cancel"}</button>
      </div>
    </form>
  </Step>;
}

function DecideForm({ entry, site, back, onCancel, onSaved, onStale }: { entry: Entry; site: string; back: string; onCancel: () => void; onSaved: (saved: Saved) => void; onStale: () => void }) {
  const form = useForm(`purchases:decide:${entry.id}`, { decision: "approved" as "approved" | "rejected", approvedQuantity: entry.quantity as number | "", note: "" });
  const value = form.value;
  const set = (change: Partial<typeof value>) => form.set({ ...value, ...change });
  const id = `decide-${entry.id}`;
  const [changed] = useState(form.dirty);
  return <Step step={2} title="Review purchase" site={site} testId="purchases" tip="Confirm that the replacement is needed and the amount is within the approved budget.">
    <form className="af-panel" noValidate onSubmit={(event) => {
      event.preventDefault();
      // An empty quantity must be refused, not read as the full amount.
      void form.save<Saved>("purchase.decide", { id: entry.id, expectedVersion: entry.version, decision: value.decision, approvedQuantity: value.decision === "approved" ? Number(value.approvedQuantity) : null, note: value.note }, onSaved, onStale);
    }}>
      <h2>Review purchase {entry.ref}</h2>
      <dl>
        <div><dt>Request</dt><dd>{entry.description}</dd></div>
        <div><dt>Requested by</dt><dd>{entry.requester}</dd></div>
        <div><dt>Quantity</dt><dd>{count(entry.quantity, entry.unit)}</dd></div>
        <div><dt>Total</dt><dd>{estimate(entry) || "No estimate given"}</dd></div>
        {entry.reason && <div><dt>Reason</dt><dd>{entry.reason}</dd></div>}
        {entry.neededBy && <div><dt>Needed by</dt><dd>{formatDate(entry.neededBy)}</dd></div>}
        {entry.item && <div><dt>Adds to stock</dt><dd>{entry.item}</dd></div>}
        {entry.issueRef && <div><dt>Issue</dt><dd>{entry.issueRef}</dd></div>}
        {entry.workOrderRef && <div><dt>Work order</dt><dd>{entry.workOrderRef}</dd></div>}
      </dl>
      <details open={changed || undefined}>
        <summary>Change quantity or reject</summary>
        <div className="ws-stack">
          <fieldset className="segmented">
            <legend className="label">Decision on {entry.ref}</legend>
            {(["approved", "rejected"] as const).map((decision) => <label key={decision}>
              <input type="radio" name={id} checked={value.decision === decision} onChange={() => set({ decision })}/>
              <span>{decision === "approved" ? "Approve" : "Reject"}</span>
            </label>)}
          </fieldset>
          {value.decision === "approved" && entry.quantity > 1 && <InputField id={`${id}-quantity`} type="number" inputMode="numeric" min={1} max={entry.quantity} step={1}
            label={`How many are approved, of ${entry.quantity} asked for`} value={value.approvedQuantity}
            onChange={(event) => { const next = whole(event.target.value); set({ approvedQuantity: next === "" ? "" : Math.min(next, entry.quantity) }); }}/>}
          <InputField id={`${id}-note`} value={value.note} onChange={(event) => set({ note: event.target.value })}
            label={value.decision === "rejected" ? "Why is it rejected?" : Number(value.approvedQuantity) < entry.quantity ? "Why fewer than asked for?" : "Note (optional)"}/>
        </div>
      </details>
      {form.problem}
      <div className="ws-row">
        <button type="submit" className="ws-action ws-primary" disabled={form.busy}>{form.busy ? "Saving…" : value.decision === "approved" ? "Approve purchase" : "Reject purchase"}</button>
        <button type="button" className="ws-action" disabled={form.busy} onClick={() => { form.abandon(); onCancel(); }}>{back}</button>
      </div>
    </form>
  </Step>;
}

function OrderForm({ access,entry, site, suppliers, onCancel, onSaved, onStale }: { access?:PurchaseAccess;entry: Entry; site: string; suppliers: Supplier[]; onCancel: () => void; onSaved: (saved: Saved) => void; onStale: () => void }) {
  const shell = useManagement();
  const form = useForm(`purchases:order:${entry.id}`, { expectedVersion: entry.version, supplierId: "", supplier: "", orderReference: "", orderDate: "", expectedDate: "", unitCost: "", currency: access?.currency ?? shell.summary.settings?.defaultCurrency ?? "" });
  const value = form.value;
  const set = (change: Partial<typeof value>) => form.set({ ...value, ...change });
  const [issues, setIssues] = useState<{ path: string; message: string }[]>([]);
  const errorFor = (path: string) => issues.find((issue) => issue.path === path)?.message;
  const id = `order-${entry.id}`;
  const active = suppliers.filter(s => s.active), saved = active.length > 0 || !!value.supplierId;
  return <Step step={3} title="Place order" site={site} tip="An order reserves no stock. Confirm the quantity physically received when the delivery arrives.">
    <form className="af-panel" noValidate onSubmit={(event) => {
      event.preventDefault();
      setIssues([]);
      void form.save<Saved>("purchase.order", { id: entry.id, ...value }, onSaved, onStale, failure => setIssues(failure.issues));
    }}>
      <h2>Record the supplier order</h2>
      <dl><div><dt>{entry.ref}</dt><dd>{entry.description}, {count(entry.approvedQuantity ?? entry.quantity, entry.unit)}</dd></div></dl>
      <InputField id={`${id}-ref`} label="Reference" value={value.orderReference} onChange={(event) => set({ orderReference: event.target.value })}/>
      {saved && <div className="ws-field">
        <label htmlFor={`${id}-saved`}>Saved supplier</label>
        <select id={`${id}-saved`} value={value.supplierId} onChange={e => set({ supplierId: e.target.value })}>
          <option value="">Enter a one-off name</option>
          {value.supplierId && !active.some(s => s.id === value.supplierId) && <option value={value.supplierId} disabled>Supplier unavailable</option>}
          {active.map(s => <option value={s.id} key={s.id}>{s.name}</option>)}
        </select>
      </div>}
      {!value.supplierId && <InputField id={`${id}-supplier`} label="Supplier" value={value.supplier} error={errorFor("supplier")} onChange={(event) => set({ supplier: event.target.value })}/>}
      <InputField id={`${id}-date`} label="Order date" type="date" hint="Leave empty for today." value={value.orderDate ?? ""} error={errorFor("orderDate")} onChange={(event) => set({ orderDate: event.target.value })}/>
      <InputField id={`${id}-expected`} label="Expected delivery (optional)" type="date" value={value.expectedDate} onChange={(event) => set({ expectedDate: event.target.value })}/>
      {(!access || access.price) && <div className="af-purchase-price">
        <InputField id={`${id}-cost`} label="Price of one (optional)" inputMode="decimal" placeholder="45.90" value={value.unitCost} error={errorFor("unitCost")} onChange={(event) => set({ unitCost: event.target.value })}/>
        <InputField id={`${id}-currency`} label="Currency" value={value.currency} error={errorFor("currency")} onChange={(event) => set({ currency: event.target.value.toUpperCase().slice(0, 3) })}/>
      </div>}
      {form.problem}
      <div className="ws-row">
        <button type="submit" className="ws-action ws-primary" disabled={form.busy}>{form.busy ? "Saving…" : "Record order"}</button>
        <button type="button" className="ws-action" disabled={form.busy} onClick={() => { form.abandon(); onCancel(); }}>Back</button>
      </div>
    </form>
  </Step>;
}

function ReceiveForm({ registerAllowed,entry, site, onCancel, onSaved, onStale }: { registerAllowed:boolean;entry: Entry; site: string; onCancel: () => void; onSaved: (saved: Saved) => void; onStale: () => void }) {
  const blankRow = { tag: "", serial: "", assetNumber: "" };
  const form = useForm(`purchases:receive:${entry.id}`, {
    quantity: entry.outstanding as number | "", expectedVersion: entry.version, note: "", invoiceNumber: "", register: false,
    kind: "equipment", name: entry.description, brand: "", model: "", purchaseDate: "", warranty: blankWarranty,
    location: "", custom: {} as Record<string, string>, productTypeId: "", placeId: "", rows: [] as (typeof blankRow)[],
  });
  const [issues, setIssues] = useState<Issue[]>([]);
  const set = (change: Partial<typeof form.value>) => form.set({ ...form.value, ...change });
  const { quantity: entered, expectedVersion, register, invoiceNumber, note, rows, ...shared } = form.value;
  const quantity = Number(entered);
  const tooMany = register && quantity > 100;
  const units = register && !tooMany ? Array.from({ length: quantity }, (_, index) => rows[index] ?? blankRow) : [];
  const hiddenRows = rows.slice(register ? quantity : 0).some(row => row && (row.tag || row.serial || row.assetNumber));
  const issueFor = (path: string, row?: number) => issues.find(i => i.row === row && i.path === path)?.message;
  const id = `receive-${entry.id}`;
  return (
    <Step step={4} title="Record delivery" site={site} tip="Receive supplies into stock. Register individually tracked equipment with an asset tag before issuing it.">
    <form
      className="af-panel"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const missing = register ? missingRequired({ labId: entry.labId, ...shared }) : [];
        setIssues(missing);
        if (missing.length || tooMany || hiddenRows) return;
        void form.save<Saved>("purchase.receive", { id: entry.id, expectedVersion, quantity, note, invoiceNumber,
          registration: register ? { ...shared, rows: units } : undefined }, onSaved, onStale, failure => setIssues(failure.issues));
      }}
    >
      <h2>Receive a delivery</h2>
      <dl>
        <div><dt>Order</dt><dd>{entry.ref}</dd></div>
        <div><dt>Item</dt><dd>{entry.description}</dd></div>
        <div><dt>Still to come</dt><dd>{count(entry.outstanding, entry.unit)}</dd></div>
      </dl>
      <InputField id={`${id}-quantity`} label="Received" type="number" inputMode="numeric" min={1} max={entry.outstanding} step={1} value={entered} error={issueFor("quantity")}
        onChange={(event) => { const next = whole(event.target.value); set({ quantity: next === "" ? "" : Math.min(next, entry.outstanding) }); }}/>
      <InputField id={`${id}-note`} label="Delivery note" value={note} onChange={(event) => set({ note: event.target.value })}
        hint={(entry.stockLinked && !entry.item ? "This delivery adds to the linked stock." : entry.item ? `This adds ${quantity} to the stock of ${entry.item}.` : register ? `This creates ${quantity} tagged ${quantity === 1 ? "item" : "items"} in ${entry.lab}.` : "This records the delivery without adding items to Inventory.") + " It does not finish a repair or resolve an issue."}/>
      <InputField id={`${id}-invoice`} label="Invoice number (optional)" value={invoiceNumber} error={issueFor("invoiceNumber")} onChange={(event) => set({ invoiceNumber: event.target.value })}/>
      {registerAllowed && !entry.itemId && !entry.stockLinked && <button type="button" className="af-text" onClick={() => set({ register: !register })}>
        {register ? "Record delivery only" : "Register equipment"}</button>}
      {tooMany && <p className="notice" role="status">Register up to 100 items per delivery. Record this order in parts.</p>}
      {hiddenRows && <p className="notice" role="status">Some identifiers would be left out. Restore the quantity or clear the unused rows.
        <button type="button" className="button quiet" onClick={() => set({ rows: rows.slice(0, register ? quantity : 0) })}>Clear unused rows</button>
      </p>}
      {register && !tooMany && <>
        <div className="form-grid">
          <div className="field">
            <label className="label" htmlFor={`${id}-kind`}>Kind</label>
            <select id={`${id}-kind`} value={shared.kind} onChange={e => set({ kind: e.target.value })}>
              <option value="equipment">Equipment</option>
              <option value="tool">Tool</option>
            </select>
          </div>
          <TextField id={`${id}-name`} label="Item name" value={shared.name} onChange={name => set({ name })} error={issueFor("name")} />
          <TextField id={`${id}-brand`} label="Brand" value={shared.brand} onChange={brand => set({ brand })} />
          <TextField id={`${id}-model`} label="Model" value={shared.model} onChange={model => set({ model })} />
          <TextField id={`${id}-date`} type="date" label="Purchase date" value={shared.purchaseDate} onChange={purchaseDate => set({ purchaseDate })} />
        </div>
        <PlacementFields values={shared} onChange={set} labId={entry.labId} fieldId={path => `${id}-${path}`} issueFor={issueFor} required canAddPlace />
        <WarrantyFields id={id} value={shared.warranty} onChange={warranty => set({ warranty })} />
        <p className="hint">The details above apply to all units. Leave a tag blank to generate it automatically.</p>
        {units.map((row, index) => (
          <fieldset key={index} className="form-grid">
            <legend>Unit {index + 1}</legend>
            {([["tag", "Tag"], ["serial", "Serial number"], ["assetNumber", "Asset number"]] as const).map(([field, label]) => (
              <TextField key={field} id={`${id}-${field}-${index}`} label={label} value={row[field]}
                error={issueFor(field, index) ?? (quantity === 1 ? issueFor(field) : undefined)}
                onChange={next => {
                  const updated = rows.slice();
                  updated[index] = { ...row, [field]: next };
                  set({ rows: updated });
                }} />
            ))}
          </fieldset>
        ))}
      </>}
      {form.problem}
      <div className="ws-row">
        <button type="submit" className="ws-action ws-primary" disabled={form.busy || tooMany || hiddenRows}>{form.busy ? "Saving…" : "Confirm receipt"}</button>
        <button type="button" className="ws-action" disabled={form.busy} onClick={() => { form.abandon(); onCancel(); }}>Back</button>
      </div>
    </form>
    </Step>
  );
}

function CancelForm({ entry, site, onCancel, onSaved, onStale }: { entry: Entry; site: string; onCancel: () => void; onSaved: (saved: Saved) => void; onStale: () => void }) {
  const form = useForm(`purchases:cancel:${entry.id}`, "");
  return <Step title="Cancel request" site={site} tip="What has already been delivered stays recorded as delivered.">
    <form className="af-panel" noValidate onSubmit={(event) => {
      event.preventDefault();
      void form.save<Saved>("purchase.cancel", { id: entry.id, expectedVersion: entry.version, note: form.value }, onSaved, onStale);
    }}>
      <h2>Cancel {entry.ref}?</h2>
      <dl><div><dt>Item</dt><dd>{entry.description}</dd></div><div><dt>Status</dt><dd>{STATUS[entry.status].label}</dd></div></dl>
      <InputField id={`cancel-${entry.id}`} label={`Why is ${entry.ref} being cancelled?`} value={form.value} onChange={(event) => form.set(event.target.value)}/>
      {form.problem}
      <div className="ws-row">
        <button type="submit" className="ws-action ws-primary" disabled={form.busy}>{form.busy ? "Saving…" : "Cancel the request"}</button>
        <button type="button" className="ws-action" disabled={form.busy} onClick={() => { form.abandon(); onCancel(); }}>Keep request</button>
      </div>
    </form>
  </Step>;
}

type PurchaseAccess = { nobodyOrders?: boolean; request: boolean; approve: boolean; inventory: boolean; order: boolean; receive: boolean; register: boolean; suppliers: boolean; price: boolean; currency: string };
