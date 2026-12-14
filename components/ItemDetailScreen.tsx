"use client";

import { useSaveSettled } from "@/lib/client/save";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { DeleteDialog } from "./DeleteDialog";
import { useCallback, useEffect, useState } from "react";
import { ApiError, newRequestId, read, write } from "@/lib/client/api";
import { formatDate, formatDateTime } from "@/lib/client/format";
import type { ItemDetail, TicketOptions } from "@/lib/client/types";
import { NewTicketPanel } from "./TicketsScreen";
import type { Movement } from "@/lib/server/stock";
import { ActionsScreen } from "./ActionsScreen";
import { AssessmentsPanel } from "./AssessmentsPanel";
import { CheckoutsScreen } from "./CheckoutsScreen";
import { PartsPanel } from "./PartsPanel";
import { PlaceControl } from "./PlacesScreen";
import { useShell } from "./AppShell";
import { Icon } from "./Icon";
import { ItemEditPanel } from "./ItemEditPanel";
import { SPEC_FIELDS } from "./ItemFields";
import { AvailabilityChip, KIND_LABEL, quantityText } from "./InventoryScreen";
import { deriveAvailability } from "@/lib/domain/availability";

const MOVEMENT_LABEL: Record<string, string> = {
  opening: "Opening quantity",
  receive: "Received",
  use: "Used",
  adjust: "Count corrected",
  dispose: "Disposed of",
  transfer_out: "Sent on a transfer",
  transfer_in: "Received from a transfer",
};

const HISTORY_LABEL: Record<string, string> = {
  "item.create": "Added",
  "item.update": "Details changed",
  "item.archive": "Archived",
  "item.restore": "Restored",
  "item.retire": "Lifecycle changed",
  "item.splitOut": "Units sent on a transfer",
  "item.splitIn": "Units added from a transfer",
  "item.splitCreate": "Created from part of another group",
  "item.writeOff": "Written off as lost",
  "stock.dispose": "Stock disposed of",
  "stock.transfer_out": "Stock sent on a transfer",
  "stock.transfer_in": "Stock received from a transfer",
  "item.transfer": "Moved to this site",
  "item.transferOut": "Moved to another site",
  "stock.receive": "Stock received",
  "stock.use": "Stock used",
  "stock.adjust": "Count corrected",
};

