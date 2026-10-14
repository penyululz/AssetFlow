"use client";

import { useCallback, useEffect, useState } from "react";
import { read } from "@/lib/client/api";
import { formatDate, formatDateTime } from "@/lib/client/format";
import { saveFailureText, useKept, useSaveSettled } from "@/lib/client/save";
import type { ItemRow, Purchase } from "@/lib/client/types";
import { useShell } from "./AppShell";
import { Icon } from "./Icon";
import { Stepper } from "./ItemFields";
import { useForm } from "./useForm";

type Loaded = { purchases: Purchase[]; nextCursor: string | null; people: { id: string; name: string }[] };
type OpenForm = { kind: "new" | "decide" | "order" | "receive" | "cancel"; id?: string };
type Saved = { purchase: Purchase };

const STATUS: Record<Purchase["status"], { label: string; tone: string }> = {
  requested: { label: "Waiting for a decision", tone: "info" },
  approved: { label: "Approved, not ordered yet", tone: "warn" },
  rejected: { label: "Rejected", tone: "muted" },
  ordered: { label: "Ordered", tone: "info" },
  partly_received: { label: "Partly delivered", tone: "warn" },
  received: { label: "Delivered", tone: "good" },
  cancelled: { label: "Cancelled", tone: "muted" },
};
const money = (minor: number, currency: string | null) => `${currency} ${(minor / 100).toFixed(2)}`;
const count = (quantity: number, unit: string | null) => `${quantity}${unit ? ` ${unit}` : ""}`;

