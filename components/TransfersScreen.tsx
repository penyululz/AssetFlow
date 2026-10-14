"use client";

import { useSaveSettled } from "@/lib/client/save";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, newRequestId, read, write, type Issue } from "@/lib/client/api";
import { formatDateTime } from "@/lib/client/format";
import { useEscape } from "@/lib/client/useEscape";
import type { InventoryPage, ItemRow, LabRef, TransferOrder } from "@/lib/client/types";
import { useShell } from "./AppShell";
import { Icon, type IconName } from "./Icon";
import { Stepper } from "./ItemFields";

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
  returned_to_sender: { choice: "Returned to the sending site", done: "returned to the sending site", help: "They are physically back. They go back on the sending site's records." },
  never_dispatched: { choice: "Never left the sending site", done: "never dispatched", help: "They were never sent. This corrects the dispatch; it is not a return." },
  reported_lost: { choice: "Report as lost", done: "reported lost", help: "Records the report. The units stay held until an administrator decides." },
  written_off: { choice: "Write off as a confirmed loss", done: "written off as lost", help: "Removes the units from the organisation's records for good. Administrators only." },
};

export function TransfersScreen() {
  const shell = useShell();
  const myLabs = new Set(shell.summary.labs.map((lab) => lab.id));
  const canWrite = shell.summary.canAddItems;
  const [orders, setOrders] = useState<TransferOrder[] | null>(null);
  const [destinations, setDestinations] = useState<LabRef[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Every transfer with something outstanding is always loaded. Finished ones come 50 at a time; this is where the next 50 start.
  const [older, setOlder] = useState<number | null>(null);
  async function showOlder() {
    if (!older) return;
    try {
      const result = await read<{ transfers: TransferOrder[]; nextCursor: number | null }>(`/api/transfers?before=${older}`);
      setOrders((current) => [...(current ?? []), ...result.transfers.filter((order) => !(current ?? []).some((shown) => shown.id === order.id))]);
      setOlder(result.nextCursor);
    } catch (error) {
      setLoadError(failureText(error));
    }
  }
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<{ id: string; mode: "receive" | "close" | "cancel" | "resolve" } | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await read<{ transfers: TransferOrder[]; nextCursor: number | null; destinations: LabRef[] }>("/api/transfers");
      setOrders(result.transfers);
      setOlder(result.nextCursor);
      setDestinations(result.destinations);
      setLoadError(null);
    } catch (error) {
      setLoadError(failureText(error));
      setOrders((current) => current ?? []);
    }
  }, []);
  useEffect(() => void load(), [load]);
  // A save that finished after its form was closed and opened again still shows up here.
  useSaveSettled(load);
  useEffect(() => shell.onChanges(() => void load()), [shell, load]);

  const apply = (order: TransferOrder) => {
    setOrders((current) => {
      const list = current ?? [];
      return list.some((entry) => entry.id === order.id) ? list.map((entry) => (entry.id === order.id ? order : entry)) : [order, ...list];
    });
    setOpen(null);
  };

  return (
    <div className="stack-lg">
      <header className="page-head">
        <div>
          <h1>Transfers</h1>
          <p className="muted">Send items to another site. They count for the destination only once someone there receives them.</p>
        </div>
        <button type="button" className="button primary" onClick={() => setCreating(true)} disabled={!canWrite}>
          <Icon name="plus" /> New transfer
        </button>
      </header>

      {loadError && (
        <p className="notice" role="status">
          <Icon name="info" /> {loadError}
          <button type="button" className="button quiet" onClick={() => void load()}>
            Refresh
          </button>
        </p>
      )}

      {orders === null ? (
        <div className="skeleton" role="status" aria-busy="true" aria-label="Loading transfers" />
      ) : orders.length === 0 ? (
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
          {orders.map((order) => {
            const status = STATUS[order.status];
            const closed = order.status === "closed_unresolved";
            const isOpen = order.status === "in_transit" || order.status === "partially_received" || closed;
            const unresolvedTotal = order.lines.reduce((sum, line) => sum + line.unresolved, 0);
            const canReceive = isOpen && canWrite && (shell.user.role === "administrator" || myLabs.has(order.toLab.id));
            const canFinish = isOpen && canWrite && (shell.user.role === "administrator" || myLabs.has(order.fromLab.id));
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
                <table className="plain-table">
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
                    <ReceiveForm order={order} onDone={apply} onCancel={() => setOpen(null)} onStale={load} />
                  ) : open.mode === "resolve" ? (
                    <ResolveForm order={order} canReturn={canFinish} onDone={apply} onCancel={() => setOpen(null)} onStale={load} />
                  ) : (
                    <FinishForm order={order} mode={open.mode} onDone={apply} onCancel={() => setOpen(null)} onStale={load} />
                  )
                ) : (
                  (canReceive || canFinish) && (
                    <div className="actions">
                      {canReceive && (
                        <button type="button" className="button primary small" onClick={() => setOpen({ id: order.id, mode: "receive" })} aria-label={`Receive ${order.ref}`}>
                          <Icon name="check" size={16} /> {closed ? "Receive a late arrival" : "Receive"}
                        </button>
                      )}
                      {(canFinish || canReceive) && unresolvedTotal > 0 && (
                        <button type="button" className="button small" onClick={() => setOpen({ id: order.id, mode: "resolve" })} aria-label={`Record what happened to missing units on ${order.ref}`}>
                          Record what happened
                        </button>
                      )}
                      {canFinish && (order.status === "partially_received" || order.status === "in_transit") && (
                        <button type="button" className="button small" onClick={() => setOpen({ id: order.id, mode: "close" })} aria-label={`Close ${order.ref}`}>
                          Close transfer
                        </button>
                      )}
                      {canFinish && order.status === "in_transit" && (
                        <button type="button" className="button small" onClick={() => setOpen({ id: order.id, mode: "cancel" })} aria-label={`Cancel ${order.ref}`}>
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

      {creating && (
        <NewTransferPanel
          destinations={destinations}
          onClose={() => setCreating(false)}
          onSent={(order) => {
            apply(order);
            setCreating(false);
            shell.toast({ message: `Sent ${order.ref} to ${order.toLab.name}. It is in transit until someone there receives it.` });
          }}
        />
      )}
    </div>
  );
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

function ResolveForm({ order, canReturn, onDone, onCancel, onStale }: { order: TransferOrder; canReturn: boolean; onDone: (order: TransferOrder) => void; onCancel: () => void; onStale: () => void }) {
  const shell = useShell();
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
  // Only the choices this person is allowed to record are offered: returns need rights on the sending lab,
  // a write-off needs an administrator, and either lab may report a loss.
  const kinds = (Object.keys(RESOLUTION_LABEL) as (keyof typeof RESOLUTION_LABEL)[]).filter((entry) =>
    entry === "written_off" ? shell.user.role === "administrator" : entry === "reported_lost" ? true : canReturn,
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
  const shell = useShell();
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
