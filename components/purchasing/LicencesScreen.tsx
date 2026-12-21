"use client";
import {ModuleIndex,FlowRow,FlowHeading,Glyph} from "../ui/FlowUI";
import {WorkspaceHelp,HelpLink} from "../shell/WorkspaceNav";
import {Field,Button} from "../ui/WorkspaceUI";

import Link from "next/link";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { ApiError, post, read } from "@/lib/client/api";
import { formatDate, formatDateTime } from "@/lib/client/format";
import { saveFailureText, useKept, useSaveSettled } from "@/lib/client/save";
import type { ItemRow, Licence, RefOption, Seat } from "@/lib/client/types";
import { useManagement } from "../shell/AppShell";
import { DeleteDialog } from "../ui/DeleteDialog";
import { Icon } from "../ui/Icon";
import { Stepper } from "../assets/ItemFields";
import { useForm } from "../ui/useForm";

const FACETS: [key: string, label: string, hint?: string][] = [
  ["lifecycle_status", "Status", "Seats can only be given out while the status is Active."],
  ["entitlement_type", "What it licenses"],
  ["allocation_basis", "Counted per"],
  ["commercial_model", "Commercial model"],
  ["term_type", "Term"],
  ["billing_frequency", "Billed"],
  ["plan_scope", "Plan scope"],
  ["acquisition_channel", "Bought through"],
  ["license_family", "Licence family"],
];
type Lists = Record<string, RefOption[]>;
type OpenForm = { kind: "new" | "edit" | "seat" | "release"; id?: string; seatId?: string };
type Detail = { licence: Licence; seats: Seat[] };

const money = (licence: Licence) => (licence.costMinor === null ? null : `${licence.currency} ${(licence.costMinor / 100).toFixed(2)}`);
function expiry(licence: Licence, SOON_DAYS: number): { text: string; tone: string } | null {
  if (licence.expiresInDays === null) return null;
  if (licence.expiresInDays < 0) return { text: `Expired ${formatDate(licence.expiryDate!)}`, tone: "bad" };
  if (licence.expiresInDays <= SOON_DAYS) return { text: licence.expiresInDays === 0 ? "Expires today" : `Expires in ${licence.expiresInDays} ${licence.expiresInDays === 1 ? "day" : "days"}`, tone: "warn" };
  return { text: `Until ${formatDate(licence.expiryDate!)}`, tone: "muted" };
}

/** Give out one seat, 5:107 and 5:264. Holders and releases stay on the licence record. */
function AssignSeat({licence,site,inventory,onSaved,onBack,onStale,onHolders}:{
  licence:Licence;site:string;inventory:boolean;onSaved:(detail:Detail)=>void;onBack:()=>void;onStale:()=>void;onHolders:()=>void;
}){
  const f=useForm("licences:seat:"+licence.id,{holderKind:(inventory?"item":"person") as "item"|"person",itemId:"",itemLabel:"",holderName:"",note:""});
  const v=f.value;
  const set=(change:Partial<typeof v>)=>f.set({...v,...change});
  const [assets,load]=useState<ItemRow[]>();
  const [query,search]=useState("");
  const [finding,find]=useState(false);
  const root=useRef<HTMLDivElement>(null);
  const look=useCallback(async(q:string)=>{
    try{
      const {items}=await read<{items:ItemRow[]}>("/api/inventory?lab="+licence.labId+"&q="+encodeURIComponent(q.trim()));
      load(items.filter(i=>i.tracking!=="stock"&&!i.archived));
    }catch{load([]);}
  },[licence.labId]);
  useEffect(()=>{if(inventory)void look("");},[inventory,look]);
  useEffect(()=>{
    window.scrollTo(0,0);
    root.current?.querySelector("h1")?.focus({preventScroll:true});
  },[]);
  const expired=licence.expiresInDays!==null&&licence.expiresInDays<0;
  const blocked=licence.archived?"This licence is archived.":licence.statusKey!=="lifecycle_status.active"?"Seats can be given out only while the status is Active.":
    expired?"This licence has expired.":licence.seatsFree<1?"Every seat is in use. Release one first.":"";
  const listed=assets??[];
  const ready=v.holderKind==="person"?!!v.holderName.trim():!!v.itemId;
  return <div className="af-wizard af-renew" ref={root}>
    <FlowHeading title="Manage seats" kicker={"Resources  /  "+site} subtitle="Software assignment"/>
    <div className="af-panels">
      <form className="af-panel" data-testid="seat-form" noValidate onSubmit={event=>{
        event.preventDefault();
        if(f.busy||blocked||!ready)return;
        void f.save<Detail>("seat.assign",{licenceId:licence.id,holderKind:v.holderKind,itemId:v.itemId,holderName:v.holderName,note:v.note},onSaved,onStale);
      }}>
        <h2>Manage licence seats</h2>
        <dl><div><dt>Software</dt><dd>{licence.name}</dd></div>
          <div><dt>Allocated</dt><dd data-testid="seat-count">{licence.seatsUsed} of {licence.seats}</dd></div></dl>
        {blocked?<p role="status">{blocked}</p>:<>
          <label className="ws-field">Assign to
            <select disabled={f.busy} value={v.holderKind==="person"?"person":finding?"find":v.itemId} onChange={e=>{
              const id=e.target.value;
              find(id==="find");
              if(id==="person"){set({holderKind:"person",itemId:"",itemLabel:""});return;}
              const item=listed.find(i=>i.id===id);
              set({holderKind:"item",itemId:item?id:"",itemLabel:item?item.tag+" "+item.name:""});
            }}>
              {inventory&&<><option value="">{assets?"Choose equipment or a person":"Loading equipment…"}</option>
                {v.itemId&&!listed.some(i=>i.id===v.itemId)&&<option value={v.itemId}>{v.itemLabel}</option>}
                {listed.map(i=><option key={i.id} value={i.id}>{i.tag} {i.name}</option>)}
                <option value="find">Search for other equipment</option></>}
              <option value="person">A person</option>
            </select></label>
          {finding&&<div className="af-seat-find"><Field label="Find equipment by name or tag" type="search" value={query} onChange={e=>search(e.target.value)}
            onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();void look(query).then(()=>find(false));}}}/>
            <Button onClick={()=>void look(query).then(()=>find(false))}>Find</Button></div>}
          {!finding&&query&&assets&&!assets.length&&<p role="status">No equipment at this site matches.</p>}
          {v.holderKind==="person"&&<Field label="Their name" autoComplete="off" maxLength={120} required value={v.holderName} onChange={e=>set({holderName:e.target.value})}/>}
          <dl><div><dt>Remaining after issue</dt><dd>{Math.max(0,licence.seatsFree-1)}</dd></div></dl>
        </>}
        {f.problem}
        <div className="ws-row">
          {!blocked&&<button type="submit" className="af-primary" disabled={f.busy||!ready}>{f.busy?"Saving…":"Assign seat"}</button>}
          <Button disabled={f.busy} onClick={()=>{f.abandon();onBack();}}>Cancel</Button>
        </div>
        <details><summary>Seats in use and note</summary><div className="ws-stack">
          {!blocked&&<Field label="Note (optional)" autoComplete="off" value={v.note} onChange={e=>set({note:e.target.value})}/>}
          <Button disabled={f.busy} onClick={onHolders}>View or release seats</Button>
        </div></details>
      </form>
      <aside className="af-panel"><Glyph name="info"/><h2>Good to know</h2>
        <p>Release a seat when a device is retired so that it can be reassigned.</p>
        <HelpLink/>
      </aside>
    </div>
  </div>;
}