/** Procurement: what has been asked for, what was decided, what is on order and what has arrived. */
export function PurchasesScreen() {
  const shell = useShell();
  const canWrite = shell.summary.canAddItems;
  const mayDecide = shell.user.role !== "technician";
  const labs = shell.summary.labs;
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState({ lab: "", open: true });
  const openKept = useKept<OpenForm | null>(shell.user.id, "purchases:open", null);
  const open = openKept.value;
  const setOpen = (next: OpenForm | null) => (next ? openKept.set(next) : openKept.clear());
  const url = `/api/purchases?lab=${filter.lab}${filter.open ? "&open=1" : ""}`;

  const load = useCallback(async () => {
    try {
      setData(await read<Loaded>(url));
      setError(null);
    } catch (failure) {
      setError(saveFailureText(failure));
      setData((current) => current ?? { purchases: [], nextCursor: null, people: [] });
    }
  }, [url]);
  useEffect(() => void load(), [load]);
  // A save that finished after its form was closed and opened again still shows up here.
  useSaveSettled(load);
  async function showMore() {
    if (!data?.nextCursor) return;
    try {
      const next = await read<Loaded>(`${url}&after=${encodeURIComponent(data.nextCursor)}`);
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

  return (
    <div className="stack-lg">
      <header className="page-head">
        <div>
          <h1>Procurement</h1>
          <p className="muted">Requests to buy parts, supplies and equipment. Asking, deciding, ordering and receiving are recorded separately.</p>
        </div>
        {canWrite && labs.length > 0 && !open && (
          <button type="button" className="button primary" onClick={() => setOpen({ kind: "new" })}>
            <Icon name="plus" /> Ask for something to be bought
          </button>
        )}
      </header>
      {error && (
        <p className="notice" role="status">
          <Icon name="info" /> {error}
          <button type="button" className="button quiet" onClick={() => void load()}>
            Refresh
          </button>
        </p>
      )}
      <div className="filters card">
        {labs.length > 1 && (
          <div className="field">
            <label className="label" htmlFor="purchase-lab">
              Site
            </label>
            <select id="purchase-lab" value={filter.lab} onChange={(event) => setFilter({ ...filter, lab: event.target.value })}>
              <option value="">All sites</option>
              {labs.map((lab) => (
                <option key={lab.id} value={lab.id}>
                  {lab.code} – {lab.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <label className="choice">
          <input type="checkbox" checked={filter.open} onChange={(event) => setFilter({ ...filter, open: event.target.checked })} />
          Open only
        </label>
      </div>

      {open?.kind === "new" && <RequestForm labs={labs} onCancel={() => setOpen(null)} onStale={load} onSaved={(saved) => done(`Requested as ${saved.purchase.ref}.`)} />}

      {data === null ? (
        <div className="skeleton" role="status" aria-busy="true" aria-label="Loading purchase requests" />
      ) : data.purchases.length === 0 ? (
        <div className="empty">
          <Icon name="box" size={32} />
          <p>{filter.open ? "No purchase request is open." : "No purchase requests yet."}</p>
        </div>
      ) : (
        <ul className="work-list" data-testid="purchases">
          {data.purchases.map((entry) => {
            const status = STATUS[entry.status];
            const own = entry.requesterId === shell.user.id;
            const closed = entry.status === "received" || entry.status === "rejected" || entry.status === "cancelled";
            return (
              <li key={entry.id} className="card stack" data-ref={entry.ref}>
                <div className="transfer-head">
                  <span className="tag plain">{entry.ref}</span>
                  <strong>
                    {entry.description}, {count(entry.quantity, entry.unit)}
                  </strong>
                  <span className="status-chip" data-tone={status.tone}>
                    {status.label}
                  </span>
                  {entry.late && (
                    <span className="status-chip" data-tone="bad">
                      <Icon name="warning" size={16} /> Late
                    </span>
                  )}
                </div>
                <p className="muted">
                  {entry.lab}. Asked by {entry.requester}, {formatDateTime(entry.createdAt)}. Needed by: {entry.neededBy ? formatDate(entry.neededBy) : "no date given"}.
                  {entry.reason ? ` ${entry.reason}.` : ""}
                  {entry.item ? ` Deliveries are added to ${entry.item}.` : ""}
                  {entry.issueRef ? ` For ${entry.issueRef}.` : ""}
                  {entry.workOrderRef ? ` For ${entry.workOrderRef}.` : ""}
                </p>
                {entry.decidedBy && (
                  <p>
                    {entry.status === "rejected" ? "Rejected" : `Approved for ${count(entry.approvedQuantity ?? 0, entry.unit)}`} by {entry.decidedBy}, {formatDateTime(entry.decidedAt!)}.{entry.decisionNote ? ` ${entry.decisionNote}` : ""}
                  </p>
                )}
                {entry.supplier && (
                  <p>
                    Ordered from {entry.supplier}
                    {entry.orderReference ? `, reference ${entry.orderReference}` : ""}
                    {entry.unitCostMinor !== null ? `, ${money(entry.unitCostMinor, entry.currency)} each` : ""}. Expected: {entry.expectedDate ? formatDate(entry.expectedDate) : "no date given"}. Looked after by {entry.owner ?? "nobody yet"}.
                  </p>
                )}
                {entry.receipts.length > 0 && (
                  <ul className="resolution-list" aria-label={`Deliveries on ${entry.ref}`}>
                    {entry.receipts.map((receipt, index) => (
                      <li key={index}>
                        <strong>{count(receipt.quantity, entry.unit)} delivered</strong>{" "}
                        <span className="muted">
                          {receipt.receivedBy}, {formatDateTime(receipt.receivedAt)}. {receipt.addedToStock ? "Added to stock." : "Not added to any stock record."} {receipt.note}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {entry.approvedQuantity !== null && !closed && entry.status !== "approved" && (
                  <p data-testid="outstanding">
                    {entry.receivedQuantity} of {count(entry.approvedQuantity, entry.unit)} delivered; {entry.outstanding} still to come.
                  </p>
                )}
                {entry.closeNote && <p className="muted">Cancelled: {entry.closeNote}</p>}

                {open?.id === entry.id && open.kind === "decide" ? (
                  <DecideForm entry={entry} onCancel={() => setOpen(null)} onStale={load} onSaved={(saved) => done(saved.purchase.status === "rejected" ? `${entry.ref} rejected.` : `${entry.ref} approved.`)} />
                ) : open?.id === entry.id && open.kind === "order" ? (
                  <OrderForm entry={entry} people={data.people} onCancel={() => setOpen(null)} onStale={load} onSaved={() => done(`${entry.ref} recorded as ordered.`)} />
                ) : open?.id === entry.id && open.kind === "receive" ? (
                  <ReceiveForm entry={entry} onCancel={() => setOpen(null)} onStale={load} onSaved={(saved) => done(saved.purchase.status === "received" ? `${entry.ref}: everything delivered.` : `${entry.ref}: ${saved.purchase.outstanding} still to come.`)} />
                ) : open?.id === entry.id && open.kind === "cancel" ? (
                  <CancelForm entry={entry} onCancel={() => setOpen(null)} onStale={load} onSaved={() => done(`${entry.ref} cancelled.`)} />
                ) : (
                  !closed && (
                    <div className="actions">
                      {entry.status === "requested" && mayDecide && (!own || shell.user.localWorkspace) && (
                        <button type="button" className="button small primary" onClick={() => setOpen({ kind: "decide", id: entry.id })} aria-label={`Decide ${entry.ref}`}>
                          Approve or reject
                        </button>
                      )}
                      {entry.status === "approved" && canWrite && (
                        <button type="button" className="button small primary" onClick={() => setOpen({ kind: "order", id: entry.id })} aria-label={`Record the order for ${entry.ref}`}>
                          Record the order
                        </button>
                      )}
                      {(entry.status === "ordered" || entry.status === "partly_received") && canWrite && (
                        <button type="button" className="button small primary" onClick={() => setOpen({ kind: "receive", id: entry.id })} aria-label={`Record a delivery for ${entry.ref}`}>
                          Record a delivery
                        </button>
                      )}
                      {(own || canWrite) && (
                        <button type="button" className="button small quiet" onClick={() => setOpen({ kind: "cancel", id: entry.id })} aria-label={`Cancel ${entry.ref}`}>
                          Cancel request
                        </button>
                      )}
                    </div>
                  )
                )}
                {entry.status === "requested" && mayDecide && own && !shell.user.localWorkspace && <p className="hint">You made this request, so someone else must decide it.</p>}
              </li>
            );
          })}
        </ul>
      )}
      {data?.nextCursor && (
        <button type="button" className="button start" onClick={() => void showMore()}>
          Show more
        </button>
      )}
    </div>
  );
}

function RequestForm({ labs, onCancel, onSaved, onStale }: { labs: { id: string; code: string; name: string }[]; onCancel: () => void; onSaved: (saved: Saved) => void; onStale: () => void }) {
  const form = useForm("purchases:new", { labId: labs[0]?.id ?? "", description: "", quantity: 1, unit: "", itemId: "", reason: "", neededBy: "" });
  const value = form.value;
  const set = (change: Partial<typeof value>) => form.set({ ...value, ...change });
  const [supplies, setSupplies] = useState<ItemRow[]>([]);
  const [issues, setIssues] = useState<{ path: string; message: string }[]>([]);
  useEffect(() => {
    if (!value.labId) return;
    read<{ items: ItemRow[] }>(`/api/inventory?lab=${value.labId}&kind=supply&sort=name`)
      .then((result) => setSupplies(result.items))
      .catch(() => setSupplies([]));
  }, [value.labId]);
  const errorFor = (path: string) => issues.find((issue) => issue.path === path)?.message;
  return (
    <form
      className="card stack"
      noValidate
      data-testid="purchase-form"
      onSubmit={(event) => {
        event.preventDefault();
        setIssues([]);
        void form.save<Saved>("purchase.request", { ...value, itemId: value.itemId || null }, onSaved, onStale, (failure) => setIssues(failure.issues));
      }}
    >
      <h2>Ask for something to be bought</h2>
      <div className="form-grid">
        {labs.length > 1 && (
          <div className="field">
            <label className="label" htmlFor="purchase-new-lab">
              For which site
            </label>
            <select id="purchase-new-lab" value={value.labId} onChange={(event) => set({ labId: event.target.value, itemId: "" })}>
              {labs.map((lab) => (
                <option key={lab.id} value={lab.id}>
                  {lab.code} – {lab.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label className="label" htmlFor="purchase-what">
            What is needed
          </label>
          <input id="purchase-what" type="text" value={value.description} onChange={(event) => set({ description: event.target.value })} autoComplete="off" aria-invalid={Boolean(errorFor("description")) || undefined} />
          {errorFor("description") && <span className="error-text">{errorFor("description")}</span>}
        </div>
        <div className="field">
          <label className="label" htmlFor="purchase-quantity">
            How many
          </label>
          <Stepper id="purchase-quantity" value={value.quantity} min={1} onChange={(quantity) => set({ quantity })} />
        </div>
        <div className="field">
          <label className="label" htmlFor="purchase-unit">
            Counted in (optional)
          </label>
          <input id="purchase-unit" type="text" value={value.unit} onChange={(event) => set({ unit: event.target.value })} autoComplete="off" placeholder="boxes, reels, pieces" />
        </div>
        {supplies.length > 0 && (
          <div className="field">
            <label className="label" htmlFor="purchase-supply">
              Is it more of a supply already recorded?
            </label>
            <select id="purchase-supply" value={value.itemId} onChange={(event) => set({ itemId: event.target.value })} aria-describedby="purchase-supply-hint">
              <option value="">No, or not sure</option>
              {supplies.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.tag} {item.name}
                </option>
              ))}
            </select>
            <span className="hint" id="purchase-supply-hint">
              If you choose one, each delivery is added to its stock when it is recorded.
            </span>
          </div>
        )}
        <div className="field">
          <label className="label" htmlFor="purchase-needed">
            Needed by (optional)
          </label>
          <input id="purchase-needed" type="date" value={value.neededBy} onChange={(event) => set({ neededBy: event.target.value })} />
        </div>
      </div>
      <div className="field">
        <label className="label" htmlFor="purchase-reason">
          What it is for (optional)
        </label>
        <input id="purchase-reason" type="text" value={value.reason} onChange={(event) => set({ reason: event.target.value })} autoComplete="off" />
      </div>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy}>
          {form.busy ? "Saving…" : "Send request"}
        </button>
        <button type="button" className="button quiet" disabled={form.busy} onClick={() => { form.abandon(); onCancel(); }}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function DecideForm({ entry, onCancel, onSaved, onStale }: { entry: Purchase; onCancel: () => void; onSaved: (saved: Saved) => void; onStale: () => void }) {
  const form = useForm(`purchases:decide:${entry.id}`, { decision: "approved" as "approved" | "rejected", approvedQuantity: entry.quantity, note: "" });
  const value = form.value;
  const set = (change: Partial<typeof value>) => form.set({ ...value, ...change });
  const id = `decide-${entry.id}`;
  return (
    <form
      className="stack inset"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.save<Saved>("purchase.decide", { id: entry.id, expectedVersion: entry.version, decision: value.decision, approvedQuantity: value.decision === "approved" ? value.approvedQuantity : null, note: value.note }, onSaved, onStale);
      }}
    >
      <fieldset className="segmented">
        <legend className="label">Decision on {entry.ref}</legend>
        {(["approved", "rejected"] as const).map((decision) => (
          <label key={decision}>
            <input type="radio" name={id} checked={value.decision === decision} onChange={() => set({ decision })} />
            <span>{decision === "approved" ? "Approve" : "Reject"}</span>
          </label>
        ))}
      </fieldset>
      {value.decision === "approved" && entry.quantity > 1 && (
        <div className="field">
          <label className="label" htmlFor={`${id}-quantity`}>
            How many are approved, of {entry.quantity} asked for
          </label>
          <Stepper id={`${id}-quantity`} value={value.approvedQuantity} min={1} onChange={(quantity) => set({ approvedQuantity: Math.min(quantity, entry.quantity) })} />
        </div>
      )}
      <div className="field">
        <label className="label" htmlFor={`${id}-note`}>
          {value.decision === "rejected" ? "Why is it rejected?" : value.approvedQuantity < entry.quantity ? "Why fewer than asked for?" : "Note (optional)"}
        </label>
        <input id={`${id}-note`} type="text" value={value.note} onChange={(event) => set({ note: event.target.value })} autoComplete="off" />
      </div>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy}>
          {form.busy ? "Saving…" : value.decision === "approved" ? "Approve" : "Reject"}
        </button>
        <button type="button" className="button quiet" disabled={form.busy} onClick={() => { form.abandon(); onCancel(); }}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function OrderForm({ entry, people, onCancel, onSaved, onStale }: { entry: Purchase; people: { id: string; name: string }[]; onCancel: () => void; onSaved: (saved: Saved) => void; onStale: () => void }) {
  const shell = useShell();
  const form = useForm(`purchases:order:${entry.id}`, { supplier: "", orderReference: "", expectedDate: "", unitCost: "", currency: shell.summary.settings.defaultCurrency, ownerId: "" });
  const value = form.value;
  const set = (change: Partial<typeof value>) => form.set({ ...value, ...change });
  const id = `order-${entry.id}`;
  return (
    <form
      className="stack inset"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.save<Saved>("purchase.order", { id: entry.id, expectedVersion: entry.version, ...value, ownerId: value.ownerId || null }, onSaved, onStale);
      }}
    >
      <h3>Record the order for {entry.ref}</h3>
      <div className="form-grid">
        <div className="field">
          <label className="label" htmlFor={`${id}-supplier`}>
            Ordered from
          </label>
          <input id={`${id}-supplier`} type="text" value={value.supplier} onChange={(event) => set({ supplier: event.target.value })} autoComplete="off" />
        </div>
        <div className="field">
          <label className="label" htmlFor={`${id}-ref`}>
            Order reference (optional)
          </label>
          <input id={`${id}-ref`} type="text" value={value.orderReference} onChange={(event) => set({ orderReference: event.target.value })} autoComplete="off" />
        </div>
        <div className="field">
          <label className="label" htmlFor={`${id}-expected`}>
            Expected on (optional)
          </label>
          <input id={`${id}-expected`} type="date" value={value.expectedDate} onChange={(event) => set({ expectedDate: event.target.value })} />
        </div>
        <div className="field">
          <label className="label" htmlFor={`${id}-cost`}>
            Price of one (optional)
          </label>
          <input id={`${id}-cost`} type="text" inputMode="decimal" value={value.unitCost} onChange={(event) => set({ unitCost: event.target.value })} autoComplete="off" placeholder="45.90" />
        </div>
        <div className="field">
          <label className="label" htmlFor={`${id}-currency`}>
            Currency
          </label>
          <input id={`${id}-currency`} type="text" value={value.currency} onChange={(event) => set({ currency: event.target.value.toUpperCase().slice(0, 3) })} autoComplete="off" />
        </div>
        <div className="field">
          <label className="label" htmlFor={`${id}-owner`}>
            Who is looking after the order
          </label>
          <select id={`${id}-owner`} value={value.ownerId} onChange={(event) => set({ ownerId: event.target.value })}>
            <option value="">Me</option>
            {people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy}>
          {form.busy ? "Saving…" : "Record order"}
        </button>
        <button type="button" className="button quiet" disabled={form.busy} onClick={() => { form.abandon(); onCancel(); }}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function ReceiveForm({ entry, onCancel, onSaved, onStale }: { entry: Purchase; onCancel: () => void; onSaved: (saved: Saved) => void; onStale: () => void }) {
  const form = useForm(`purchases:receive:${entry.id}`, { quantity: entry.outstanding, note: "" });
  const quantity = Math.min(form.value.quantity, Math.max(1, entry.outstanding));
  const id = `receive-${entry.id}`;
  return (
    <form
      className="stack inset"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.save<Saved>("purchase.receive", { id: entry.id, expectedVersion: entry.version, quantity, note: form.value.note }, onSaved, onStale);
      }}
    >
      <h3>Record a delivery for {entry.ref}</h3>
      <div className="field">
        <label className="label" htmlFor={`${id}-quantity`}>
          How many arrived, of {entry.outstanding} still to come
        </label>
        <Stepper id={`${id}-quantity`} value={quantity} min={1} onChange={(next) => form.set({ ...form.value, quantity: Math.min(next, entry.outstanding) })} />
      </div>
      <div className="field">
        <label className="label" htmlFor={`${id}-note`}>
          Note (optional)
        </label>
        <input id={`${id}-note`} type="text" value={form.value.note} onChange={(event) => form.set({ ...form.value, note: event.target.value })} autoComplete="off" aria-describedby={`${id}-hint`} />
        <span className="hint" id={`${id}-hint`}>
          {entry.item ? `This adds ${quantity} to the stock of ${entry.item}.` : "This request names no supply, so nothing is added to stock. Add new equipment under Inventory."} Recording a delivery does not finish a repair or resolve an issue.
        </span>
      </div>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy}>
          {form.busy ? "Saving…" : "Record delivery"}
        </button>
        <button type="button" className="button quiet" disabled={form.busy} onClick={() => { form.abandon(); onCancel(); }}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function CancelForm({ entry, onCancel, onSaved, onStale }: { entry: Purchase; onCancel: () => void; onSaved: (saved: Saved) => void; onStale: () => void }) {
  const form = useForm(`purchases:cancel:${entry.id}`, "");
  return (
    <form
      className="stack inset"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.save<Saved>("purchase.cancel", { id: entry.id, expectedVersion: entry.version, note: form.value }, onSaved, onStale);
      }}
    >
      <div className="field">
        <label className="label" htmlFor={`cancel-${entry.id}`}>
          Why is {entry.ref} being cancelled?
        </label>
        <input id={`cancel-${entry.id}`} type="text" value={form.value} onChange={(event) => form.set(event.target.value)} autoComplete="off" autoFocus aria-describedby={`cancel-${entry.id}-hint`} />
        <span className="hint" id={`cancel-${entry.id}-hint`}>
          What has already been delivered stays recorded as delivered.
        </span>
      </div>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy}>
          {form.busy ? "Saving…" : "Cancel the request"}
        </button>
        <button type="button" className="button quiet" disabled={form.busy} onClick={() => { form.abandon(); onCancel(); }}>
          Cancel
        </button>
      </div>
    </form>
  );
}
