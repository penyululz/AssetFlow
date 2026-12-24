"use client";

import {AssetFinance} from "./AssetFinance";
import { useKept, useSaveSettled } from "@/lib/client/save";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { DeleteDialog } from "../ui/DeleteDialog";
import { useCallback, useEffect, useState } from "react";
import { ApiError, newRequestId, read, write } from "@/lib/client/api";
import { formatDate, formatDateTime } from "@/lib/client/format";
import type { ItemDetail } from "@/lib/client/types";
import type { Movement } from "@/lib/server/assets/stock";
import { ActionsScreen } from "../maintenance/ActionsScreen";
import { AssessmentsPanel } from "../maintenance/AssessmentsPanel";
import { CheckoutsScreen } from "../loans/CheckoutsScreen";
import { PartsPanel } from "./PartsPanel";
import { PrintLabelsPanel } from "./PrintLabelsPanel";
import { PlaceControl } from "../sites/PlacesScreen";
import { useShell } from "../shell/AppShell";
import { Icon } from "../ui/Icon";
import { ItemAcquisition } from "./AcquisitionFields";
import { ItemEditPanel } from "./ItemEditPanel";
import { ItemFilesTab, attachmentLabel } from "./ItemFilesTab";
import { ItemPersonPanel } from "./ItemPersonPanel";
import { SPEC_FIELDS } from "./ItemFields";
import { activityLabel } from "@/lib/domain/activity";
import { AvailabilityChip, KIND_LABEL, quantityText } from "./InventoryScreen";
import { deriveAvailability } from "@/lib/domain/availability";
import { conditionBands } from "@/lib/domain/condition";

export const MOVEMENT_LABEL: Record<string, string> = {
  opening: "Opening quantity",
  receive: "Received",
  use: "Used",
  adjust: "Count corrected",
  dispose: "Disposed of",
  transfer_out: "Sent on a transfer",
  transfer_in: "Received from a transfer",
};

type Tab = "finance" | "details" | "files" | "history" | "stock" | "work" | "assess" | "custody";

/** The line shown for a history entry. Attachment entries name the file, looked up among the item's attachments (removed ones too). */
export function historyLine(entry: ItemDetail["history"][number], attachments: ItemDetail["attachments"]): { text: string; note: string | null } {
  const detail = entry.detail ?? {};
  const file = attachments.find((attachment) => attachment.id === detail.attachmentId);
  const name = file?.name ?? "a file";
  const text = (value: unknown) => (typeof value === "string" && value ? value : null);
  switch (entry.action) {
    case "item.person":
      return { text: `Person in charge changed from ${text(detail.fromName) ?? "no one"} to ${text(detail.toName) ?? "no one"}.`, note: text(detail.note) };
    case "item.attachment.add": {
      const kind = text(detail.kind) as ItemDetail["attachments"][number]["kind"] | null;
      const label = kind ? attachmentLabel(kind, (text(detail.documentType) as ItemDetail["attachments"][number]["documentType"]) ?? null) : "file";
      return { text: `Added ${label}: ${name}.`, note: null };
    }
    case "item.attachment.main":
      return { text: `Made ${name} the main photo.`, note: null };
    case "item.attachment.remove":
      return { text: `Removed ${name}: ${text(detail.reason) ?? "no reason recorded"}.`, note: null };
    case "item.verified":
      return { text: text(detail.ref) ? `Verified in audit ${text(detail.ref)}.` : "Verified in an audit.", note: null };
    default:
      return { text: activityLabel(entry.action), note: null };
  }
}

