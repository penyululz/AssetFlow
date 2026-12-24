"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { read } from "@/lib/client/api";
import type { ItemRow } from "@/lib/client/types";
import { checkoutCapacity } from "@/lib/domain/condition";
import { RecipientFields, useFreshRecipient } from "../loans/RecipientFields";
import { useShell } from "../shell/AppShell";
import { startArchive } from "./BulkArchive";
import { Icon } from "../ui/Icon";
import { PersonOptions } from "./ItemPersonPanel";
import { PrintLabelsPanel } from "./PrintLabelsPanel";
import { usePeople } from "../sites/PeopleScreen";
import { useForm } from "../ui/useForm";


/**
 * Actions on the rows ticked in a list. The scope is always exactly the ticked rows, shown by count and
 * never "everything that matches the filters". Each record is handled on its own and reported on its own,
 * so one refusal does not hide the others' success.
 */
export function BulkBar({ items, labs, onClear, onDone }: { items: ItemRow[]; labs: { id: string; code: string; name: string }[]; onClear: () => void; onDone: () => void; merge?: (item: ItemRow) => void }) {
  const shell = useShell();
  const [mode, setModeState] = useState<"idle" | "archive" | "send" | "assess" | "person" | "labels" | "lend">("idle");
  // What an action applies to is fixed when its confirmation opens: the rows as they were shown then, with their
  // versions and counts. Ticking or unticking rows afterwards does not change what is being confirmed.
  const [batch, setBatch] = useState<ItemRow[]>([]);
  const setMode = (next: typeof mode) => {
    setBatch(next === "idle" ? [] : items);
    setModeState(next);
  };
  const chosen = mode === "idle" ? items : batch;
  const busy = false;
  const fromLabs = [...new Set(chosen.map((item) => item.labId))];
  const sendable = chosen.filter((item) => item.tracking !== "stock" && !item.archived && item.lifecycle === "active" && !item.inTransit);
  const count = `${chosen.length} ${chosen.length === 1 ? "item" : "items"}`;

  function archiveAll() {
    // The job is kept apart from this bar and this list, so its outcomes are shown whatever the list does next.
    if (!startArchive(shell.user.id, batch)) shell.toast({ message: "An earlier archive of several items has not finished. Finish it first; it is shown above the list." });
    else onClear();
    setModeState("idle");
  }

  return (
    <div className="stack" data-testid="bulk-bar">
      <div className="bulk-bar">
        <strong>{mode === "idle" ? `${count} selected on this page` : `${count} in this action`}</strong>
        <button type="button" className="button small" onClick={() => setMode("archive")} disabled={busy}>
          <Icon name="archive" size={16} /> Archive selected
        </button>
        <button type="button" className="button small" onClick={() => setMode("send")} disabled={busy || labs.length < 1}>
          <Icon name="move" size={16} /> Send selected to another site
        </button>
        <button type="button" className="button small" onClick={() => setMode("assess")} disabled={busy}>
          <Icon name="clipboard" size={16} /> Assess selected
        </button>
        <button type="button" className="button small" onClick={() => setMode("person")} disabled={busy}>
          <Icon name="people" size={16} /> Set person in charge
        </button>
        {!shell.summary.settings.hiddenParts.includes("checkouts") && (
          <button type="button" className="button small" onClick={() => setMode("lend")} disabled={busy}>
            <Icon name="handout" size={16} /> Hand out selected
          </button>
        )}
        <button type="button" className="button small" onClick={() => setMode("labels")} disabled={busy}>
          <Icon name="printer" size={16} /> Print labels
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
            <button type="button" className="button primary" onClick={archiveAll} disabled={busy}>
              {busy ? "Archiving…" : `Archive ${count}`}
            </button>
            <button type="button" className="button quiet" onClick={() => setMode("idle")} disabled={busy}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {mode === "labels" && (
        <PrintLabelsPanel id="bulk-labels" title="Print labels" source={{ ids: chosen.filter((item) => !item.archived).map((item) => item.id) }} count={chosen.filter((item) => !item.archived).length} leftOut={chosen.filter((item) => item.archived).map((item) => ({ tag: item.tag, name: item.name }))} onClose={() => setMode("idle")} />
      )}
      {mode === "assess" && (
        <AssessForm items={batch} onCancel={() => setMode("idle")} onSaved={(assessed) => { shell.toast({ message: `Recorded an assessment for ${assessed} ${assessed === 1 ? "item" : "items"}.` }); setMode("idle"); onDone(); }} />
      )}
      {mode === "person" && (
        <PersonForm items={batch} onCancel={() => setMode("idle")} onSaved={(message) => { shell.toast({ message }); setMode("idle"); onDone(); }} />
      )}
      {mode === "lend" && (
        <LendForm items={batch} onCancel={() => setMode("idle")} onSaved={(message) => { shell.toast({ message }); setMode("idle"); onDone(); }} />
      )}
      {mode === "send" &&
        (fromLabs.length !== 1 ? (
          <p className="notice" role="alert">
            <Icon name="info" /> The selected items are in {fromLabs.length} different sites. One transfer goes from one site: select items of a single site.
          </p>
        ) : sendable.length !== chosen.length ? (

          <p className="notice" role="alert">
            <Icon name="info" /> {chosen.length - sendable.length} of the selected items cannot be sent this way: supplies need a quantity, and archived, retired or in-transit items cannot be sent. Untick them, or send supplies from Transfers.
          </p>
        ) : (
          <SendForm items={sendable} fromLabId={fromLabs[0]!} labs={labs} onCancel={() => setMode("idle")} onSaved={(ref) => { shell.toast({ message: `Sent ${count} on ${ref}. They are in transit until the other site receives them.` }); onDone(); }} />
        ))}
    </div>
  );
}