function RenewLicence({licence,site,onSaved,onBack,onStale}:{
  licence:Licence;site:string;onSaved:(detail:Detail)=>void;onBack:()=>void;onStale:()=>void;
}){
  const f=useForm("renew:"+licence.id,{expiryDate:"",seats:String(licence.seats)});
  const v=f.value;
  const help=useContext(WorkspaceHelp);
  const root=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    window.scrollTo(0,0);
    root.current?.querySelector("h1")?.focus({preventScroll:true});
  },[]);
  const early=!!(v.expiryDate&&licence.expiryDate&&v.expiryDate<=licence.expiryDate);
  return <div className="af-wizard af-renew" ref={root}>
    <FlowHeading title="Renew licence" kicker={"Movement  /  "+site} subtitle="Software renewal"/>
    <div className="af-panels">
      <form className="af-panel" onSubmit={event=>{
        event.preventDefault();
        if(f.busy||early)return;
        void f.save<Detail>("licence.renew",{id:licence.id,expectedVersion:licence.version,expiryDate:v.expiryDate,seats:Number(v.seats)},onSaved,onStale);
      }}>
        <h2>Update the expiry date</h2>
        <dl>
          <div><dt>Software</dt><dd>{licence.name}</dd></div>
          <div><dt>Current expiry</dt><dd>{licence.expiryDate?formatDate(licence.expiryDate):"No expiry"}</dd></div>
        </dl>
        {f.problem}
        <Field label="New expiry" type="date" min={licence.startDate??undefined} required disabled={f.busy} value={v.expiryDate}
          onChange={event=>f.set({...v,expiryDate:event.target.value})}/>
        {early&&<p role="alert">Choose a date after the current expiry.</p>}
        <Field label="Seats" type="number" min={Math.max(1,licence.seatsUsed)} max={1_000_000} required disabled={f.busy} value={v.seats}
          onChange={event=>f.set({...v,seats:event.target.value})}/>
        <div className="ws-row">
          <button type="submit" className="af-primary" disabled={f.busy||early}>Save renewal</button>
          <Button disabled={f.busy} onClick={()=>{f.abandon();onBack();}}>Back</Button>
        </div>
      </form>
      <aside className="af-panel"><Glyph name="info"/><h2>Good to know</h2>
        <p>Your reminders follow the new expiry date. Review seat allocation if the total changes.</p>
        <p>{licence.seatsUsed} in use out of {licence.seats} current {licence.seats===1?"seat":"seats"}.</p>
        <button type="button" className="af-text af-wide" onClick={help}>Help centre</button>
      </aside>
    </div>
  </div>;
}

