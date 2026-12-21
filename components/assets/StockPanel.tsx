"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ApiError, newRequestId, write } from "@/lib/client/api";
import { useEscape } from "@/lib/client/useEscape";
import type { ItemRow } from "@/lib/client/types";
import { useShell, useManagement } from "../shell/AppShell";
import { Icon } from "../ui/Icon";
import { Stepper } from "./ItemFields";

type Mode = "receive" | "use" | "adjust" | "dispose";
const MODES: { mode: Mode; label: string; verb: string }[] = [
  { mode: "receive", label: "Receive stock", verb: "Receive" },
  { mode: "use", label: "Use stock", verb: "Use" },
  { mode: "adjust", label: "Correct the count", verb: "Save count" },
  { mode: "dispose", label: "Dispose of stock", verb: "Dispose" },
];

/** Receive, use or recount a supply. The balance after saving is shown before anything is saved. */
export function StockPanel<T extends Pick<ItemRow,"id"|"tag"|"name"|"quantity"|"stockUnit"|"version">>({ item, initialMode, onClose, onSaved }: { item: T; initialMode: Mode; onClose: () => void; onSaved: (item: T) => void }) {
  const shell = useManagement();
  const uid = useId();
  const [mode, setMode] = useState<Mode>(initialMode);
  const [quantity, setQuantity] = useState(initialMode === "adjust" ? item.quantity : 1);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; path?: string } | null>(null);
  const requestId = useRef(newRequestId());
  const unit = item.stockUnit ?? "units";
  useEscape(onClose);

  useEffect(() => {
    setQuantity(mode === "adjust" ? item.quantity : 1);
    setError(null);
    requestId.current = newRequestId();
  }, [mode, item.quantity]);

  // Opening the panel puts the keyboard in it, so typing and Escape work straight away.
  useEffect(() => {
    const input = document.getElementById(`${uid}-quantity`) as HTMLInputElement | null;
    input?.focus();
    input?.select();
  }, [uid]);

  const after = mode === "receive" ? item.quantity + quantity : mode === "adjust" ? quantity : item.quantity - quantity;
  const overdraw = (mode === "use" || mode === "dispose") && after < 0;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || overdraw) return;
    setBusy(true);
    setError(null);
    try {
      const payload = mode === "adjust" ? { itemId: item.id, countedQuantity: quantity, note } : { itemId: item.id, quantity, note };
      const result = await write<{ item: T }>(`stock.${mode}`, {...payload,expectedVersion:item.version}, requestId.current);
      requestId.current = newRequestId();
      onSaved(result.item);
      shell.toast({ message: `${item.name}: balance is now ${result.item.quantity} ${unit}.` });
      onClose();
    } catch (failure) {
      if (failure instanceof ApiError) setError({ message: failure.issues[0]?.message ?? failure.message, path: failure.issues[0]?.path });
      else setError({ message: "AssetFlow did not answer. Nothing was lost. Try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="panel" role="dialog" aria-labelledby={`${uid}-title`}>
      <header className="panel-head">
        <h2 id={`${uid}-title`}>Stock</h2>
        <button type="button" className="button quiet icon-button" onClick={onClose} aria-label="Close Stock">
          <Icon name="close" />
        </button>
      </header>
      <form onSubmit={submit} className="panel-form" noValidate>
        <div className="panel-body stack">
          <p className="edit-identity">
            <span className="tag">{item.tag}</span>
            <strong>{item.name}</strong>
          </p>
          <fieldset className="segmented">
            <legend className="label">What are you recording?</legend>
            {MODES.map((entry) => (
              <label key={entry.mode}>
                <input type="radio" name="mode" checked={mode === entry.mode} onChange={() => setMode(entry.mode)} />
                <span>{entry.label}</span>
              </label>
            ))}
          </fieldset>
          <div className="field">
            <label className="label" htmlFor={`${uid}-quantity`}>
              {mode === "adjust" ? `Counted quantity (${unit})` : `Quantity (${unit})`}
            </label>
            <Stepper id={`${uid}-quantity`} value={quantity} min={mode === "adjust" ? 0 : 1} onChange={setQuantity} describedBy={`${uid}-preview`} invalid={overdraw || error?.path === "quantity"} />
          </div>
          <p className={overdraw ? "balance-preview bad" : "balance-preview"} id={`${uid}-preview`} role="status" data-testid="balance-preview">
            {overdraw ? (
              <>
                <Icon name="warning" /> Only {item.quantity} {unit} are in stock. You cannot {mode === "dispose" ? "dispose of" : "use"} {quantity}.
              </>
            ) : (
              <>
                Balance <strong>{item.quantity}</strong> → <strong>{after}</strong> {unit} after {mode === "receive" ? "receiving" : mode === "use" ? "use" : mode === "dispose" ? "disposal" : "the correction"}
              </>
            )}
          </p>
          <div className="field">
            <label className="label" htmlFor={`${uid}-note`}>
              {mode === "adjust" || mode === "dispose" ? "Reason" : "Note (optional)"}
            </label>
            <input id={`${uid}-note`} type="text" value={note} onChange={(event) => setNote(event.target.value)} autoComplete="off" aria-invalid={error?.path === "note"} aria-describedby={`${uid}-note-hint`} />
            <span className="hint" id={`${uid}-note-hint`}>
              {mode === "receive" ? "For example the delivery note number." : mode === "use" ? "For example the class or job it was used for." : mode === "dispose" ? "Why it is leaving for good, for example Expired or Damaged." : "Why the count changed, for example Stock count 08-Oct."}
            </span>
          </div>
          {error && (
            <p className="error-summary" role="alert" data-testid="stock-error">
              <Icon name="warning" /> {error.message}
            </p>
          )}
        </div>
        <footer className="panel-foot">
          <button type="submit" className="button primary" disabled={busy || overdraw}>
            {busy ? "Saving…" : MODES.find((entry) => entry.mode === mode)!.verb}
          </button>
          <button type="button" className="button quiet" onClick={onClose}>
            Cancel
          </button>
        </footer>
      </form>
    </aside>
  );
}

/** Dialog for moving an item to another lab. */
export function TransferDialog({ item, onClose, onSaved }: { item: ItemRow; onClose: () => void; onSaved: (item: ItemRow) => void }) {
  const shell = useShell();
  const ref = useRef<HTMLDialogElement>(null);
  const [toLabId, setToLabId] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(newRequestId());
  const others = shell.summary.labs.filter((lab) => lab.id !== item.labId);

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await write<{ item: ItemRow }>("item.transfer", { id: item.id, expectedVersion: item.version, toLabId, note }, requestId.current);
      onSaved(result.item);
      shell.toast({ message: `Moved ${item.name} ${item.tag} to ${result.item.labName}. Its tag stays the same.` });
      onClose();
    } catch (failure) {
      setError(
        failure instanceof ApiError
          ? failure.code === "VERSION_CONFLICT"
            ? "Someone else changed this item. Close this, check the latest details, then try again."
            : (failure.issues[0]?.message ?? failure.message)
          : "AssetFlow did not answer. Nothing was moved. Try again.",
      );
      setBusy(false);
    }
  }

  return (
    <dialog ref={ref} className="dialog" aria-labelledby="transfer-title" onClose={onClose}>
      <form onSubmit={submit} className="stack" noValidate>
        <h2 id="transfer-title">Move to another site</h2>
        <p>
          <span className="tag small">{item.tag}</span> {item.name}, now in {item.labCode} – {item.labName}
        </p>
        {others.length === 0 ? (
          <p className="notice plain">There is no other site you can move it to.</p>
        ) : (
          <>
            <div className="field">
              <label className="label" htmlFor="transfer-lab">
                Move to
              </label>
              <select id="transfer-lab" value={toLabId} onChange={(event) => setToLabId(event.target.value)} aria-invalid={Boolean(error)} aria-describedby={error ? "transfer-error" : undefined}>
                <option value="">Choose a site</option>
                {others.map((lab) => (
                  <option key={lab.id} value={lab.id}>
                    {lab.code} – {lab.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="transfer-note">
                Reason (optional)
              </label>
              <input id="transfer-note" type="text" value={note} onChange={(event) => setNote(event.target.value)} autoComplete="off" />
            </div>
          </>
        )}
        {error && (
          <p className="error-text" id="transfer-error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button type="submit" className="button primary" disabled={busy || others.length === 0}>
            {busy ? "Moving…" : "Move item"}
          </button>
          <button type="button" className="button quiet" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}