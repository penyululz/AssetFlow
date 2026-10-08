"use client";

import { useEffect, useState } from "react";
import { ApiError, newRequestId, read, write } from "@/lib/client/api";
import type { ItemRow } from "@/lib/client/types";
import { useShell } from "./AppShell";
import { Icon } from "./Icon";
import { useForm } from "./useForm";

type Result = { tag: string; name: string; ok: boolean; message: string };

/**
 * Actions on the rows ticked in a list. The scope is always exactly the ticked rows, shown by count and
 * never "everything that matches the filters". Each record is handled on its own and reported on its own,
 * so one refusal does not hide the others' success.
 */
export function BulkBar({ items, labs, onClear, onDone, merge }: { items: ItemRow[]; labs: { id: string; code: string; name: string }[]; onClear: () => void; onDone: () => void; merge: (item: ItemRow) => void }) {
  const shell = useShell();
  const [mode, setMode] = useState<"idle" | "archive" | "send" | "assess">("idle");
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Result[] | null>(null);
  const fromLabs = [...new Set(items.map((item) => item.labId))];
  const sendable = items.filter((item) => item.tracking !== "stock" && !item.archived && item.lifecycle === "active" && !item.inTransit);
  const count = `${items.length} ${items.length === 1 ? "item" : "items"}`;

  async function archiveAll() {
    setBusy(true);
    const done: Result[] = [];
    // One record at a time, each with its own request, so each outcome is known and reported.
    for (const item of items) {
      try {
        const result = await write<{ item: ItemRow }>("item.archive", { id: item.id }, newRequestId());
        merge(result.item);
        done.push({ tag: item.tag, name: item.name, ok: true, message: "Archived" });
      } catch (failure) {
        done.push({ tag: item.tag, name: item.name, ok: false, message: failure instanceof ApiError ? failure.message : "Could not confirm whether this was archived. Check it before trying again." });
      }
    }
    setResults(done);
    setBusy(false);
    setMode("idle");
  }

  if (results) {
    const failed = results.filter((result) => !result.ok);
    return (
      <div className="card stack" role="status" data-testid="bulk-results">
        <p>
          <strong>
            {results.length - failed.length} of {results.length} archived.
          </strong>{" "}
          {failed.length > 0 ? `${failed.length} could not be archived:` : ""}
        </p>
        {failed.length > 0 && (
          <ul className="resolution-list">
            {failed.map((result) => (
              <li key={result.tag}>
                <span className="tag small">{result.tag}</span> {result.name}: {result.message}
              </li>
            ))}
          </ul>
        )}
        <div className="actions">
          <button type="button" className="button" onClick={() => { setResults(null); onDone(); }}>
            Done
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="stack" data-testid="bulk-bar">
      <div className="bulk-bar">
        <strong>{count} selected on this page</strong>
        <button type="button" className="button small" onClick={() => setMode("archive")} disabled={busy}>
          <Icon name="archive" size={16} /> Archive selected
        </button>
        <button type="button" className="button small" onClick={() => setMode("send")} disabled={busy || labs.length < 1}>
          <Icon name="move" size={16} /> Send selected to another lab
        </button>
        <button type="button" className="button small" onClick={() => setMode("assess")} disabled={busy}>
          <Icon name="check" size={16} /> Assess selected
        </button>
        <button type="button" className="button small quiet" onClick={onClear} disabled={busy}>
          Clear selection
        </button>
      </div>
      {mode === "archive" && (
        <div className="card stack" role="alertdialog" aria-labelledby="bulk-archive-title">
          <p id="bulk-archive-title">
            <strong>Archive {count}?</strong> Archived items leave the lists and the weekly inspection. They are not deleted and can be restored. Items that are checked out, in transit or have parts fitted will be refused, one by one.
          </p>
          <div className="actions">
            <button type="button" className="button primary" onClick={() => void archiveAll()} disabled={busy}>
              {busy ? "Archiving…" : `Archive ${count}`}
            </button>
            <button type="button" className="button quiet" onClick={() => setMode("idle")} disabled={busy}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {mode === "assess" && (
        <AssessForm items={items} onCancel={() => setMode("idle")} onSaved={(assessed) => { shell.toast({ message: `Recorded an assessment for ${assessed} ${assessed === 1 ? "item" : "items"}.` }); setMode("idle"); onDone(); }} />
      )}
      {mode === "send" &&
        (fromLabs.length !== 1 ? (
          <p className="notice" role="alert">
            <Icon name="info" /> The selected items are in {fromLabs.length} different labs. One transfer goes from one lab: select items of a single lab.
          </p>
        ) : sendable.length !== items.length ? (
          <p className="notice" role="alert">
            <Icon name="info" /> {items.length - sendable.length} of the selected items cannot be sent this way (supplies need a quantity; archived, retired or in-transit items cannot be sent). Untick them, or send supplies from the Transfers page.
          </p>
        ) : (
          <SendForm items={sendable} fromLabId={fromLabs[0]!} labs={labs} onCancel={() => setMode("idle")} onSaved={(ref) => { shell.toast({ message: `Sent ${count} on ${ref}. They are in transit until the other lab receives them.` }); onDone(); }} />
        ))}
    </div>
  );
}

function SendForm({ items, fromLabId, labs, onCancel, onSaved }: { items: ItemRow[]; fromLabId: string; labs: { id: string; code: string; name: string }[]; onCancel: () => void; onSaved: (ref: string) => void }) {
  const [destinations, setDestinations] = useState<{ id: string; code: string; name: string }[]>(labs.filter((lab) => lab.id !== fromLabId));
  const form = useForm(`bulk:send:${fromLabId}`, { toLabId: "", note: "" });
  // Every active lab can receive, not only the ones this person works in.
  useEffect(() => {
    read<{ destinations: { id: string; code: string; name: string }[] }>("/api/transfers")
      .then((result) => setDestinations(result.destinations.filter((lab) => lab.id !== fromLabId)))
      .catch(() => undefined);
  }, [fromLabId]);
  return (
    <form
      className="card stack"
      noValidate
      data-testid="bulk-send"
      onSubmit={(event) => {
        event.preventDefault();
        // One transfer with one line per item: whole groups and single assets go as they are.
        void form.save<{ transfer: { ref: string } }>("transfer.dispatch", { fromLabId, toLabId: form.value.toLabId, note: form.value.note, lines: items.map((item) => ({ itemId: item.id })) }, (result) => onSaved(result.transfer.ref), () => undefined);
      }}
    >
      <h3>
        Send {items.length} {items.length === 1 ? "item" : "items"} to another lab
      </h3>
      <ul className="chips" aria-label="Items to send">
        {items.map((item) => (
          <li key={item.id}>
            <span className="tag small">{item.tag}</span> {item.name}
            {item.tracking === "group" ? ` (all ${item.quantity})` : ""}
          </li>
        ))}
      </ul>
      <div className="form-grid">
        <div className="field">
          <label className="label" htmlFor="bulk-send-to">
            Send to
          </label>
          <select id="bulk-send-to" value={form.value.toLabId} onChange={(event) => form.set({ ...form.value, toLabId: event.target.value })}>
            <option value="">Choose a lab</option>
            {destinations.map((lab) => (
              <option key={lab.id} value={lab.id}>
                {lab.code} – {lab.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="label" htmlFor="bulk-send-note">
            Note (optional)
          </label>
          <input id="bulk-send-note" type="text" value={form.value.note} onChange={(event) => form.set({ ...form.value, note: event.target.value })} autoComplete="off" />
        </div>
      </div>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy || !form.value.toLabId}>
          {form.busy ? "Sending…" : "Send"}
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

type Option = { id: string; field: string; label: string; archived: boolean };

/**
 * One finding recorded for every ticked item: all of its units were found in the same condition, now.
 * Either every item gets its assessment or none does, and the item that stopped it is named.
 */
function AssessForm({ items, onCancel, onSaved }: { items: ItemRow[]; onCancel: () => void; onSaved: (assessed: number) => void }) {
  const [options, setOptions] = useState<Option[] | null>(null);
  const form = useForm("bulk:assess", { functionalConditionId: "", physicalConditionId: "", notes: "", scope: "" });
  const [issue, setIssue] = useState<string | null>(null);
  useEffect(() => {
    read<{ options: Option[] }>("/api/reference?field=functional_condition,physical_condition")
      .then((result) => setOptions(result.options.filter((option) => !option.archived)))
      .catch(() => setOptions([]));
  }, []);
  const supplies = items.filter((item) => item.tracking === "stock");
  const value = form.value;
  const units = items.reduce((sum, item) => sum + item.quantity, 0);
  if (supplies.length > 0) {
    return (
      <p className="notice" role="alert">
        <Icon name="info" /> {supplies.length} of the selected items are supplies, which are counted, not assessed. Untick them first.
        <button type="button" className="button quiet" onClick={onCancel}>
          Close
        </button>
      </p>
    );
  }
  const select = (key: "functionalConditionId" | "physicalConditionId", field: string, label: string) => (
    <div className="field">
      <label className="label" htmlFor={`bulk-assess-${key}`}>
        {label}
      </label>
      <select id={`bulk-assess-${key}`} value={value[key]} onChange={(event) => form.set({ ...value, [key]: event.target.value })}>
        <option value="">Not recorded</option>
        {(options ?? []).filter((option) => option.field === field).map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
  return (
    <form
      className="card stack"
      noValidate
      data-testid="bulk-assess"
      onSubmit={(event) => {
        event.preventDefault();
        setIssue(null);
        void form.save<{ assessed: number }>(
          "assessment.bulk",
          { itemIds: items.map((item) => item.id), functionalConditionId: value.functionalConditionId || null, physicalConditionId: value.physicalConditionId || null, notes: value.notes, scope: value.scope },
          (result) => onSaved(result.assessed),
          () => undefined,
          (failure) => setIssue(failure.issues[0]?.message ?? failure.message),
        );
      }}
    >
      <h3>
        Assess {items.length} {items.length === 1 ? "item" : "items"} ({units} {units === 1 ? "unit" : "units"}) as found alike
      </h3>
      <p className="muted">Use this only when every unit of every selected item was checked and found the same. An item whose units differ is assessed on its own page. Whatever you leave as Not recorded stays not recorded.</p>
      <ul className="chips" aria-label="Items to assess">
        {items.map((item) => (
          <li key={item.id}>
            <span className="tag small">{item.tag}</span> {item.name}
            {item.tracking === "group" ? ` (all ${item.quantity})` : ""}
          </li>
        ))}
      </ul>
      <div className="form-grid">
        {select("functionalConditionId", "functional_condition", "Functional condition")}
        {select("physicalConditionId", "physical_condition", "Physical condition")}
        <div className="field">
          <label className="label" htmlFor="bulk-assess-scope">
            What was checked (optional)
          </label>
          <input id="bulk-assess-scope" type="text" value={value.scope} onChange={(event) => form.set({ ...value, scope: event.target.value })} />
        </div>
        <div className="field">
          <label className="label" htmlFor="bulk-assess-notes">
            Notes (optional)
          </label>
          <input id="bulk-assess-notes" type="text" value={value.notes} onChange={(event) => form.set({ ...value, notes: event.target.value })} />
        </div>
      </div>
      {issue && (
        <p className="error-text" role="alert">
          {issue}
        </p>
      )}
      {!issue && form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy || options === null}>
          {form.busy ? "Saving…" : `Record for ${items.length} ${items.length === 1 ? "item" : "items"}`}
        </button>
        <button type="button" className="button quiet" disabled={form.busy} onClick={() => { form.abandon(); onCancel(); }}>
          Cancel
        </button>
      </div>
    </form>
  );
}