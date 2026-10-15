"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { saveFailureText, useKept, useSaver, useSaveSettled } from "@/lib/client/save";
import { ApiError, newRequestId, read, write } from "@/lib/client/api";
import { formatDate, formatDateTime } from "@/lib/client/format";
import type { Condition, ObservedGroup, Presence, WeekRow, WeekView } from "@/lib/client/types";
import { nextFriday, previousFriday } from "@/lib/domain/weeks";
import { useShell } from "./AppShell";
import { Icon, type IconName } from "./Icon";
import { Stepper } from "./ItemFields";
import { ChecklistStep, MaintenanceStep, PreviewStep } from "./WeekSteps";

const STEPS = [
  [1, "Inspect"],
  [2, "Maintenance and incidents"],
  [3, "Checklists"],
  [4, "Preview and submit"],
] as const;

const PRESENCE: { value: Presence; label: string }[] = [
  { value: "present", label: "Present" },
  { value: "missing", label: "Missing" },
  { value: "loaned", label: "On loan" },
  { value: "under_repair", label: "Away for repair" },
];
const CONDITION: { value: Condition; label: string; icon: IconName; tone: string }[] = [
  { value: "working", label: "Working", icon: "check", tone: "good" },
  { value: "needs_repair", label: "Needs repair", icon: "wrench", tone: "warn" },
  { value: "not_working", label: "Not working", icon: "close", tone: "bad" },
  { value: "incomplete", label: "Incomplete", icon: "info", tone: "warn" },
  { value: "not_tested", label: "Not tested", icon: "clock", tone: "muted" },
];
const presenceLabel = (value: Presence) => PRESENCE.find((entry) => entry.value === value)!.label;
const conditionOf = (value: Condition) => CONDITION.find((entry) => entry.value === value)!;

type Draft = { quantity: number; presence: Presence; condition: Condition; note: string };
const toDraft = (group: ObservedGroup): Draft => ({ quantity: group.quantity, presence: group.presence, condition: group.condition, note: group.note ?? "" });

export function GroupSummary({ groups, total }: { groups: ObservedGroup[]; total: number }) {
  return (
    <span className="group-summary">
      {groups.map((group) => {
        const condition = conditionOf(group.condition);
        return (
          <span key={group.id} className="status-chip" data-tone={group.presence === "present" ? condition.tone : "warn"}>
            <Icon name={group.presence === "present" ? condition.icon : "warning"} size={16} />
            {total > 1 ? `${group.quantity} ` : ""}
            {group.presence === "present" ? condition.label : `${presenceLabel(group.presence)}${group.condition === "not_tested" ? "" : `, ${condition.label.toLowerCase()}`}`}
            {group.note ? `: ${group.note}` : ""}
          </span>
        );
      })}
    </span>
  );
}