/** Software licences: what was bought, for which lab, and who or what holds each seat. */
export function LicencesScreen({lab,access}:{lab?:string;access?:LicenceAccess}={}) {
  const shell = useManagement();
  const canWrite = shell.summary.canAddItems;
  const [mode,go]=useState<"index"|"seats"|"renew"|"records">("index");
  const [selected,pick]=useState("");
  const [renewing,renew]=useState<Licence>();
  const labs = shell.summary.labs;
  const SOON_DAYS = access?.days ?? shell.summary.settings!.licenceWarningDays;
  const [data, setData] = useState<{ licences: Licence[]; nextCursor: string | null } | null>(null);
  const [lists, setLists] = useState<Lists | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState({ lab: lab??"", q: "", status: "", soon: false, archived: false });
  const [search, setSearch] = useState("");
  const [details, setDetails] = useState<Record<string, Detail>>({});
  // An archived licence being deleted.
  const [deleting, setDeleting] = useState<Licence | null>(null);
  const openKept = useKept<OpenForm | null>(shell.user.id, "licences:open", null);
  const open = openKept.value;
  const setOpen = (next: OpenForm | null) => (next ? openKept.set(next) : openKept.clear());
  const url = `/api/licences?lab=${filter.lab}&q=${encodeURIComponent(filter.q)}&status=${filter.status}${filter.soon ? `&expiring=${SOON_DAYS}` : ""}${filter.archived ? "&archived=1" : ""}`;

  const load = useCallback(async () => {
    try {
      setData(await read(url));
      setError(null);
    } catch (failure) {
      setError(saveFailureText(failure));
      setData((current) => current ?? { licences: [], nextCursor: null });
    }
  }, [url]);
  useEffect(() => void load(), [load]);
  // A save that finished after its form was closed and opened again still shows up here.
  useSaveSettled(load);
  const loadLists = useCallback(() => {
    read<{ options: RefOption[] }>(lab?"/api/licences?choices=1&lab="+lab:`/api/reference?field=${[...FACETS.map(([key]) => key), "program_tags"].map((key) => `license.${key}`).join(",")}`)
      .then(({ options }) => {
        const grouped: Lists = {};
        for (const option of options) (grouped[option.field.replace(/^license\./, "")] ??= []).push(option);
        setLists(grouped);
      })
      .catch(() => setError("The lists of licence choices could not be loaded, so licences cannot be added or edited yet."));
  }, [lab]);
  useEffect(loadLists, [loadLists]);

  const loadDetail = useCallback(async (id: string) => {
    try {
      const detail = await read<Detail>(`/api/licences/${id}`);
      setDetails((current) => ({ ...current, [id]: detail }));
    } catch (failure) {
      setError(saveFailureText(failure));
    }
  }, []);
  // A form that was left open is shown again with its licence's seats.
  useEffect(() => {
    if (open?.id && !details[open.id]) void loadDetail(open.id);
  }, [open?.id, details, loadDetail]);

  async function showMore() {
    if (!data?.nextCursor) return;
    try {
      const next = await read<{ licences: Licence[]; nextCursor: string | null }>(`${url}&after=${encodeURIComponent(data.nextCursor)}`);
      setData({ licences: [...data.licences, ...next.licences], nextCursor: next.nextCursor });
    } catch (failure) {
      setError(saveFailureText(failure));
    }
  }
  /** After a save: what came back is the licence as it now is, with its seats. */
  const saved = (detail: Detail, message: string) => {
    setDetails((current) => ({ ...current, [detail.licence.id]: detail }));
    setOpen(null);
    shell.toast({ message });
    void load();
  };
  const reload = (id?: string) => {
    void load();
    if (id) void loadDetail(id);
  };

  const site=labs.find(s=>s.id===lab)?.name??"All sites";
  if(lab&&canWrite&&renewing){
    return <RenewLicence licence={renewing} site={site}
      onBack={()=>renew(undefined)}
      onSaved={detail=>{
        renew(undefined);go("index");
        saved(detail,"Renewed "+detail.licence.name+".");
      }}
      onStale={()=>void read<Detail>("/api/licences/"+renewing.id).then(({licence})=>{
        if(licence.archived||licence.labId!==lab){renew(undefined);void load();return;}
        renew(current=>current?.id===licence.id?licence:current);
      }).catch(()=>{renew(undefined);void load();})}/>;
  }
  const seating=lab&&canWrite&&open?.kind==="seat"?data?.licences.find(l=>l.id===open.id):undefined;
  if(seating)return <AssignSeat key={seating.id} licence={seating} site={site} inventory={access?.inventory??true}
    onBack={()=>setOpen(null)} onStale={()=>reload(seating.id)}
    onHolders={()=>{setOpen(null);pick(seating.id);go("records");void loadDetail(seating.id);}}
    onSaved={detail=>{pick(seating.id);go("records");saved(detail,"Seat given. "+detail.licence.seatsFree+" free.");}}/>;
  if(lab&&mode!=="records"&&!open){
    return <ModuleIndex group="Resources" site={site} title="Software licences" count={data?.licences.length}
      list={mode==="index"?"Software licences":mode==="seats"?"Choose a licence to manage seats":"Choose a licence to renew"}
      subtitle="Review seats in use and upcoming renewals."
      primary={mode==="index"?"Manage seats":"All licences"} run={()=>go(mode==="index"?"seats":"index")}
      related={<>
        {canWrite&&<FlowRow title="Renew licence" detail="Update expiry" icon="clock" onClick={()=>go("renew")}/>}
        <FlowRow title="Search licences" detail="Filters and archived records" icon="search" onClick={()=>{pick("");go("records");}}/>
        {canWrite&&lists&&<FlowRow title="Add a licence" icon="plus18" onClick={()=>{pick("");go("records");setOpen({kind:"new"});}}/>}
      </>}>
      {error&&<p role="alert">{error}</p>}
      {!data?<p role="status">Loading licences…</p>:!data.licences.length?!error&&<p>No licences here yet.</p>:data.licences.map(l=>
        <FlowRow key={l.id} title={l.name} icon={expiry(l,SOON_DAYS)?"clock":"key"}
          detail={l.seatsUsed+" of "+l.seats+" seats in use"+(expiry(l,SOON_DAYS)?" · "+expiry(l,SOON_DAYS)?.text:"")}
          onClick={()=>{if(mode==="renew"&&canWrite&&!l.archived){renew(l);return;}if(mode==="seats"&&canWrite&&!l.archived){setOpen({kind:"seat",id:l.id});return;}pick(l.id);go("records");void loadDetail(l.id);}}/>)}
      {data?.nextCursor&&<button className="button" type="button" onClick={()=>void showMore()}>Show more</button>}
    </ModuleIndex>;
  }
  return (
    <div className="stack-lg">
      {lab&&<FlowHeading title="Software licences" kicker={"Resources / "+site} action={<button className="button" type="button" onClick={()=>{pick("");go("index");setFilter({lab,q:"",status:"",soon:false,archived:false});setSearch("");}} disabled={!!open}>All licences</button>}/>}
      <header className="page-head">
        <div>
          {!lab && <h1>Licences</h1>}
          <p className="muted">Software licences held by each site, and who or what has each seat.</p>
        </div>
        {canWrite && lists && !open && (
          <button type="button" className="button primary" onClick={() => setOpen({ kind: "new" })}>
            <Icon name="plus" /> Add a licence
          </button>
        )}
      </header>
      {error && (
        <p className="notice" role="status">
          <Icon name="info" /> {error}
          <button type="button" className="button quiet" onClick={() => { void load(); if (!lists) loadLists(); }}>
            Try again
          </button>
        </p>
      )}

      <form hidden={!!selected}
        className="filters card"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          pick("");setFilter({ ...filter, q: search.trim() });
        }}
      >
        <div className="field">
          <label className="label" htmlFor="licence-search">
            Find a licence
          </label>
          <input id="licence-search" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={access && !access.finance?"Name or publisher":"Name, publisher or purchase reference"} />
        </div>
        {labs.length > 1 && (
          <div className="field">
            <label className="label" htmlFor="licence-lab">
              Site
            </label>
            <select id="licence-lab" value={filter.lab} onChange={(event) => setFilter({ ...filter, lab: event.target.value })}>
              <option value="">All sites</option>
              {labs.map((lab) => (
                <option key={lab.id} value={lab.id}>
                  {lab.code} – {lab.name}
                </option>
              ))}
            </select>
          </div>
        )}
        {lists?.lifecycle_status && (
          <div className="field">
            <label className="label" htmlFor="licence-status">
              Status
            </label>
            <select id="licence-status" value={filter.status} onChange={(event) => setFilter({ ...filter, status: event.target.value })}>
              <option value="">Any status</option>
              {lists.lifecycle_status.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        )}
        <label className="choice">
          <input type="checkbox" checked={filter.soon} onChange={(event) => setFilter({ ...filter, soon: event.target.checked })} />
          Expired or expiring within {SOON_DAYS} days
        </label>
        <label className="choice">
          <input type="checkbox" checked={filter.archived} onChange={(event) => setFilter({ ...filter, archived: event.target.checked })} />
          Show archived
        </label>
        <button type="submit" className="button">
          Search
        </button>
      </form>

      {open?.kind === "new" && lists && <LicenceForm access={access} lists={lists} labs={labs} defaultCurrency={access?.currency ?? shell.summary.settings!.defaultCurrency} onCancel={() => setOpen(null)} onStale={() => reload()} onSaved={(detail) => saved(detail, `Added ${detail.licence.ref}.`)} />}

      {data === null ? (
        <div className="skeleton" role="status" aria-busy="true" aria-label="Loading licences" />
      ) : error && data.licences.length === 0 ? null : data.licences.length === 0 ? (
        <div className="empty">
          <Icon name="stack" size={32} />
          <p>{filter.q || filter.status || filter.soon || filter.lab ? "No licence matches." : "No licences have been added yet."}</p>
        </div>
      ) : (
        <ul className="work-list" data-testid="licences">
          {data.licences.filter(l=>!selected||selected===l.id).map((licence) => {
            const detail = details[licence.id];
            const until = expiry(licence, SOON_DAYS);
            const mayGive = canWrite && !licence.archived && licence.statusKey === "lifecycle_status.active" && (licence.expiresInDays === null || licence.expiresInDays >= 0) && licence.seatsFree > 0;
            return (
              <li key={licence.id} className="card stack" data-ref={licence.ref}>
                <div className="transfer-head">
                  <span className="tag plain">{licence.ref}</span>
                  <strong>{licence.name}</strong>
                  {licence.status ? (
                    <span className="status-chip" data-tone={licence.statusKey === "lifecycle_status.active" ? "good" : "muted"}>
                      {licence.status}
                    </span>
                  ) : (
                    <span className="status-chip" data-tone="muted">
                      Status not recorded
                    </span>
                  )}
                  <span className="status-chip" data-tone={licence.seatsFree === 0 ? "warn" : "info"} data-testid="seat-count">
                    {licence.seatsUsed} of {licence.seats} {licence.seats === 1 ? "seat" : "seats"} in use
                  </span>
                  {until && (
                    <span className="status-chip" data-tone={until.tone}>
                      {until.tone !== "muted" && <Icon name="warning" size={16} />} {until.text}
                    </span>
                  )}
                  {licence.archived && (
                    <span className="status-chip" data-tone="muted">
                      Archived
                    </span>
                  )}
                </div>
                <p className="muted">
                  {licence.lab}.{licence.publisher ? ` ${licence.publisher}.` : ""}
                  {FACETS.slice(1).map(([key]) => licence.facets[key]?.[0]?.label).filter(Boolean).join(", ")}
                  {(licence.facets.program_tags ?? []).length > 0 ? `. Programme: ${licence.facets.program_tags!.map((tag) => tag.label).join(", ")}` : ""}
                  {licence.purchaseReference ? `. Purchase reference ${licence.purchaseReference}` : ""}
                  {money(licence) ? `. Cost ${money(licence)}` : ""}
                  {licence.notes ? `. ${licence.notes}` : ""}
                </p>

                {open?.id === licence.id && open.kind === "edit" && lists ? (
                  <LicenceForm access={access} lists={lists} labs={labs} defaultCurrency={access?.currency ?? shell.summary.settings!.defaultCurrency} licence={licence} onCancel={() => setOpen(null)} onStale={() => reload(licence.id)} onSaved={(saved_) => saved(saved_, `Saved ${licence.ref}.`)} />
                ) : open?.id === licence.id && open.kind === "seat" ? (
                  <SeatForm inventory={access?.inventory??true} licence={licence} onCancel={() => setOpen(null)} onStale={() => reload(licence.id)} onSaved={(saved_) => saved(saved_, `Seat given. ${saved_.licence.seatsFree} free.`)} />
                ) : (
                  <div className="actions">
                    <button type="button" className="button small" onClick={() => (detail ? setDetails(({ [licence.id]: _closed, ...rest }) => rest) : void loadDetail(licence.id))} aria-expanded={Boolean(detail)}>
                      {detail ? "Hide seats" : "Show seats"}
                    </button>
                    {canWrite && !licence.archived && (
                      <button type="button" className="button small primary" onClick={() => setOpen({ kind: "seat", id: licence.id })} disabled={!mayGive} aria-label={`Give a seat of ${licence.name}`}>
                        Give a seat
                      </button>
                    )}
                    {canWrite && lists && (
                      <button type="button" className="button small" onClick={() => setOpen({ kind: "edit", id: licence.id })} aria-label={`Edit ${licence.name}`}>
                        <Icon name="pencil" size={16} /> Edit
                      </button>
                    )}
                    {canWrite && (!access || access.reveal) && licence.hasKey && <KeyButton licence={licence} />}
                    {canWrite && <ArchiveButton licence={licence} onStale={() => reload(licence.id)} onSaved={(saved_) => saved(saved_, saved_.licence.archived ? `${licence.ref} archived.` : `${licence.ref} restored.`)} />}
                    {!lab && licence.archived && (
                      <button type="button" className="button small danger" onClick={() => setDeleting(licence)} aria-label={`Delete ${licence.name}`}>
                        <Icon name="trash" size={16} /> Delete
                      </button>
                    )}
                  </div>
                )}
                {canWrite && !licence.archived && !mayGive && open?.id !== licence.id && (
                  <p className="hint">
                    {licence.seatsFree === 0 ? "Every seat is in use." : licence.statusKey !== "lifecycle_status.active" ? "Seats can be given out only while the status is Active." : "This licence has expired."}
                  </p>
                )}

                {detail && (
                  <table className="plain-table" data-testid="seats">
                    <thead>
                      <tr>
                        <th scope="col">Seat held by</th>
                        <th scope="col">Since</th>
                        <th scope="col">Given by</th>
                        <th scope="col">Now</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.seats.length === 0 && (
                        <tr>
                          <td colSpan={4} className="muted">
                            No seat has been given out.
                          </td>
                        </tr>
                      )}
                      {detail.seats.map((seat) => (
                        <tr key={seat.id}>
                          <td data-label="Seat held by">
                            {seat.itemId ? (
                              <>
                                <span className="tag small">{seat.tag}</span> <Link href={`/inventory/${seat.itemId}`}>{seat.holder}</Link>
                              </>
                            ) : (
                              seat.holder
                            )}
                            {seat.note ? <span className="muted"> {seat.note}</span> : null}
                          </td>
                          <td data-label="Since">{formatDateTime(seat.assignedAt)}</td>
                          <td data-label="Given by">{seat.assignedBy}</td>
                          <td data-label="Now">
                            {seat.releasedAt ? (
                              <span className="muted">
                                Released {formatDateTime(seat.releasedAt)} by {seat.releasedBy}
                                {seat.releaseNote ? `. ${seat.releaseNote}` : ""}
                              </span>
                            ) : open?.kind === "release" && open.seatId === seat.id ? (
                              <ReleaseForm seat={seat} onCancel={() => setOpen(null)} onStale={() => reload(licence.id)} onSaved={(saved_) => saved(saved_, `Seat released. ${saved_.licence.seatsFree} free.`)} />
                            ) : canWrite ? (
                              <button type="button" className="button small" onClick={() => setOpen({ kind: "release", id: licence.id, seatId: seat.id })} aria-label={`Release the seat held by ${seat.holder}`}>
                                Release
                              </button>
                            ) : (
                              "In use"
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {data?.nextCursor && (
        <button type="button" className="button start" onClick={() => void showMore()}>
          Show more licences
        </button>
      )}
      {deleting && <DeleteDialog kind="licence" id={deleting.id} version={deleting.version} onClose={() => setDeleting(null)} onDeleted={() => reload()} />}
    </div>
  );
}

/** Shows the stored key after an explicit request. Every request is recorded. */
function KeyButton({ licence }: { licence: Licence }) {
  const [key, setKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (key !== null) {
    return (
      <span className="key-shown">
        <code>{key}</code>
        <button type="button" className="button small quiet" onClick={() => setKey(null)}>
          Hide key
        </button>
      </span>
    );
  }
  return (
    <>
      <button
        type="button"
        className="button small"
        aria-label={`Show key for ${licence.name}`}
        onClick={async () => {
          try {
            setKey((await post<{ key: string | null }>(`/api/licences/${licence.id}/key`, {})).key ?? "");
            setError(null);
          } catch (failure) {
            setError(failure instanceof ApiError ? failure.message : "AssetFlow did not answer.");
          }
        }}
      >
        Show key
      </button>
      {error && (
        <span className="error-text" role="alert">
          {error}
        </span>
      )}
    </>
  );
}

function ArchiveButton({ licence, onSaved, onStale }: { licence: Licence; onSaved: (detail: Detail) => void; onStale: () => void }) {
  const form = useForm(`licences:archive:${licence.id}`, null);
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.save<Detail>(licence.archived ? "licence.restore" : "licence.archive", { id: licence.id, expectedVersion: licence.version }, onSaved, onStale);
      }}
    >
      <button type="submit" className="button small quiet" disabled={form.busy} aria-label={`${licence.archived ? "Restore" : "Archive"} ${licence.name}`}>
        {licence.archived ? "Restore" : "Archive"}
      </button>
      {form.problem}
    </form>
  );
}

function LicenceForm({ access,lists, labs, licence, defaultCurrency, onCancel, onSaved, onStale }: { access?:LicenceAccess;lists: Lists; labs: { id: string; code: string; name: string }[]; licence?: Licence; defaultCurrency: string; onCancel: () => void; onSaved: (detail: Detail) => void; onStale: () => void }) {
  const first = (key: string) => licence?.facets[key]?.[0]?.id ?? "";
  const form = useForm(`licences:form:${licence?.id ?? "new"}`, {
    labId: licence?.labId ?? labs[0]?.id ?? "",
    name: licence?.name ?? "",
    publisher: licence?.publisher ?? "",
    seats: licence?.seats ?? 1,
    startDate: licence?.startDate ?? "",
    expiryDate: licence?.expiryDate ?? "",
    purchaseReference: licence?.purchaseReference ?? "",
    cost: licence?.costMinor != null ? (licence.costMinor / 100).toFixed(2) : "",
    currency: licence?.currency ?? defaultCurrency,
    notes: licence?.notes ?? "",
    // Empty means "leave the stored key as it is" when editing, and "no key" when adding.
    licenceKey: "",
    removeKey: false,
    facets: Object.fromEntries(FACETS.map(([key]) => [key, first(key)])) as Record<string, string>,
    tags: (licence?.facets.program_tags ?? []).map((tag) => tag.id),
  });
  const [issues, setIssues] = useState<{ path: string; message: string }[]>([]);
  const value = form.value;
  const set = (change: Partial<typeof value>) => form.set({ ...value, ...change });
  const errorFor = (path: string) => issues.find((issue) => issue.path === path)?.message;
  const id = `licence-${licence?.id ?? "new"}`;
  // A choice already on the licence stays selectable even if it has since been archived.
  const usable = (key: string) => (lists[key] ?? []).filter((option) => !option.archived || value.facets[key] === option.id || value.tags.includes(option.id));

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setIssues([]);
    const { facets, tags, removeKey, licenceKey, labId, ...rest } = value;
    const body = {
      ...rest,
      ...(access && !access.price ? {purchaseReference:undefined,cost:undefined,currency:undefined} : {}),
      facets: { ...Object.fromEntries(Object.entries(facets).map(([key, chosen]) => [key, chosen || null])), program_tags: tags },
      // Only send the key when it is being set or removed, so an ordinary edit never touches it.
      ...(removeKey ? { licenceKey: "" } : licenceKey.trim() ? { licenceKey } : {}),
    };
    void form.save<Detail>(licence ? "licence.update" : "licence.create", licence ? { id: licence.id, expectedVersion: licence.version, ...body } : { labId, ...body }, onSaved, onStale, (failure) => setIssues(failure.issues));
  }

  return (
    <form onSubmit={submit} className={licence ? "stack inset" : "card stack"} noValidate data-testid="licence-form">
      <h2>{licence ? `Edit ${licence.ref}` : "Add a licence"}</h2>
      <div className="form-grid">
        {!licence && (
          <div className="field">
            <label className="label" htmlFor={`${id}-lab`}>
              Site that holds it
            </label>
            <select id={`${id}-lab`} value={value.labId} onChange={(event) => set({ labId: event.target.value })}>
              {labs.map((lab) => (
                <option key={lab.id} value={lab.id}>
                  {lab.code} – {lab.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label className="label" htmlFor={`${id}-name`}>
            Name
          </label>
          <input id={`${id}-name`} type="text" value={value.name} onChange={(event) => set({ name: event.target.value })} autoComplete="off" aria-invalid={Boolean(errorFor("name")) || undefined} />
          {errorFor("name") && <span className="error-text">{errorFor("name")}</span>}
        </div>
        <div className="field">
          <label className="label" htmlFor={`${id}-publisher`}>
            Publisher (optional)
          </label>
          <input id={`${id}-publisher`} type="text" value={value.publisher} onChange={(event) => set({ publisher: event.target.value })} autoComplete="off" />
        </div>
        <div className="field">
          <label className="label" htmlFor={`${id}-seats`}>
            Seats bought
          </label>
          <Stepper id={`${id}-seats`} value={value.seats} min={1} onChange={(seats) => set({ seats })} invalid={Boolean(errorFor("seats"))} />
          {errorFor("seats") && <span className="error-text">{errorFor("seats")}</span>}
        </div>
        <div className="field">
          <label className="label" htmlFor={`${id}-start`}>
            Start date (optional)
          </label>
          <input id={`${id}-start`} type="date" value={value.startDate} onChange={(event) => set({ startDate: event.target.value })} />
        </div>
        <div className="field">
          <label className="label" htmlFor={`${id}-expiry`}>
            Expiry date (leave empty if it does not expire)
          </label>
          <input id={`${id}-expiry`} type="date" value={value.expiryDate} onChange={(event) => set({ expiryDate: event.target.value })} aria-invalid={Boolean(errorFor("expiryDate")) || undefined} />
          {errorFor("expiryDate") && <span className="error-text">{errorFor("expiryDate")}</span>}
        </div>
      </div>

      <fieldset className="field">
        <legend className="label">Classification</legend>
        <div className="form-grid">
          {FACETS.map(([key, label, hint]) => (
            <div className="field" key={key}>
              <label className="label" htmlFor={`${id}-${key}`}>
                {label}
              </label>
              <select id={`${id}-${key}`} value={value.facets[key] ?? ""} onChange={(event) => set({ facets: { ...value.facets, [key]: event.target.value } })} aria-describedby={hint ? `${id}-${key}-hint` : undefined} aria-invalid={Boolean(errorFor(key)) || undefined}>
                <option value="">{key === "lifecycle_status" ? "Choose a status" : "Not recorded"}</option>
                {usable(key).map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
              {hint && (
                <span className="hint" id={`${id}-${key}-hint`}>
                  {hint}
                </span>
              )}
              {errorFor(key) && <span className="error-text">{errorFor(key)}</span>}
            </div>
          ))}
        </div>
      </fieldset>
      <fieldset className="field">
        <legend className="label">Programme (choose any that apply)</legend>
        <div className="check-grid">
          {usable("program_tags").map((option) => (
            <label key={option.id} className="choice">
              <input type="checkbox" checked={value.tags.includes(option.id)} onChange={(event) => set({ tags: event.target.checked ? [...value.tags, option.id] : value.tags.filter((tag) => tag !== option.id) })} />
              {option.label}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="form-grid">
        {(!access || access.price) && <><div className="field">
          <label className="label" htmlFor={`${id}-po`}>
            Purchase reference (optional)
          </label>
          <input id={`${id}-po`} type="text" value={value.purchaseReference} onChange={(event) => set({ purchaseReference: event.target.value })} autoComplete="off" />
        </div>
        <div className="field">
          <label className="label" htmlFor={`${id}-cost`}>
            Cost (optional)
          </label>
          <input id={`${id}-cost`} type="text" inputMode="decimal" value={value.cost} onChange={(event) => set({ cost: event.target.value })} autoComplete="off" placeholder="1200.50" aria-invalid={Boolean(errorFor("cost")) || undefined} />
          {errorFor("cost") && <span className="error-text">{errorFor("cost")}</span>}
        </div>
        <div className="field">
          <label className="label" htmlFor={`${id}-currency`}>
            Currency
          </label>
          <input id={`${id}-currency`} type="text" value={value.currency} onChange={(event) => set({ currency: event.target.value.toUpperCase().slice(0, 3) })} autoComplete="off" aria-invalid={Boolean(errorFor("currency")) || undefined} />
          {errorFor("currency") && <span className="error-text">{errorFor("currency")}</span>}
        </div>
        </>}
        {(!access || access.reveal) && <div className="field">
          <label className="label" htmlFor={`${id}-key`}>
            {licence?.hasKey ? "Replace the stored key (optional)" : "Key or activation code (optional)"}
          </label>
          <input id={`${id}-key`} type="text" value={value.licenceKey} onChange={(event) => set({ licenceKey: event.target.value, removeKey: false })} autoComplete="off" spellCheck={false} disabled={value.removeKey} aria-describedby={`${id}-key-hint`} />
          <span className="hint" id={`${id}-key-hint`}>
            The key is not shown in lists. Each time someone asks to see it, that is recorded.
          </span>
        </div>}
      </div>
      {(!access || access.reveal) && licence?.hasKey && (
        <label className="choice">
          <input type="checkbox" checked={value.removeKey} onChange={(event) => set({ removeKey: event.target.checked, licenceKey: "" })} />
          Remove the stored key
        </label>
      )}
      <div className="field">
        <label className="label" htmlFor={`${id}-notes`}>
          Notes (optional)
        </label>
        <input id={`${id}-notes`} type="text" value={value.notes} onChange={(event) => set({ notes: event.target.value })} autoComplete="off" />
      </div>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy}>
          {form.busy ? "Saving…" : licence ? "Save licence" : "Add licence"}
        </button>
        <button
          type="button"
          className="button quiet"
          disabled={form.busy}
          onClick={() => {
            form.abandon();
            onCancel();
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

function SeatForm({ inventory,licence, onCancel, onSaved, onStale }: { inventory:boolean;licence: Licence; onCancel: () => void; onSaved: (detail: Detail) => void; onStale: () => void }) {
  const [found, setFound] = useState<ItemRow[] | null>(null);
  const [search, setSearch] = useState("");
  const form = useForm(`licences:seat:${licence.id}`, { holderKind: (inventory?"item":"person") as "item" | "person", itemId: "", itemLabel: "", holderName: "", note: "" });
  const value = form.value;
  const set = (change: Partial<typeof value>) => form.set({ ...value, ...change });
  async function find() {
    try {
      const result = await read<{ items: ItemRow[] }>(`/api/inventory?lab=${licence.labId}&q=${encodeURIComponent(search.trim())}`);
      setFound(result.items.filter((item) => item.tracking !== "stock"));
    } catch {
      setFound([]);
    }
  }
  return (
    <form
      className="stack inset"
      noValidate
      data-testid="seat-form"
      onSubmit={(event) => {
        event.preventDefault();
        void form.save<Detail>("seat.assign", { licenceId: licence.id, holderKind: value.holderKind, itemId: value.itemId, holderName: value.holderName, note: value.note }, onSaved, onStale);
      }}
    >
      <h3>
        Give a seat of {licence.name} ({licence.seatsFree} free)
      </h3>
      <fieldset className="segmented">
        <legend className="label">Who or what is the seat for?</legend>
        {(
          [
            ["item", "Equipment in this site"],
            ["person", "A person"],
          ] as const
        ).filter(([kind])=>inventory || kind==="person").map(([kind, label]) => (
          <label key={kind}>
            <input type="radio" name={`seat-kind-${licence.id}`} checked={value.holderKind === kind} onChange={() => set({ holderKind: kind })} />
            <span>{label}</span>
          </label>
        ))}
      </fieldset>
      {value.holderKind === "item" && (
        <div className="stack">
          <div className="field">
            <label className="label" htmlFor={`seat-find-${licence.id}`}>
              Find the equipment by name or tag
            </label>
            <div className="actions">
              <input id={`seat-find-${licence.id}`} type="search" value={search} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void find(); } }} />
              <button type="button" className="button" onClick={() => void find()}>
                Find
              </button>
            </div>
          </div>
          {value.itemId && <p>Chosen: {value.itemLabel}</p>}
          {found && (found.length === 0 ? (
            <p className="muted">No equipment in this site matches.</p>
          ) : (
            <ul className="chips" aria-label="Matching equipment">
              {found.slice(0, 12).map((item) => (
                <li key={item.id}>
                  <button type="button" className="chip" aria-pressed={value.itemId === item.id} onClick={() => set({ itemId: item.id, itemLabel: `${item.tag} ${item.name}` })}>
                    {item.tag} {item.name}
                  </button>
                </li>
              ))}
            </ul>
          ))}
        </div>
      )}
      {value.holderKind === "person" && (
        <div className="field">
          <label className="label" htmlFor={`seat-name-${licence.id}`}>
            Their name
          </label>
          <input id={`seat-name-${licence.id}`} type="text" value={value.holderName} onChange={(event) => set({ holderName: event.target.value })} autoComplete="off" />
        </div>
      )}
      <div className="field">
        <label className="label" htmlFor={`seat-note-${licence.id}`}>
          Note (optional)
        </label>
        <input id={`seat-note-${licence.id}`} type="text" value={value.note} onChange={(event) => set({ note: event.target.value })} autoComplete="off" />
      </div>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy}>
          {form.busy ? "Saving…" : "Give seat"}
        </button>
        <button
          type="button"
          className="button quiet"
          disabled={form.busy}
          onClick={() => {
            form.abandon();
            onCancel();
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

function ReleaseForm({ seat, onCancel, onSaved, onStale }: { seat: Seat; onCancel: () => void; onSaved: (detail: Detail) => void; onStale: () => void }) {
  const form = useForm(`licences:release:${seat.id}`, "");
  return (
    <form
      className="stack"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.save<Detail>("seat.release", { id: seat.id, note: form.value }, onSaved, onStale);
      }}
    >
      <div className="field">
        <label className="label" htmlFor={`release-${seat.id}`}>
          Why is it being released? (optional)
        </label>
        <input id={`release-${seat.id}`} type="text" value={form.value} onChange={(event) => form.set(event.target.value)} autoComplete="off" autoFocus />
      </div>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button small primary" disabled={form.busy}>
          {form.busy ? "Saving…" : "Release seat"}
        </button>
        <button
          type="button"
          className="button small quiet"
          disabled={form.busy}
          onClick={() => {
            form.abandon();
            onCancel();
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

type LicenceAccess = { manage: boolean; reveal: boolean; inventory: boolean; finance: boolean; price: boolean; currency: string; days: number };