export function ItemDetailScreen({ id }: { id: string }) {
  const shell = useShell();
  const { summary } = shell;
  const router = useRouter();
  const [retiring, setRetiring] = useState(false);
  // The confirmation for deleting an archived item (administrators only).
  const [deleting, setDeleting] = useState(false);
  const [item, setItem] = useState<ItemDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [ticketing, setTicketing] = useState(false);
  const [ticketOptions, setTicketOptions] = useState<TicketOptions | null>(null);
  useEffect(() => {
    if (!ticketing || ticketOptions) return;
    read<TicketOptions>("/api/tickets/options", { timeoutMs: 8_000 }).then(setTicketOptions).catch(() => undefined);
  }, [ticketing, ticketOptions]);
  const [tab, setTab] = useState<"details" | "history" | "stock" | "work" | "assess" | "custody">("details");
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
      setItem(await read<ItemDetail>(`/api/items/${id}`));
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
        <Link href="/inventory">Back to Inventory</Link>
      </div>
    );
  }
  if (!item) return <div className="skeleton" role="status" aria-busy="true" aria-label="Loading item" />;

  const facts: [string, string | null][] = [
    ["Site", `${item.labCode} – ${item.labName}`],
    ["Kind", KIND_LABEL[item.kind]],
    ["Product classification", item.productType ? [item.productGroup, item.productCategory, item.productType].filter(Boolean).join(" › ") : null],
    ["Quantity", quantityText(item)],
    ["Location", item.location],
    ["Model", item.model],
    ["Serial number", item.serial],
    ["Purchase date", item.purchaseDate ? formatDate(item.purchaseDate) : null],
    ["IP address", item.ipAddress],
    ["AnyDesk ID", item.anydeskId],
    ["Teaching use", item.teachingUse],
    ["Core-system role", item.coreRole],
    ["Notes", item.notes],
  ];
  const specs = SPEC_FIELDS.filter(([key]) => item.specs?.[key]);

  return (
    <div className="stack-lg">
      <nav aria-label="Breadcrumb">
        <Link href="/inventory" className="back-link">
          <Icon name="back" size={16} /> Inventory
        </Link>
      </nav>
      <header className="page-head">
        <div className="item-title">
          <span className="tag large">{item.tag}</span>
          <h1>{item.name}</h1>
          {item.archived && (
            <span className="chip-status">
              <Icon name="archive" size={16} /> Archived
            </span>
          )}
        </div>
        <div className="actions">
          {/* A ticket about this asset: the conversation and the triage. It changes nothing on the asset itself. */}
          <button type="button" className="button" onClick={() => setTicketing(true)} aria-expanded={ticketing} data-testid="asset-new-ticket">
            <Icon name="ticket" /> New ticket
          </button>
          <Link className="button quiet" href={`/tickets?view=all&item=${item.id}`}>
            Tickets about this asset
          </Link>
        {item.archived && shell.user.role === "administrator" && (
          <button type="button" className="button danger" onClick={() => setDeleting(true)}>
            <Icon name="trash" /> Delete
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
              shell.user.role === "administrator" && (
                <button type="button" className="button" onClick={() => setRetiring(!retiring)} aria-expanded={retiring}>
                  Bring back into use
                </button>
              )
            )}
          </>
        )}
        </div>
      </header>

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
        <p className="availability-line" data-testid="item-availability">
          <AvailabilityChip item={item} />
          <span className="muted">
            {deriveAvailability({ lifecycle: item.lifecycle, inTransit: item.inTransit, quantity: item.quantity, activeWork: item.activeWork, checkedOut: item.checkedOut, inStorage: item.place?.storage, matchesPool: item.assessment?.matchesPool, groups: item.assessment?.groups ?? null }).reason}
            {item.assessment ? ` Assessed ${formatDate(item.assessment.assessedAt)}.` : ""}
          </span>
        </p>
      )}

      <div className="tabs" role="tablist" aria-label="Item sections">
        {([["details", "Details"], ...(item.tracking === "stock" ? ([["stock", "Stock movements"]] as const) : ([["assess", "Assessments"], ["work", "Issues and work"], ["custody", "Custody"]] as const)), ["history", `History (${item.history.length})`]] as const).map(([key, label]) => (
          <button key={key} type="button" role="tab" id={`tab-${key}`} aria-selected={tab === key} aria-controls={`panel-${key}`} tabIndex={tab === key ? 0 : -1} onClick={() => setTab(key)} onKeyDown={(event) => { if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return; const order: ("details" | "history" | "stock" | "work" | "assess" | "custody")[] = item.tracking === "stock" ? ["details", "stock", "history"] : ["details", "assess", "work", "custody", "history"]; const next = order[(order.indexOf(key) + (event.key === "ArrowRight" ? 1 : order.length - 1)) % order.length]!; setTab(next); document.getElementById(`tab-${next}`)?.focus(); }}>
            {label}
          </button>
        ))}
      </div>

      <div>
        <section className="card" aria-labelledby="facts-title" role="tabpanel" id="panel-details" hidden={tab !== "details"}>
          <h2 id="facts-title">Details</h2>
          <dl className="facts">
            {facts.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd className={value ? undefined : "muted"}>{value ?? "Not recorded"}</dd>
              </div>
            ))}
          </dl>
          {specs.length > 0 && (
            <>
              <h3>Computer specifications</h3>
              <dl className="facts">
                {specs.map(([key, label]) => (
                  <div key={key}>
                    <dt>{label}</dt>
                    <dd>{item.specs![key]}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
          {item.customValues.length > 0 && (
            <>
              <h3>More about this kind of item</h3>
              <dl className="facts" data-testid="custom-values">
                {item.customValues.map((entry) => (
                  <div key={entry.id}>
                    <dt>{entry.label}</dt>
                    <dd>{entry.kind === "yes_no" ? (entry.value === "yes" ? "Yes" : "No") : entry.kind === "date" ? formatDate(entry.value) : entry.value}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
        </section>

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
            {tab === "custody" && <CheckoutsScreen item={{ id: item.id, name: item.name, tag: item.tag, quantity: item.quantity }} canHandOut={!item.archived && item.lifecycle === "active" && !item.inTransit} onChanged={load} />}
          </section>
        )}
        {item.tracking !== "stock" && (
          <section role="tabpanel" id="panel-work" aria-labelledby="tab-work" hidden={tab !== "work"}>
            {tab === "work" && <ActionsScreen item={{ id: item.id, name: item.name, tag: item.tag, quantity: item.quantity }} onChanged={load} />}
          </section>
        )}
        <section className="card" aria-labelledby="history-title" role="tabpanel" id="panel-history" hidden={tab !== "history"}>
          <h2 id="history-title">History</h2>
          <ol className="timeline">
            {item.history.map((entry, index) => (
              <li key={index}>
                <strong>{HISTORY_LABEL[entry.action] ?? entry.action}</strong>
                <span className="muted">
                  {entry.actor}, {formatDateTime(entry.at)}
                </span>
              </li>
            ))}
          </ol>
        </section>
      </div>

      {tab === "details" && (
        <PlaceControl key={`${item.id}:${item.version}`} item={{ id: item.id, labId: item.labId, version: item.version, place: item.place, wholeSite: item.wholeSite }} canWrite={summary.canAddItems && !item.archived && item.lifecycle === "active"} onChanged={load} />
      )}
      {tab === "details" && item.tracking !== "stock" && (
        <PartsPanel item={{ id: item.id, name: item.name, tag: item.tag, labId: item.labId, version: item.version, tracking: item.tracking }} canWrite={summary.canAddItems && !item.archived && item.lifecycle === "active"} onChanged={load} />
      )}

      {editing && <ItemEditPanel itemId={item.id} onClose={() => setEditing(false)} onSaved={() => void load()} />}
      {ticketing && (
        <NewTicketPanel
          options={ticketOptions}
          asset={{ id: item.id, label: `${item.tag} ${item.name}, ${item.labCode} – ${item.labName}` }}
          onClose={() => setTicketing(false)}
          onSaved={(ticket) => {
            setTicketing(false);
            shell.toast({ message: `Submitted ${ticket.ref} about ${item.tag}.`, actionLabel: "Open", onAction: () => window.location.assign(`/tickets/${ticket.id}`) });
          }}
        />
      )}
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