export function WeekScreen({ labId, friday }: { labId: string; friday: string }) {
  const shell = useShell();
  const canWrite = shell.summary.canAddItems && (shell.user.role === "administrator" || shell.summary.labs.some((lab) => lab.id === labId));
  const [week, setWeek] = useState<WeekView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [onlyUnchecked, setOnlyUnchecked] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const inspectionId = useRef<string | null>(null);

  const loads = useRef(0);
  const load = useCallback(async () => {
    // Only the newest answer is used: a slow one for another lab or week, or an older one for this week, is dropped.
    const mine = ++loads.current;
    try {
      const view = await read<WeekView>(`/api/labs/${labId}/week/${friday}`);
      if (mine !== loads.current) return;
      inspectionId.current = view.inspection?.id ?? null;
      setWeek(view);
      setError(null);
    } catch (failure) {
      if (mine !== loads.current) return;
      setError(failure instanceof ApiError ? (failure.issues[0]?.message ?? failure.message) : "AssetFlow did not answer.");
    }
  }, [labId, friday]);
  useEffect(() => void load(), [load]);
  // A result saved by a form that was closed and opened again while it was saving still shows up here.
  useSaveSettled(load);

  /** The week's inspection record is created the first time something is recorded; no separate "start" step. */
  const ensureInspection = useCallback(async () => {
    if (inspectionId.current) return inspectionId.current;
    const opened = await write<{ inspection: { id: string } }>("inspection.open", { labId, weekEnding: friday }, newRequestId());
    inspectionId.current = opened.inspection.id;
    return opened.inspection.id;
  }, [labId, friday]);

  async function confirmSelected() {
    if (selected.size === 0 || confirming) return;
    setConfirming(true);
    try {
      // Each item goes with the result count this screen last saw, so a result someone else has just recorded is not replaced unseen.
      const items = [...selected].map((itemId) => {
        const row = week?.rows.find((entry) => entry.item.id === itemId);
        // The ids of the earlier result as it is shown on this screen: that result, and no other, is what gets confirmed.
        return { itemId, expectedRevision: row?.revision ?? 0, sourceObservationIds: (row?.previous?.groups ?? []).map((group) => group.id) };
      });
      await write("inspection.confirmUnchanged", { inspectionId: await ensureInspection(), items }, newRequestId());
      shell.toast({ message: `Confirmed ${selected.size} ${selected.size === 1 ? "item" : "items"} as unchanged.` });
      setSelected(new Set());
      await load();
    } catch (failure) {
      shell.toast({ message: failure instanceof ApiError ? failure.message : "Could not confirm whether that was saved. The list has been reloaded: check it before confirming again." });
      await load();
    } finally {
      setConfirming(false);
    }
  }

  if (error && !week) {
    return (
      <div className="stack-lg">
        <p className="notice">
          <Icon name="info" /> {error}
          <button type="button" className="button quiet" onClick={() => void load()}>
            Try again
          </button>
        </p>
        <Link href="/labs">Back to Sites</Link>
      </div>
    );
  }
  if (!week) return <div className="skeleton" role="status" aria-busy="true" aria-label="Loading the week" />;

  const locked = week.inspection !== null && week.inspection.status !== "draft" && week.inspection.status !== "returned";
  const editable = canWrite && !locked;
  const eligible = week.rows.filter((row) => !row.departed && !row.current && row.previous?.canConfirm);
  const shown = onlyUnchecked ? week.rows.filter((row) => row.uncheckedQuantity > 0) : week.rows;
  const percent = week.progress.units ? Math.round((week.progress.checkedUnits / week.progress.units) * 100) : 0;

  return (
    <div className="stack-lg">
      <nav aria-label="Breadcrumb">
        <Link href="/labs" className="back-link">
          <Icon name="back" size={16} /> Sites
        </Link>
      </nav>
      <header className="page-head">
        <div>
          <h1>Weekly inspection</h1>
          <p className="week-identity">
            <span className="tag plain">{week.ref}</span>
            <strong>
              {week.lab.code} – {week.lab.name}
            </strong>
            <span>Week ending Fri {formatDate(week.weekEnding)}</span>
          </p>
        </div>
        <div className="actions">
          <Link className="button small" href={`/labs/${labId}/week/${previousFriday(friday)}`}>
            <Icon name="back" size={16} /> Previous week
          </Link>
          <Link className="button small" href={`/labs/${labId}/week/${nextFriday(friday)}`}>
            Next week
          </Link>
        </div>
      </header>

      {locked && (
        <p className="notice plain">
          <Icon name="info" /> This week has been {week.inspection?.status === "approved" ? "approved" : "submitted"} and can no longer be changed here. See step 4 for the report.
        </p>
      )}

      <nav className="steps" aria-label="Steps of the weekly report">
        <ol>
          {STEPS.map(([number, label]) => (
            <li key={number}>
              <button type="button" aria-current={step === number ? "step" : undefined} onClick={() => setStep(number)}>
                <span className="step-number">{number}</span>
                <span>{label}</span>
              </button>
            </li>
          ))}
        </ol>
        <p className="muted">
          Step {step} of 4. You can move between steps in any order. Each result and answer is saved with its own Save button; anything not saved yet is marked, and is kept while you move between steps.
        </p>
      </nav>

      {step === 2 && <MaintenanceStep labId={labId} friday={friday} editable={editable} ensureInspection={ensureInspection} goTo={setStep} onChanged={() => void load()} />}
      {step === 3 && <ChecklistStep labId={labId} friday={friday} editable={editable} ensureInspection={ensureInspection} goTo={setStep} onChanged={() => void load()} />}
      {step === 4 && <PreviewStep labId={labId} friday={friday} editable={editable} ensureInspection={ensureInspection} goTo={setStep} onChanged={() => void load()} />}

      {step === 1 && (
      <>
      <section className="card progress-card" aria-labelledby="progress-title">
        <h2 id="progress-title" className="visually-hidden">
          Progress
        </h2>
        <p className="progress-text" data-testid="progress">
          <strong>
            {week.progress.itemsChecked} of {week.progress.items}
          </strong>{" "}
          items checked
          {week.progress.units !== week.progress.items && ` (${week.progress.checkedUnits} of ${week.progress.units} units)`}
          {week.progress.withIssues > 0 && (
            <>
              , <strong>{week.progress.withIssues}</strong> with issues
            </>
          )}
        </p>
        <div className="progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label="Units checked this week">
          <span style={{ width: `${percent}%` }} />
        </div>
        <div className="progress-tools">
          <label className="choice">
            <input type="checkbox" checked={onlyUnchecked} onChange={(event) => setOnlyUnchecked(event.target.checked)} />
            Show unchecked only
          </label>
          {editable && eligible.length > 0 && (
            <>
              <button type="button" className="button small" onClick={() => setSelected(new Set(selected.size === eligible.length ? [] : eligible.map((row) => row.item.id)))}>
                {selected.size === eligible.length ? "Clear selection" : `Select all ${eligible.length} that can be confirmed`}
              </button>
              <button type="button" className="button primary small" onClick={confirmSelected} disabled={selected.size === 0 || confirming}>
                {confirming ? "Confirming…" : `Confirm ${selected.size || ""} unchanged`.replace("  ", " ")}
              </button>
            </>
          )}
        </div>
      </section>

      {week.rows.length === 0 ? (
        <div className="empty">
          <Icon name="box" size={32} />
          <p>This site has no equipment or tools to inspect yet.</p>
          <Link className="button" href={`/inventory?lab=${labId}`}>
            Open its inventory
          </Link>
        </div>
      ) : shown.length === 0 ? (
        <div className="empty">
          <Icon name="check" size={32} />
          <p>Everything has been checked this week.</p>
        </div>
      ) : (
        <ul className="inspect-list" data-testid="inspect-list">
          {shown.map((row) => (
            <InspectRow
              key={row.item.id}
              row={row}
              weekKey={`${labId}:${friday}`}
              editable={editable && !row.departed}
              selected={selected.has(row.item.id)}
              onSelect={(on) => {
                const next = new Set(selected);
                if (on) next.add(row.item.id);
                else next.delete(row.item.id);
                setSelected(next);
              }}
              ensureInspection={ensureInspection}
              onSaved={load}
            />
          ))}
        </ul>
      )}
      <div className="actions">
        <button type="button" className="button primary" onClick={() => setStep(2)}>
          Next: maintenance and incidents
        </button>
      </div>
      </>
      )}
    </div>
  );
}