/** Why an asset cannot go out with the others, or null when it can. The server decides again; this says it before anything is typed. */
function notWithOthers(item: ItemRow): string | null {
  if (item.tracking === "stock") return "is a supply, which is used up, not lent";
  if (item.archived || item.lifecycle !== "active") return "is no longer in use";
  if (item.inTransit) return "is on its way to another site";
  if (item.checkedOut >= item.quantity) return "is already out";
  if (item.tracking === "group") return "is a group: open it to say how many go";
  const { verdict, why } = checkoutCapacity({ quantity: item.quantity, checkedOut: item.checkedOut, individual: true, activeWork: item.activeWork, current: item.condition, requested: 1 });
  return verdict === "ok" ? null : verdict === "refused" ? `cannot go out. ${why}` : "works only partly: open it to say why it goes out";
}

/** One loan for each ticked asset, all to the same person or place. Either all of them go out or none does. */
function LendForm({ items, onCancel, onSaved }: { items: ItemRow[]; onCancel: () => void; onSaved: (message: string) => void }) {
  const form = useForm("bulk:lend", useFreshRecipient());
  const [issue, setIssue] = useState<string | null>(null);
  const checked = items.map((item) => ({ item, why: notWithOthers(item) }));
  const going = checked.filter((one) => !one.why).map((one) => one.item);
  const leftOut = checked.filter((one) => one.why);
  const noun = (count: number) => `${count} ${count === 1 ? "asset" : "assets"}`;
  const reasons = leftOut.length > 0 && (
    <>
      <p className="muted">Left out:</p>
      <ul className="resolution-list" aria-label="Assets left out">
        {leftOut.map(({ item, why }) => <li key={item.id}><span className="tag small">{item.tag}</span> <Link href={`/inventory/${item.id}?tab=custody`}>{item.name}</Link> {why}{why!.endsWith(".") ? "" : "."}</li>)}
      </ul>
    </>
  );
  if (going.length === 0) {
    return (
      <div className="card stack" role="alert" data-testid="bulk-lend">
        <p><strong>None of the selected assets can be lent together.</strong></p>
        {reasons}
        <div className="actions"><button type="button" className="button quiet" onClick={onCancel}>Close</button></div>
      </div>
    );
  }
  return (
    <form
      className="card stack"
      noValidate
      data-testid="bulk-lend"
      onSubmit={(event) => {
        event.preventDefault();
        setIssue(null);
        const to = form.value.recipientName.trim();
        void form.save<{ checkouts: unknown[] }>(
          "checkout.createMany",
          { itemIds: going.map((item) => item.id), ...form.value },
          (result) => onSaved(`Handed ${noun(result.checkouts.length)} to ${to}.`),
          () => undefined,
          (failure) => setIssue(failure.code === "VALIDATION" ? null : `${failure.message} Nothing was handed out.`),
        );
      }}
    >
      <h3>Hand out {noun(going.length)}</h3>
      <ul className="chips" aria-label="Assets to hand out">
        {going.map((item) => <li key={item.id}><span className="tag small">{item.tag}</span> {item.name}</li>)}
      </ul>
      {reasons}
      <RecipientFields id="bulk-lend" value={form.value} set={(change) => form.set({ ...form.value, ...change })} />
      {going.some((item) => !item.condition) && <p className="hint">Nobody has recorded the condition of some of these. Look at them before they go out.</p>}
      {issue ? <p className="error-text" role="alert">{issue}</p> : form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy}>
          {form.busy ? "Saving…" : `Hand out ${noun(going.length)}`}
        </button>
        <button type="button" className="button quiet" disabled={form.busy} onClick={() => { form.abandon(); onCancel(); }}>
          Cancel
        </button>
      </div>
    </form>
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
        void form.save<{ transfer: { ref: string } }>("transfer.dispatch", { fromLabId, toLabId: form.value.toLabId, note: form.value.note, lines: items.map((item) => ({ itemId: item.id, quantity: item.tracking === "group" ? item.quantity : 1, expectedVersion: item.version })) }, (result) => onSaved(result.transfer.ref), () => undefined);
      }}
    >
      <h3>
        Send {items.length} {items.length === 1 ? "item" : "items"} to another site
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
            <option value="">Choose a site</option>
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
          { items: items.map((item) => ({ id: item.id, expectedVersion: item.version, expectedQuantity: item.quantity })), functionalConditionId: value.functionalConditionId || null, physicalConditionId: value.physicalConditionId || null, notes: value.notes, scope: value.scope },
          (result) => onSaved(result.assessed),
          () => undefined,
          (failure) => setIssue(failure.issues[0]?.message ?? failure.message),
        );
      }}
    >
      <h3>
        Assess {items.length} {items.length === 1 ? "item" : "items"} ({units} {units === 1 ? "unit" : "units"}) as found alike
      </h3>
      <p className="muted">Only for items whose units were all checked and found the same; assess the others on their own pages. Anything left as Not recorded stays that way.</p>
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

