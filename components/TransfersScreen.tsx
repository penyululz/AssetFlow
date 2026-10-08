"use client";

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
    : "Can't reach the LabReport host. Nothing was changed. Try again.";

const STATUS: Record<TransferOrder["status"], { label: string; icon: IconName; tone: string }> = {
  in_transit: { label: "In transit", icon: "move", tone: "info" },
  partially_received: { label: "Partly received", icon: "clock", tone: "warn" },
  received: { label: "Received", icon: "check", tone: "good" },
  cancelled: { label: "Cancelled", icon: "close", tone: "muted" },
};

const amount = (quantity: number, unit: string | null) => (unit ? `${quantity} ${unit}` : String(quantity));

export function TransfersScreen() {
  const shell = useShell();
  const myLabs = new Set(shell.summary.labs.map((lab) => lab.id));
  const canWrite = shell.summary.canAddItems;
  const [orders, setOrders] = useState<TransferOrder[] | null>(null);
  const [destinations, setDestinations] = useState<LabRef[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<{ id: string; mode: "receive" | "close" | "cancel" } | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await read<{ transfers: TransferOrder[]; destinations: LabRef[] }>("/api/transfers");
      setOrders(result.transfers);
      setDestinations(result.destinations);
      setLoadError(null);
    } catch (error) {
      setLoadError(failureText(error));
      setOrders((current) => current ?? []);
    }
  }, []);
  useEffect(() => void load(), [load]);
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
          <p className="muted">Send items to another lab. They count for the destination only once someone there receives them.</p>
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
        <div className="skeleton" aria-busy="true" aria-label="Loading transfers" />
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
            const isOpen = order.status === "in_transit" || order.status === "partially_received";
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
                  {order.discrepancy && (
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
                      <th scope="col" className="num">Still on the way</th>
                      <th scope="col" className="num">Not delivered</th>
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
                        <td data-label="Still on the way" className="num">{line.outstanding}</td>
                        <td data-label="Not delivered" className="num">{line.returnedQuantity}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {open?.id === order.id ? (
                  open.mode === "receive" ? (
                    <ReceiveForm order={order} onDone={apply} onCancel={() => setOpen(null)} onStale={load} />
                  ) : (
                    <FinishForm order={order} mode={open.mode} onDone={apply} onCancel={() => setOpen(null)} onStale={load} />
                  )
                ) : (
                  (canReceive || canFinish) && (
                    <div className="actions">
                      {canReceive && (
                        <button type="button" className="button primary small" onClick={() => setOpen({ id: order.id, mode: "receive" })} aria-label={`Receive ${order.ref}`}>
                          <Icon name="check" size={16} /> Receive
                        </button>
                      )}
                      {canFinish && order.status === "partially_received" && (
                        <button type="button" className="button small" onClick={() => setOpen({ id: order.id, mode: "close" })} aria-label={`Close ${order.ref} and report what did not arrive`}>
                          Close with discrepancy
                        </button>
                      )}
                      {canFinish && order.status === "in_transit" && (
                        <button type="button" className="button small" onClick={() => setOpen({ id: order.id, mode: "cancel" })} aria-label={`Cancel ${order.ref}`}>
                          Cancel transfer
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
  const pending = order.lines.filter((line) => line.outstanding > 0);
  const [arrived, setArrived] = useState<Record<string, number>>(() => Object.fromEntries(pending.map((line) => [line.id, line.outstanding])));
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
      requestId.current = newRequestId();
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="stack inset" noValidate>
      <h3>What arrived?</h3>
      {pending.map((line) =>
        line.tracking === "stock" ? (
          <div className="field" key={line.id}>
            <label className="label" htmlFor={`arrived-${line.id}`}>
              {line.name} ({line.stockUnit}), up to {line.outstanding}
            </label>
            <Stepper id={`arrived-${line.id}`} value={arrived[line.id] ?? 0} min={0} onChange={(value) => setArrived({ ...arrived, [line.id]: Math.min(value, line.outstanding) })} />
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
      requestId.current = newRequestId();
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="stack inset" noValidate>
      <h3>{mode === "close" ? "Close with a discrepancy" : "Cancel this transfer"}</h3>
      <p className="muted">
        {mode === "close"
          ? "Whatever has not arrived goes back on the sending lab's records so it can be followed up. Nothing is written off."
          : "Everything on it goes back to the sending lab's records."}
      </p>
      <div className="field">
        <label className="label" htmlFor={id}>
          {mode === "close" ? "What did not arrive, and why if known" : "Reason"}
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
      const lines = picked.map((entry) => ({ itemId: entry.item.id, quantity: entry.item.tracking === "stock" ? entry.quantity : undefined }));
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
                <option value="">Choose a lab</option>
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
                <option value="">Choose a lab</option>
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
                    {entry.item.tracking === "stock" ? (
                      <span className="picked-qty">
                        <label className="visually-hidden" htmlFor={`send-${entry.item.id}`}>
                          How many {entry.item.stockUnit} of {entry.item.name} to send, up to {entry.item.quantity}
                        </label>
                        <Stepper
                          id={`send-${entry.item.id}`}
                          value={entry.quantity}
                          min={1}
                          onChange={(value) => setPicked(picked.map((row, i) => (i === index ? { ...row, quantity: Math.min(value, entry.item.quantity) } : row)))}
                        />
                        <span className="muted">of {entry.item.quantity} {entry.item.stockUnit}</span>
                      </span>
                    ) : (
                      <span className="muted">{entry.item.tracking === "group" ? `group of ${entry.item.quantity}` : "1 asset"}</span>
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
                Find items in the sending lab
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
                      onClick={() => setPicked([...picked, { item, quantity: 1 }])}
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