function InspectRow({ row, weekKey, editable, selected, onSelect, ensureInspection, onSaved }: { row: WeekRow; weekKey: string; editable: boolean; selected: boolean; onSelect: (on: boolean) => void; ensureInspection: () => Promise<string>; onSaved: () => Promise<void> }) {
  const shell = useShell();
  const { item } = row;
  const isGroup = item.tracking === "group";
  const start = (): Draft[] =>
    row.current ? row.current.groups.map(toDraft) : row.previous ? row.previous.groups.map(toDraft) : [{ quantity: item.quantity, presence: "present", condition: "working", note: "" }];
  // An open, unsaved result is kept under the week and the item, so it is still there after visiting another step or page.
  const draftKey = `observe:${weekKey}:${item.id}`;
  const form = useKept<{ groups: Draft[]; base: number } | null>(shell.user.id, draftKey, null);
  const saver = useSaver(shell.user.id, draftKey);
  const open = form.value !== null;
  const groups = form.value?.groups ?? [];
  const setGroups = (next: Draft[]) => form.set({ groups: next, base: form.value?.base ?? row.revision });
  // Closing drops what was entered, unless a save of it is unsettled: then the form stays, so nothing that may have been saved is lost sight of.
  const close = () => void saver.discard(form);
  // Someone else recorded this item after this form was opened. Their result is shown above; nothing is replaced until this person chooses to.
  const overtaken = open && form.value!.base !== row.revision;
  const state = saver.busy ? "saving" : "idle";
  const total = groups.reduce((sum, group) => sum + group.quantity, 0);
  const over = total > item.quantity;
  const id = `inspect-${item.id}`;

  const patch = (index: number, change: Partial<Draft>) =>
    setGroups(
      groups.map((group, i) => {
        if (i !== index) return group;
        const next = { ...group, ...change };
        // A missing unit cannot have been tested: keep the two facts consistent as the choice is made.
        if (next.presence === "missing") next.condition = "not_tested";
        return next;
      }),
    );

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (saver.busy || over) return;
    // What is being submitted. Anything changed while the save is on its way makes a newer draft, which is kept, with the form open.
    const submitted = form.raw();
    const outcome = await saver.save("inspection.observe", async () => ({ inspectionId: await ensureInspection(), itemId: item.id, expectedRevision: row.revision, groups }));
    if (outcome.ok) {
      await onSaved();
      form.clearIf(submitted);
      return;
    }
    const code = outcome.failure instanceof ApiError ? outcome.failure.code : "";
    if (code === "VERSION_CONFLICT" || code === "EARLIER_SAVE") await onSaved(); // show what is saved now; the unsaved result stays in the form
  }
  return (
    <li className="card inspect-row" data-checked={(row.uncheckedQuantity === 0 && row.overQuantity === 0) || undefined} data-item={item.tag}>
      <div className="inspect-head">
        {editable && !row.current && row.previous?.canConfirm && (
          <input type="checkbox" className="inspect-select" checked={selected} onChange={(event) => onSelect(event.target.checked)} aria-label={`Select ${item.name} ${item.tag} to confirm unchanged`} />
        )}
        <span className="tag">{item.tag}</span>
        <div className="inspect-name">
          <strong>{item.name}</strong>
          <span className="muted">{[isGroup ? `${item.quantity} units` : null, item.model, item.location].filter(Boolean).join(", ")}</span>
        </div>
        {editable && (
          <button type="button" className={row.current ? "button small" : "button primary small"} onClick={() => (open ? close() : form.set({ groups: start(), base: row.revision }))} aria-expanded={open} aria-controls={`${id}-form`} aria-label={`${row.current ? "Change the result for" : "Record"} ${item.name} ${item.tag}`}>
            {row.current ? "Change" : "Record"}
          </button>
        )}
      </div>

      {row.current ? (
        <p className="inspect-result" data-testid="result">
          <GroupSummary groups={row.current.groups} total={item.quantity} />
          <span className="muted">
            Checked {formatDateTime(row.current.checkedAt)} by {row.current.checkedBy}
            {row.current.autoCarried ? ", carried over when the week was submitted, not re-checked" : row.current.carried ? ", confirmed unchanged" : ""}
            {row.uncheckedQuantity > 0 ? `. ${row.uncheckedQuantity} not checked yet` : ""}
          </span>
          {row.overQuantity > 0 && (
            <span className="status-chip" data-tone="bad">
              <Icon name="warning" size={16} /> {item.quantity + row.overQuantity} units were recorded, but this record now holds {item.quantity}. Record what is there now.
            </span>
          )}
          {row.departed && (
            <span className="status-chip" data-tone="warn">
              <Icon name="info" size={16} /> This item {row.departed} since it was checked. Its result stays in the report but is not counted.
            </span>
          )}
        </p>
      ) : (
        <p className="inspect-result" data-testid="result">
          <span className="status-chip" data-tone="muted">
            <Icon name="clock" size={16} /> Not checked this week
          </span>
          {row.previous ? (
            <span className="muted carried">
              Last checked {formatDate(row.previous.checkedAt)} (week ending {formatDate(row.previous.weekEnding)}): <GroupSummary groups={row.previous.groups} total={item.quantity} />
              {row.previous.canConfirm ? ". If it is not checked before the week is submitted, this result is carried over and marked as not re-checked." : ". It does not cover every unit, so it cannot be carried over: record what is there now."}
            </span>
          ) : (
            <span className="muted">No earlier result.</span>
          )}
        </p>
      )}

      {editable && row.current && row.current.groups.some((entry) => entry.condition !== "working" || entry.presence !== "present") && !open && (
        <p>
          <Link href={`/inventory/${item.id}?tab=work`}>Report an issue or create work for {item.tag}</Link>
        </p>
      )}
      {open && (
        <form onSubmit={save} className="stack inset" id={`${id}-form`} noValidate>
          {groups.map((group, index) => (
            <fieldset key={index} className="observe-group">
              <legend className="label">{isGroup ? `Group ${index + 1}` : "What did you find?"}</legend>
              {isGroup && (
                <div className="field">
                  <label className="label" htmlFor={`${id}-q${index}`}>
                    How many units
                  </label>
                  <Stepper id={`${id}-q${index}`} value={group.quantity} min={1} onChange={(quantity) => patch(index, { quantity })} invalid={over} />
                </div>
              )}
              <fieldset className="segmented">
                <legend className="label">Is it here?</legend>
                {PRESENCE.map((entry) => (
                  <label key={entry.value}>
                    <input type="radio" name={`${id}-p${index}`} checked={group.presence === entry.value} onChange={() => patch(index, { presence: entry.value })} />
                    <span>{entry.label}</span>
                  </label>
                ))}
              </fieldset>
              <fieldset className="segmented" disabled={group.presence === "missing"}>
                <legend className="label">Condition</legend>
                {CONDITION.map((entry) => (
                  <label key={entry.value}>
                    <input type="radio" name={`${id}-c${index}`} checked={group.condition === entry.value} onChange={() => patch(index, { condition: entry.value })} />
                    <span>{entry.label}</span>
                  </label>
                ))}
              </fieldset>
              <div className="field">
                <label className="label" htmlFor={`${id}-n${index}`}>
                  Fault or note {group.condition === "working" && group.presence === "present" ? "(optional)" : ""}
                </label>
                <input id={`${id}-n${index}`} type="text" value={group.note} onChange={(event) => patch(index, { note: event.target.value })} autoComplete="off" />
              </div>
              {isGroup && groups.length > 1 && (
                <button type="button" className="button quiet small start" onClick={() => setGroups(groups.filter((_, i) => i !== index))}>
                  Remove this group
                </button>
              )}
            </fieldset>
          ))}
          {isGroup && (
            <>
              <button
                type="button"
                className="button small start"
                onClick={() => setGroups([...groups, { quantity: Math.max(1, item.quantity - total), presence: "present", condition: "not_working", note: "" }])}
                disabled={total >= item.quantity || groups.length >= 20}
              >
                <Icon name="plus" size={16} /> Add a group in a different condition
              </button>
              <p className={over ? "balance-preview bad" : "balance-preview"} role="status" data-testid="group-total">
                {over ? (
                  <>
                    <Icon name="warning" /> These groups add up to {total}, but there are only {item.quantity}.
                  </>
                ) : (
                  <>
                    {total} of {item.quantity} units accounted for{total < item.quantity ? `, ${item.quantity - total} left unchecked` : ""}
                  </>
                )}
              </p>
            </>
          )}
          {overtaken && (
            <p className="notice" role="alert">
              <Icon name="info" /> Someone else recorded this item after you started. Their result is shown above. Yours is not saved: save it to replace theirs, or cancel.
            </p>
          )}
          {saver.problem}
          <div className="actions">
            <button type="submit" className="button primary" disabled={state === "saving" || over}>
              {state === "saving" ? "Saving…" : overtaken ? "Replace with my result" : "Save result"}
            </button>
            <button type="button" className="button quiet" onClick={close} disabled={!saver.canDiscard}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </li>
  );
}