/**
 * The same person in charge for every ticked item that can have one. Supplies, archived items and items in transit
 * are left out and named; the rest change together, or none does.
 */
function PersonForm({ items, onCancel, onSaved }: { items: ItemRow[]; onCancel: () => void; onSaved: (message: string) => void }) {
  const { people } = usePeople();
  // null: nobody chosen yet. "" is a choice: no one in charge.
  const form = useForm<{ personId: string | null; note: string }>("bulk:person", { personId: null, note: "" });
  const value = form.value;
  const eligible = items.filter((item) => item.tracking !== "stock" && !item.archived && !item.inTransit);
  const leftOut = items.filter((item) => !eligible.includes(item));
  const noun = (count: number) => `${count} ${count === 1 ? "item" : "items"}`;
  if (eligible.length === 0) {
    return (
      <p className="notice" role="alert">
        <Icon name="info" /> None of the selected items can have a person in charge: supplies, archived items and items in transit cannot. Untick them, or choose other items.
        <button type="button" className="button quiet" onClick={onCancel}>
          Close
        </button>
      </p>
    );
  }
  return (
    <form
      className="card stack"
      noValidate
      data-testid="bulk-person"
      onSubmit={(event) => {
        event.preventDefault();
        if (value.personId === null) return;
        void form.save<{ changed: number }>(
          "item.person.bulk",
          { items: eligible.map((item) => ({ id: item.id, expectedVersion: item.version })), personId: value.personId || null, note: value.note || null },
          (result) => onSaved(`Set the person in charge for ${noun(result.changed)}.${result.changed < eligible.length ? ` ${noun(eligible.length - result.changed)} already had that person.` : ""}`),
          () => undefined,
        );
      }}
    >
      <h3>Set the person in charge of {noun(eligible.length)}</h3>
      <ul className="chips" aria-label="Items to change">
        {eligible.map((item) => (
          <li key={item.id}>
            <span className="tag small">{item.tag}</span> {item.name}
          </li>
        ))}
      </ul>
      {leftOut.length > 0 && (
        <>
          <p className="muted">
            {noun(leftOut.length)} left out, because supplies, archived items and items in transit cannot have a person in charge:
          </p>
          <ul className="chips" aria-label="Items left out">
            {leftOut.map((item) => (
              <li key={item.id}>
                <span className="tag small">{item.tag}</span> {item.name}
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="form-grid">
        <div className="field">
          <label className="label" htmlFor="bulk-person-id">
            Person in charge
          </label>
          <select id="bulk-person-id" value={value.personId ?? "choose"} onChange={(event) => form.set({ ...value, personId: event.target.value })} disabled={!people}>
            <option value="choose" disabled>
              Choose who is in charge
            </option>
            <PersonOptions people={people ?? []} current={null} />
          </select>
        </div>
        <div className="field">
          <label className="label" htmlFor="bulk-person-note">
            Notes (optional)
          </label>
          <input id="bulk-person-note" type="text" value={value.note} onChange={(event) => form.set({ ...value, note: event.target.value })} autoComplete="off" maxLength={500} />
        </div>
      </div>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy || value.personId === null}>
          {form.busy ? "Saving…" : `Record for ${noun(eligible.length)}`}
        </button>
        <button type="button" className="button quiet" disabled={form.busy} onClick={() => { form.abandon(); onCancel(); }}>
          Cancel
        </button>
      </div>
    </form>
  );
}