export function ItemDetailScreen({ id }: { id: string }) {
  const shell = useShell();
  const { summary } = shell;
  const router = useRouter();
  const [retiring, setRetiring] = useState(false);
  // An old label was scanned: Inventory passes the scanned former tag along.
  const [scanned, setScanned] = useState<string | null>(null);
  useEffect(() => setScanned(new URLSearchParams(window.location.search).get("scanned")), [id]);
  // The confirmation for deleting an archived item.
  const [deleting, setDeleting] = useState(false);
  const [item, setItem] = useState<ItemDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [printing, setPrinting] = useState(false);
  // The chosen tab survives a reload, so a form open on it (and an upload under way) is still there.
  const tabKept = useKept<Tab>(shell.user.id, `item:tab:${id}`, "details");
  const tab = tabKept.value;
  const setTab = tabKept.set;
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get("tab");
    if (wanted === "work" || wanted === "assess" || wanted === "custody") setTab(wanted);
  }, []);
  const [movements, setMovements] = useState<Movement[] | null>(null);
  const [movementsError, setMovementsError] = useState(false);
  useEffect(() => {
    if (tab !== "stock") return;
    read<{ movements: Movement[] }>(`/api/items/${id}/movements`)
      .then((result) => setMovements(result.movements))
      .catch(() => {
        setMovements([]);
        setMovementsError(true);
      });
  }, [tab, id]);

  const load = useCallback(async () => {
    try {
      setItem(await read<ItemDetail>(`/api/items/${id}?removed=1`));
      setError(null);
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "AssetFlow did not answer.");
    }
  }, [id]);
  useEffect(() => void load(), [load]);
  // A save that finished after its form was closed and opened again still shows up here.
  useSaveSettled(load);
  // Someone else assessed this item, changed its work or handed it out: what is shown here follows.
  useEffect(() => shell.onChanges((page) => (page.reload || page.changes.some((change) => change.entity === "item" && change.entityId === id)) && void load()), [shell, load, id]);

  if (error && !item) {
    return (
      <div className="stack-lg">
        <p className="notice">
          <Icon name="info" /> {error}
          <button type="button" className="button quiet" onClick={() => void load()}>
            Try again
          </button>
        </p>
        <Link href="/inventory">Back to Assets</Link>
      </div>
    );
  }
  if (!item) return <div className="skeleton" role="status" aria-busy="true" aria-label="Loading item" />;

  const person = item.person ? `${item.person.name}${item.person.active ? "" : " (inactive)"}` : "No one in charge";
  const groups: { key: string; title: string; rows: [string, string | null][] }[] = [
    {
      key: "identity",
      title: "Identity",
      rows: [
        ["Asset number", item.assetNumber],
        ["Kind", KIND_LABEL[item.kind]],
        ["Product classification", item.productType ? [item.productGroup, item.productCategory, item.productType].filter(Boolean).join(" › ") : null],
        ["Quantity", quantityText(item)],
        ["Brand", item.brand],
        ["Model", item.model],
        ["Serial number", item.serial],
        ["In service since", item.inLabSince ? formatDate(item.inLabSince) : null],
      ],
    },
    {
      key: "where",
      title: "Where and who",
      rows: [
        ["Site", `${item.labCode} – ${item.labName}`],
        ["Place", item.place?.path ?? null],
        ["Location", item.location],
        ...(item.tracking === "stock" ? [] : ([["Person in charge", person]] as [string, string | null][])),
        ["Last verified", item.lastVerifiedAt ? `${formatDate(item.lastVerifiedAt)}${item.lastVerifiedRef ? ` (${item.lastVerifiedRef})` : ""}` : "Never verified"],
      ],
    },
    { key: "purchase", title: "Purchase", rows: [["Purchase date", item.purchaseDate ? formatDate(item.purchaseDate) : null]] },
  ];
  const more: [string, string | null][] = [
    ["IP address", item.ipAddress],
    ["AnyDesk ID", item.anydeskId],
    ["Used for", item.teachingUse],
    ["Main role", item.coreRole],
  ];
  const specs = SPEC_FIELDS.filter(([key]) => item.specs?.[key]);
  const canWrite = summary.canAddItems && !item.archived && item.lifecycle === "active";
  // Only what is known is laid out. What is still empty is named once, at the end.
  const missing = [...groups.flatMap((group) => group.rows), ...more, ["Notes", item.notes] as [string, string | null]].filter(([, value]) => !value).map(([label]) => label);
  const order: Tab[] = item.tracking === "stock" ? ["details", "files", "stock", "history"] : ["details", "files", "assess", "work", "custody", "finance", "history"];

  return (
    <div className="stack-lg">
      <nav aria-label="Breadcrumb">
        <Link href="/inventory" className="back-link">
          <Icon name="back" size={16} /> Assets
        </Link>
      </nav>
      <header className="page-head">
        <div className="item-title">
          {item.mainPhotoFileId && (
            // eslint-disable-next-line @next/next/no-img-element
            <img className="item-photo" src={`/api/files/${item.mainPhotoFileId}?view=1`} alt={`Photo of ${item.name}`} />
          )}
          <span className="tag large">{item.tag}</span>
          {item.assetNumber && <span className="muted">Asset no. {item.assetNumber}</span>}
          <h1>{item.name}</h1>
          {item.archived && (
            <span className="chip-status">
              <Icon name="archive" size={16} /> Archived
            </span>
          )}
        </div>
        <div className="actions">
        {item.archived && (
          <button type="button" className="button danger" onClick={() => setDeleting(true)}>
            <Icon name="trash" /> Delete
          </button>
        )}
        {!item.archived && (
          <button type="button" className="button" onClick={() => setPrinting(!printing)} aria-expanded={printing}>
            <Icon name="printer" /> Print label
          </button>
        )}
        {summary.canAddItems && !item.archived && (
          <>
            <button type="button" className="button" onClick={() => setEditing(true)}>
              <Icon name="pencil" /> Edit
            </button>
            {item.lifecycle === "active" ? (
              <button type="button" className="button" onClick={() => setRetiring(!retiring)} aria-expanded={retiring} disabled={item.inTransit}>
                Retire or dispose
              </button>
            ) : (
              <button type="button" className="button" onClick={() => setRetiring(!retiring)} aria-expanded={retiring}>
                Bring back into use
              </button>
            )}
          </>
        )}
        </div>
      </header>

      {scanned && scanned.toLowerCase() !== item.tag.toLowerCase() && (
        <p className="notice plain" role="status" data-testid="former-tag-note">
          <Icon name="info" /> {scanned} is a former tag of {item.tag}.
        </p>
      )}
      {item.lifecycle !== "active" && (
        <p className="notice plain" data-testid="lifecycle-note">
          <Icon name="info" /> {item.lifecycle === "retired" ? "Retired" : item.lifecycle === "lost" ? "Lost" : "Disposed of"}
          {item.retireReason ? `: ${item.retireReason}` : ""}. The record, its tag and its history are kept.
        </p>
      )}
      {item.inTransit && (
        <p className="notice plain">
          <Icon name="move" /> In transit on a transfer. It stays on this site's records until the other site receives it.
        </p>
      )}
      {printing && !item.archived && <PrintLabelsPanel id="item-label" title="Print label" source={{ item: item.id }} count={1} onClose={() => setPrinting(false)} />}
      {deleting && (
        <DeleteDialog kind="item" id={item.id} version={item.version} onClose={() => setDeleting(false)} onDeleted={() => router.push("/inventory?archived=1")} />
      )}
      {retiring && (
        <RetireForm
          item={item}
          onDone={() => {
            setRetiring(false);
            void load();
          }}
        />
      )}

      {item.tracking !== "stock" && (
        <>
          <p className="availability-line" data-testid="item-availability">
            <AvailabilityChip item={item} />
            <span className="muted">
              {deriveAvailability({ lifecycle: item.lifecycle, inTransit: item.inTransit, quantity: item.quantity, activeWork: item.activeWork, checkedOut: item.checkedOut, inStorage: item.place?.storage, matchesPool: item.condition?.matchesPool, groups: item.condition?.groups ?? null, source: item.condition ? `${item.condition.label} on ${formatDate(item.condition.at)}` : undefined }).reason}
            </span>
          </p>
          <p className="muted" data-testid="item-condition">
            {item.condition ? `Condition: ${conditionBands(item.condition.groups, item.quantity)} (${item.condition.label}, ${formatDate(item.condition.at)}).` : "Nobody has checked its condition yet."}
          </p>
        </>
      )}

      <div className="tabs" role="tablist" aria-label="Item sections">
        {([["details", "Details"], ...(item.tracking === "stock" ? ([["files", "Photos and documents"], ["stock", "Stock movements"]] as const) : ([["files", "Photos and documents"], ["assess", "Condition"], ["work", "Issues and repairs"], ["custody", "Loans"],["finance","Finance"]] as const)), ["history", `History (${item.history.length})`]] as const).map(([key, label]) => (
          <button key={key} type="button" role="tab" id={`tab-${key}`} aria-selected={tab === key} aria-controls={`panel-${key}`} tabIndex={tab === key ? 0 : -1} onClick={() => setTab(key)} onKeyDown={(event) => { if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return; const next = order[(order.indexOf(key) + (event.key === "ArrowRight" ? 1 : order.length - 1)) % order.length]!; setTab(next); document.getElementById(`tab-${next}`)?.focus(); }}>
            {label}
          </button>
        ))}
      </div>

      <div>
        <section className="card" aria-labelledby="facts-title" role="tabpanel" id="panel-details" hidden={tab !== "details"}>
          <h2 id="facts-title">Details</h2>
          {groups.filter((group) => group.rows.some(([, value]) => value) || group.key === "purchase" && item.tracking !== "stock").map((group) => (
            <div key={group.key}>
              <h3>{group.title}</h3>
              <dl className="facts" data-testid={`facts-${group.key}`}>
                {group.rows.filter(([, value]) => value).map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    {label === "Last verified" ? (
                      <dd className={item.lastVerifiedAt ? undefined : "muted"} data-testid="last-verified">
                        {item.lastVerifiedAt && item.lastVerifiedAuditId ? <Link href={`/audits/${item.lastVerifiedAuditId}`}>{value}</Link> : value}
                      </dd>
                    ) : (
                      <dd className={label === "Person in charge" && !item.person ? "muted" : undefined}>{value}</dd>
                    )}
                  </div>
                ))}
              </dl>
              {group.key === "purchase" && item.tracking !== "stock" && (
                <ItemAcquisition item={item} canWrite={canWrite && !item.inTransit} onChanged={load} />
              )}
            </div>
          ))}
          {(more.some(([, value]) => value) || specs.length > 0 || item.customValues.length > 0) && <h3>More details</h3>}
          <dl className="facts" data-testid="facts-specs">
            {more.filter(([, value]) => value).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
            {specs.map(([key, label]) => (
              <div key={key}>
                <dt>{label}</dt>
                <dd>{item.specs![key]}</dd>
              </div>
            ))}
          </dl>
          {item.customValues.length > 0 && (
            <dl className="facts" data-testid="custom-values">
              {item.customValues.map((entry) => (
                <div key={entry.id}>
                  <dt>{entry.label}</dt>
                  <dd>{entry.kind === "yes_no" ? (entry.value === "yes" ? "Yes" : "No") : entry.kind === "date" ? formatDate(entry.value) : entry.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {item.notes && (
            <>
              <h3>Notes</h3>
              <p data-testid="facts-notes" className="as-written">{item.notes}</p>
            </>
          )}
          {missing.length > 0 && (
            <p className="muted" data-testid="facts-missing">
              Not filled in yet: {missing.join(", ")}.
            </p>
          )}
        </section>

        <ItemFilesTab item={{ id: item.id, name: item.name, lifecycle: item.lifecycle }} attachments={item.attachments} canWrite={summary.canAddItems && !item.archived} hidden={tab !== "files"} onChanged={load} />
        <section className="card" aria-labelledby="stock-title" role="tabpanel" id="panel-stock" hidden={tab !== "stock"}>
          <h2 id="stock-title">Stock movements</h2>
          {movements === null ? (
            <div className="skeleton" role="status" aria-busy="true" aria-label="Loading movements" />
          ) : movementsError ? (
            <p className="notice" role="status">
              <Icon name="info" /> The movements could not be loaded. This does not mean there are none.
              <button
                type="button"
                className="button quiet"
                onClick={() => {
                  setMovementsError(false);
                  setMovements(null);
                  setTab("details");
                  setTimeout(() => setTab("stock"), 0);
                }}
              >
                Try again
              </button>
            </p>
          ) : (
            <table className="plain-table" data-testid="movements">
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Who</th>
                  <th scope="col">What</th>
                  <th scope="col" className="num">Change</th>
                  <th scope="col" className="num">Balance</th>
                  <th scope="col">Note</th>
                </tr>
              </thead>
              <tbody>
                {movements.map((move) => (
                  <tr key={move.id}>
                    <td data-label="When">{formatDateTime(move.at)}</td>
                    <td data-label="Who">{move.actor}</td>
                    <td data-label="What">{MOVEMENT_LABEL[move.kind] ?? move.kind}</td>
                    <td data-label="Change" className="num">{move.delta > 0 ? `+${move.delta}` : move.delta}</td>
                    <td data-label="Balance" className="num">{move.balanceAfter}</td>
                    <td data-label="Note">{move.note ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>        {item.tracking !== "stock" && (
          <section role="tabpanel" id="panel-assess" aria-labelledby="tab-assess" hidden={tab !== "assess"}>
            {tab === "assess" && (
              <AssessmentsPanel
                item={{ id: item.id, name: item.name, tag: item.tag, quantity: item.quantity, tracking: item.tracking }}
                canWrite={summary.canAddItems && !item.archived && item.lifecycle === "active"}
                onCreateWork={() => setTab("work")}
                onChanged={load}
              />
            )}
          </section>
        )}
        {item.tracking !== "stock" && (
          <section role="tabpanel" id="panel-custody" aria-labelledby="tab-custody" hidden={tab !== "custody"}>
            {tab === "custody" && <CheckoutsScreen item={{ id: item.id, name: item.name, tag: item.tag, quantity: item.quantity }} canHandOut={!item.archived && item.lifecycle === "active" && !item.inTransit} capacity={{ quantity: item.quantity, checkedOut: item.checkedOut, individual: item.tracking === "individual", activeWork: item.activeWork, current: item.condition }} onChanged={load} />}
          </section>
        )}
        {item.tracking !== "stock" && (
          <section role="tabpanel" id="panel-work" aria-labelledby="tab-work" hidden={tab !== "work"}>
            {tab === "work" && <ActionsScreen item={{ id: item.id, name: item.name, tag: item.tag, quantity: item.quantity }} onChanged={load} />}
          </section>
        )}
        {item.tracking!=="stock" && <section role="tabpanel" aria-labelledby="tab-finance" id="panel-finance" hidden={tab!=="finance"}>
          {tab==="finance" && <AssetFinance id={item.id} active={!item.archived && item.lifecycle==="active" && !item.inTransit}/>}
        </section>}
        <section className="card" aria-labelledby="history-title" role="tabpanel" id="panel-history" hidden={tab !== "history"}>
          <h2 id="history-title">History</h2>
          <ol className="timeline">
            {item.history.map((entry, index) => (
              <li key={index}>
                <strong>{historyLine(entry, item.attachments).text}</strong>
                {historyLine(entry, item.attachments).note && <span className="muted">{historyLine(entry, item.attachments).note}</span>}
                <span className="muted">
                  {entry.actor}, {formatDateTime(entry.at)}
                </span>
              </li>
            ))}
          </ol>
        </section>
      </div>

      {tab === "details" && canWrite && (
        <details className="card"><summary>Change where it is kept</summary><PlaceControl key={`${item.id}:${item.version}`} item={{ id: item.id, labId: item.labId, version: item.version, place: item.place, wholeSite: item.wholeSite }} canWrite={canWrite} onChanged={load} /></details>
      )}
      {tab === "details" && canWrite && item.tracking !== "stock" && (
        <details className="card"><summary>Change who is in charge</summary><ItemPersonPanel key={`${item.id}:${item.version}:person`} item={{ id: item.id, version: item.version, person: item.person }} canWrite={canWrite} onChanged={load} /></details>
      )}
      {tab === "details" && item.tracking !== "stock" && (
        <PartsPanel item={{ id: item.id, name: item.name, tag: item.tag, labId: item.labId, version: item.version, tracking: item.tracking }} canWrite={summary.canAddItems && !item.archived && item.lifecycle === "active"} onChanged={load} />
      )}

      {editing && <ItemEditPanel itemId={item.id} onClose={() => setEditing(false)} onSaved={() => void load()} />}
    </div>
  );
}

function RetireForm({ item, onDone }: { item: ItemDetail; onDone: () => void }) {
  const shell = useShell();
  const restoring = item.lifecycle !== "active";
  const [lifecycle, setLifecycle] = useState<"retired" | "disposed">("retired");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await write("item.retire", { id: item.id, lifecycle: restoring ? "active" : lifecycle, reason }, newRequestId());
      shell.toast({ message: restoring ? `${item.name} ${item.tag} is back in use.` : `${item.name} ${item.tag} is now ${lifecycle === "retired" ? "retired" : "disposed of"}.` });
      onDone();
    } catch (failure) {
      setError(failure instanceof ApiError ? (failure.issues[0]?.message ?? failure.message) : "AssetFlow did not answer. Nothing was changed.");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="card stack" noValidate>
      <h2>{restoring ? "Bring back into use" : "Retire or dispose"}</h2>
      {!restoring && (
        <fieldset className="segmented">
          <legend className="label">What happened to it?</legend>
          <label>
            <input type="radio" name="lifecycle" checked={lifecycle === "retired"} onChange={() => setLifecycle("retired")} />
            <span>Retired: kept but no longer used</span>
          </label>
          <label>
            <input type="radio" name="lifecycle" checked={lifecycle === "disposed"} onChange={() => setLifecycle("disposed")} />
            <span>Disposed of: no longer here</span>
          </label>
        </fieldset>
      )}
      <div className="field">
        <label className="label" htmlFor="retire-reason">
          Reason
        </label>
        <input id="retire-reason" type="text" value={reason} onChange={(event) => setReason(event.target.value)} autoComplete="off" aria-invalid={Boolean(error)} aria-describedby="retire-note" />
        <span id="retire-note" className={error ? "field-error" : "hint"}>
          {error ?? (restoring ? "For example Retired by mistake." : "For example Beyond repair, or Sent for e-waste. This is not for records made by mistake: archive those instead.")}
        </span>
      </div>
      <div className="actions">
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? "Saving…" : restoring ? "Bring back into use" : "Save"}
        </button>
      </div>
    </form>
  );
}

import { type Asset } from "./InventoryScreen";
import type { Timeline } from "@/lib/server/assets/asset-history";

import { Button as ProfileButton, Card as ProfileCard, Problem as ProfileProblem } from "../ui/WorkspaceUI";

export function AssetTimeline({ id }: {id:string}) {
  const [data, set] = useState<Timeline>();
  const [error, fail] = useState("");
  const [busy, loading] = useState(false);
  const load = useCallback((before?:string) => {
    loading(true);
    read<Timeline>("/api/items/" + id + "/history" + (before ? "?before=" + before : ""))
      .then(next => set(old => before && old ? { ...next, events:[...old.events, ...next.events] } : next))
      .catch(() => fail("History unavailable.")).finally(() => loading(false));
  }, [id]);
  useEffect(() => load(), [load]);
  return <ProfileCard title="Asset history">
    <ProfileProblem message={error} />
    {data?.events.map((event,i) => <div key={i} className="ws-entry af-event">
      <time dateTime={event.at} title={formatDateTime(event.at)}>{formatDate(event.at)}</time>
      <span><strong>{activityLabel(event.action)}</strong>
        {event.outcome && " · " + event.outcome.replaceAll("_"," ")}<small>{event.actor} · {formatDateTime(event.at).slice(-5)}</small></span>
    </div>)}
    {busy && <p role="status">Loading history…</p>}
    {data && !data.events.length && <p>No events to show.</p>}
    {data?.next && <ProfileButton disabled={busy} onClick={() => load(data.next!)}>Earlier events</ProfileButton>}
  </ProfileCard>;
}
