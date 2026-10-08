"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { ApiError, read } from "@/lib/client/api";
import { clearDraft, getDraft, onDrafts, setDraft } from "@/lib/client/drafts";
import { formatDateTime } from "@/lib/client/format";
import { saveFailureText, useKept, useSaver, useSaveSettled } from "@/lib/client/save";
import type { Assessment, RefOption } from "@/lib/client/types";
import { useShell } from "./AppShell";
import { AttachForm, AttachmentList } from "./AssessmentAttachments";
import { Icon } from "./Icon";
import { Stepper } from "./ItemFields";

type Target = { id: string; name: string; tag: string; quantity: number; tracking: string };
type Lists = { functional: RefOption[]; physical: RefOption[]; actions: RefOption[]; issueTypes: RefOption[]; recommendations: RefOption[]; priorities: RefOption[] };
type GroupDraft = { quantity: number; functionalConditionId: string; physicalConditionId: string; note: string };
type Draft = { assessedAt: string; scope: string; notes: string; recommendationId: string; groups: GroupDraft[]; actionIds: string[]; issueTypes: { id: string; evidence: "" | "suspected" | "confirmed" }[]; reason: string };

const NO_ACTION = "required_actions.no_action_needed";
const NO_ISSUE = "issue_types.no_issue";
const NOT_RECORDED = <span className="muted">Not recorded</span>;

/** What an assessment found, written the same way wherever it is shown. Nothing that was not recorded is shown as healthy. */
export function AssessmentSummary({ assessment, total }: { assessment: Assessment; total: number }) {
  return (
    <div className="stack">
      <ul className="resolution-list">
        {assessment.groups.map((group, index) => (
          <li key={index}>
            {total > 1 && <strong>{group.quantity} of {total}: </strong>}
            Condition: {group.functional ?? NOT_RECORDED}. Physical condition: {group.physical ?? NOT_RECORDED}.{group.note ? ` ${group.note}` : ""}
          </li>
        ))}
      </ul>
      <dl className="facts">
        <div>
          <dt>Issue types</dt>
          <dd>{assessment.issueTypes.length ? assessment.issueTypes.map((type) => `${type.label}${type.evidence ? ` (${type.evidence})` : ""}`).join(", ") : NOT_RECORDED}</dd>
        </div>
        <div>
          <dt>Actions needed</dt>
          <dd>{assessment.actions.length ? assessment.actions.map((action) => action.label).join(", ") : NOT_RECORDED}</dd>
        </div>
        <div>
          <dt>Recommendation</dt>
          <dd>{assessment.recommendation ?? NOT_RECORDED}</dd>
        </div>
        <div>
          <dt>What was inspected or tested</dt>
          <dd>{assessment.scope ?? NOT_RECORDED}</dd>
        </div>
      </dl>
      {assessment.notes && <p>{assessment.notes}</p>}
    </div>
  );
}

/** The Assessments tab of an item: the latest assessment, recording a new one, amending, and the history. */
/* `onChanged` tells the item page that what it shows about the item (condition, availability) is out of date. */
export function AssessmentsPanel({ item, canWrite, onCreateWork, onChanged }: { item: Target; canWrite: boolean; onCreateWork: () => void; onChanged: () => void }) {
  const shell = useShell();
  const [list, setList] = useState<Assessment[] | null>(null);
  const [lists, setLists] = useState<Lists | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<Assessment | null>(null);
  // Which form is open is kept with its contents, so leaving the page does not lose an unsaved assessment.
  const openKept = useKept<{ amend?: string } | null>(shell.user.id, `assess:open:${item.id}`, null);
  const open = openKept.value;

  const load = useCallback(async () => {
    try {
      setList((await read<{ assessments: Assessment[] }>(`/api/items/${item.id}/assessments?history=1`)).assessments);
      setError(null);
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "Can't reach the Asset Management host.");
      setList((current) => current ?? []);
    }
  }, [item.id]);
  useEffect(() => void load(), [load]);
  // A save that finished after its form was closed and opened again still shows up here.
  useSaveSettled(load);
  const loadLists = useCallback(() => {
    read<{ options: RefOption[] }>("/api/reference?field=functional_condition,physical_condition,required_actions,issue_types,recommendation,priority")
      .then(({ options }) => {
        const of = (field: string) => options.filter((option) => option.field === field);
        setLists({ functional: of("functional_condition"), physical: of("physical_condition"), actions: of("required_actions"), issueTypes: of("issue_types"), recommendations: of("recommendation"), priorities: of("priority") });
      })
      .catch(() => setError("The lists of conditions and findings could not be loaded, so an assessment cannot be recorded yet."));
  }, []);
  useEffect(loadLists, [loadLists]);

  const current = (list ?? []).filter((entry) => entry.current);
  const latest = current[0];
  // The revision the open amendment was started from. It is looked up among ALL revisions: if someone else
  // has amended it meanwhile it is still found, as superseded, and the form must not quietly turn into a new assessment.
  const requested = open?.amend ? (list ?? []).find((entry) => entry.id === open.amend) : undefined;
  const staleAmendment = Boolean(open?.amend && list !== null && !requested?.current);
  const amending = requested?.current ? requested : undefined;
  const replacement = requested ? current.find((entry) => entry.chainId === requested.chainId) : undefined;
  const oldKey = `assess:amend:${open?.amend ?? ""}`;
  const unsettled = useSyncExternalStore(onDrafts, () => getDraft(shell.user.id, `${oldKey}#request`) !== undefined, () => false);

  /** Carries the unsaved amendment over to the revision that replaced the one it was started from. */
  function resumeOn(target: Assessment) {
    // An amendment already being written on the current revision is never overwritten by this one.
    if (getDraft(shell.user.id, `assess:amend:${target.id}`) !== undefined || getDraft(shell.user.id, `assess:amend:${target.id}#request`) !== undefined) {
      shell.toast({ message: "You already have an unsaved amendment of the current revision. Discard this one to go back to it, or finish that one first." });
      return;
    }
    const draft = getDraft(shell.user.id, oldKey);
    if (draft !== undefined) setDraft(shell.user.id, `assess:amend:${target.id}`, draft);
    clearDraft(shell.user.id, oldKey);
    openKept.set({ amend: target.id });
  }
  function discardAmendment() {
    clearDraft(shell.user.id, oldKey);
    openKept.clear();
  }

  /** Opens the work-order form on the Issues and work tab, filled in from the findings. Nothing is created until that form is saved. */
  function createWork(assessment: Assessment) {
    const actions = assessment.actions.filter((action) => action.key !== NO_ACTION);
    const orderKey = `actions:order:${item.id}`;
    // A work order that is already being written, or whose save is not settled, is never overwritten.
    if (getDraft(shell.user.id, orderKey) !== undefined || getDraft(shell.user.id, `${orderKey}#request`) !== undefined) {
      shell.toast({ message: "You already have a work order being written for this item. It has been opened; finish or cancel it before starting one from these findings." });
      setDraft(shell.user.id, `actions:open:${item.id}`, { kind: "order" });
      onCreateWork();
      return;
    }
    setDraft(shell.user.id, orderKey, {
      form: { title: actions.map((action) => action.label).join(", ").slice(0, 160), issueId: "", priorityId: lists?.priorities.find((option) => option.seedKey === "priority.medium")?.id ?? "", ownerId: "", dueDate: "", requiresTest: false, assessmentId: assessment.id },
      actions: actions.map((action) => action.id),
    });
    setDraft(shell.user.id, `actions:open:${item.id}`, { kind: "order" });
    onCreateWork();
  }

  return (
    <div className="stack-lg">
      <section className="card stack" aria-labelledby="assess-latest">
        <div className="section-head">
          <h2 id="assess-latest">Latest assessment</h2>
          {canWrite && lists && !open && (
            <button type="button" className="button primary small" onClick={() => { setSaved(null); openKept.set({}); }}>
              <Icon name="plus" size={16} /> Record an assessment
            </button>
          )}
        </div>
        {error && (
          <p className="notice" role="status">
            <Icon name="info" /> {error}
            <button type="button" className="button quiet" onClick={() => { void load(); loadLists(); }}>
              Try again
            </button>
          </p>
        )}
        {list === null ? (
          <div className="skeleton" role="status" aria-busy="true" aria-label="Loading assessments" />
        ) : !latest ? (
          <p className="muted" data-testid="assessment-latest">Not assessed yet. Until an assessment is recorded, this item&apos;s condition is not known; it is not assumed to be working.</p>
        ) : (
          <div data-testid="assessment-latest" className="stack">
            <p className="muted">
              {latest.ref}
              {latest.revision > 1 ? `, revision ${latest.revision}` : ""}. Assessed {formatDateTime(latest.assessedAt)} by {latest.assessor}.
            </p>
            <AssessmentSummary assessment={latest} total={latest.assessedQuantity ?? item.quantity} />
            <h3>Photos and documents</h3>
            {latest.attachments.length === 0 && <p className="muted">Nothing is attached to this assessment.</p>}
            <AttachmentList assessment={latest} canWrite={canWrite} onChanged={() => void load()} />
            {canWrite && <AttachForm key={latest.chainId} assessment={latest} onChanged={() => void load()} />}
            {latest.assessedQuantity !== null && latest.assessedQuantity !== item.quantity && (
              <p className="notice" role="status">
                <Icon name="warning" /> This record held {latest.assessedQuantity} units when it was assessed and holds {item.quantity} now. Assess the units that are there now.
              </p>
            )}
          </div>
        )}
        {saved && saved.actions.some((action) => action.key !== NO_ACTION) && (
          <p className="saved-note">
            <Icon name="check" />
            <span>Saved {saved.ref}. It lists work that is needed.</span>
            <button type="button" className="button small" onClick={() => createWork(saved)}>
              <Icon name="wrench" size={16} /> Create a work order from these findings
            </button>
          </p>
        )}
      </section>

      {open?.amend && staleAmendment && (
        <section className="card stack" role="alert" data-testid="stale-amendment">
          <h2>The revision you were amending has been replaced</h2>
          <p>
            {requested ? `${requested.ref}, revision ${requested.revision},` : "That assessment"} has been amended since you started. {unsettled ? "What you entered is kept." : "What you entered is kept and has not been saved."}
            {replacement ? ` The current revision is ${replacement.revision}, by ${replacement.assessor}; it is shown below.` : ""}
          </p>
          {unsettled && (
            <AmendmentRecovery
              key={oldKey}
              formKey={oldKey}
              onSaved={(assessment) => {
                setSaved(assessment);
                if (getDraft(shell.user.id, oldKey) === undefined) openKept.clear();
                void load();
                onChanged();
              }}
              onSettled={load}
            />
          )}
          <div className="actions">
            {replacement && (
              <button type="button" className="button primary" onClick={() => resumeOn(replacement)} disabled={unsettled}>
                I have read the current revision. Continue my amendment on it
              </button>
            )}
            <button type="button" className="button quiet" onClick={discardAmendment} disabled={unsettled}>
              Discard my amendment
            </button>
          </div>
        </section>
      )}
      {open && lists && list !== null && (open.amend ? Boolean(amending) : true) && (
        <AssessmentForm
          key={open.amend ?? `new:${item.id}`}
          item={item}
          lists={lists}
          latest={latest}
          amending={amending}
          onCancel={() => openKept.clear()}
          onStale={load}
          onSaved={async (assessment) => {
            openKept.clear();
            setSaved(assessment);
            onChanged();
            shell.toast({ message: amending ? `Amended ${assessment.ref}. The earlier revision is kept in the history.` : `Recorded ${assessment.ref}.` });
            await load();
          }}
        />
      )}

      {list && list.length > 0 && (
        <section className="card stack" aria-labelledby="assess-history">
          <h2 id="assess-history">All assessments ({current.length})</h2>
          <ul className="work-list" data-testid="assessments">
            {list.map((entry) => (
              <li key={entry.id} className="stack" data-current={entry.current || undefined}>
                <div className="transfer-head">
                  <span className="tag plain">{entry.ref}</span>
                  <strong>{formatDateTime(entry.assessedAt)}</strong>
                  <span className="muted">{entry.assessor}</span>
                  {entry.revision > 1 && entry.current && <span className="status-chip" data-tone="info">Revision {entry.revision}: {entry.amendReason}</span>}
                  {!entry.current && <span className="status-chip" data-tone="muted">Revision {entry.revision}, replaced by a later revision</span>}
                </div>
                <AssessmentSummary assessment={entry} total={entry.assessedQuantity ?? item.quantity} />
                {entry.current && entry.id !== latest?.id && <AttachmentList assessment={entry} />}
                {entry.current && entry.workOrders.length > 0 && <p className="muted">Work raised from this assessment: {entry.workOrders.join(", ")}.</p>}
                {entry.current && canWrite && lists && !open && (
                  <div className="actions">
                    <button type="button" className="button small" onClick={() => { setSaved(null); openKept.set({ amend: entry.id }); }} aria-label={`Amend ${entry.ref}`}>
                      <Icon name="pencil" size={16} /> Amend
                    </button>
                    {entry.actions.some((action) => action.key !== NO_ACTION) && (
                      <button type="button" className="button small" onClick={() => createWork(entry)} aria-label={`Create a work order from ${entry.ref}`}>
                        <Icon name="wrench" size={16} /> Create work order
                      </button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function AssessmentForm({ item, lists, latest, amending, onCancel, onSaved, onStale }: { item: Target; lists: Lists; latest?: Assessment; amending?: Assessment; onCancel: () => void; onSaved: (assessment: Assessment) => void; onStale: () => void }) {
  const shell = useShell();
  const key = amending ? `assess:amend:${amending.id}` : `assess:new:${item.id}`;
  const isGroup = item.tracking === "group";
  // A new assessment starts empty: no condition is pre-selected. An amendment starts from what the revision says.
  const fresh: Draft = amending
    ? {
        assessedAt: "", scope: amending.scope ?? "", notes: amending.notes ?? "", recommendationId: amending.recommendationId ?? "", reason: "",
        groups: amending.groups.map((group) => ({ quantity: group.quantity, functionalConditionId: group.functionalId ?? "", physicalConditionId: group.physicalId ?? "", note: group.note ?? "" })),
        actionIds: amending.actions.map((action) => action.id),
        issueTypes: amending.issueTypes.map((type) => ({ id: type.id, evidence: type.evidence ?? "" })),
      }
    : { assessedAt: "", scope: "", notes: "", recommendationId: "", reason: "", groups: [{ quantity: item.quantity, functionalConditionId: "", physicalConditionId: "", note: "" }], actionIds: [], issueTypes: [] };
  const form = useKept<Draft>(shell.user.id, key, fresh);
  const saver = useSaver(shell.user.id, key);
  const [issues, setIssues] = useState<{ path: string; message: string; row?: number }[]>([]);
  const [swapped, setSwapped] = useState<string | null>(null);
  const draft = form.value;
  const set = (change: Partial<Draft>) => form.set({ ...draft, ...change });
  const patchGroup = (index: number, change: Partial<GroupDraft>) => set({ groups: draft.groups.map((group, i) => (i === index ? { ...group, ...change } : group)) });
  const total = draft.groups.reduce((sum, group) => sum + group.quantity, 0);
  const over = total > item.quantity;
  const id = `assess-${amending?.id ?? "new"}`;
  const errorFor = (path: string, row?: number) => issues.find((issue) => issue.path === path && (row === undefined || issue.row === undefined || issue.row === row))?.message;
  // A choice already on the record stays selectable when amending, even if it has since been archived.
  const usable = (options: RefOption[], chosen: string[]) => options.filter((option) => !option.archived || chosen.includes(option.id));
  const keyOf = (options: RefOption[], optionId: string) => options.find((option) => option.id === optionId)?.seedKey;

  /** "No Issue" and "No Action Needed" mean there is nothing else, so choosing one replaces the others, and the form says so. */
  function toggle(kind: "actions" | "issueTypes", option: RefOption, on: boolean) {
    const sole = kind === "actions" ? NO_ACTION : NO_ISSUE;
    const options = kind === "actions" ? lists.actions : lists.issueTypes;
    const chosen = kind === "actions" ? draft.actionIds : draft.issueTypes.map((type) => type.id);
    let next = on ? [...chosen, option.id] : chosen.filter((entry) => entry !== option.id);
    setSwapped(null);
    if (on && option.seedKey === sole && chosen.length > 0) {
      next = [option.id];
      setSwapped(`${option.label} means there is nothing else, so the other choices were cleared.`);
    } else if (on && chosen.some((entry) => keyOf(options, entry) === sole)) {
      const cleared = options.find((entry) => entry.seedKey === sole)!;
      next = next.filter((entry) => entry !== cleared.id);
      setSwapped(`${cleared.label} was cleared, because ${option.label} was chosen.`);
    }
    if (kind === "actions") set({ actionIds: next });
    else set({ issueTypes: next.map((entry) => draft.issueTypes.find((type) => type.id === entry) ?? { id: entry, evidence: "" }) });
  }

  const cancel = () => {
    // Entries are dropped unless a save is unsettled; then they are kept and the form can be opened again.
    if (!saver.discard(form)) shell.toast({ message: "A save of this assessment has not been confirmed yet, so what you entered is kept." });
    onCancel();
  };

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saver.busy || over) return;
    setIssues([]);
    const body = {
      assessedAt: draft.assessedAt ? new Date(draft.assessedAt).toISOString() : null,
      scope: draft.scope, notes: draft.notes, recommendationId: draft.recommendationId || null,
      groups: draft.groups.map((group) => ({ quantity: group.quantity, functionalConditionId: group.functionalConditionId || null, physicalConditionId: group.physicalConditionId || null, note: group.note })),
      actionIds: draft.actionIds,
      issueTypes: draft.issueTypes.map((type) => ({ id: type.id, evidence: type.evidence || null })),
    };
    const outcome = amending
      ? await saver.save<{ assessment: Assessment }>("assessment.amend", { id: amending.id, reason: draft.reason, ...body }, form)
      : await saver.save<{ assessment: Assessment }>("assessment.create", { itemId: item.id, ...body }, form);
    if (outcome.ok) {
      if (outcome.keptNewer) {
        // More was entered while the save was on its way. It is still in the form, unsaved; the list shows what was saved.
        shell.toast({ message: `Saved ${outcome.result.assessment.ref}. What you entered after pressing Save is still in the form and has not been saved.` });
        onStale();
      } else onSaved(outcome.result.assessment);
      return;
    }
    if (outcome.failure instanceof ApiError) {
      setIssues(outcome.failure.issues);
      if (outcome.failure.code === "VERSION_CONFLICT" || outcome.failure.code === "EARLIER_SAVE") onStale();
      // Move to the first field the host refused, so the message is read where it applies.
      const first = outcome.failure.issues[0];
      const target = first && event.currentTarget ? document.querySelector<HTMLElement>(`#${id}-form [data-field="${first.path}"]`) : null;
      target?.focus();
    }
  }

  return (
    <form onSubmit={submit} className="card stack" noValidate id={`${id}-form`} data-testid="assessment-form">
      <h2>{amending ? `Amend ${amending.ref}` : `Assess ${item.name}`}</h2>
      <p className="muted">
        <span className="tag small">{item.tag}</span> {item.name}
        {isGroup ? `, ${item.quantity} units` : ""}.{" "}
        {latest ? `Last assessed ${formatDateTime(latest.assessedAt)} by ${latest.assessor}.` : "Not assessed before."} Leave anything you did not check empty: it is shown as not recorded.
      </p>
      {amending && (
        <div className="field">
          <label className="label" htmlFor={`${id}-reason`}>
            Why is it being amended?
          </label>
          <input id={`${id}-reason`} data-field="reason" type="text" value={draft.reason} onChange={(event) => set({ reason: event.target.value })} autoComplete="off" aria-invalid={Boolean(errorFor("reason")) || undefined} aria-describedby={`${id}-reason-hint`} />
          <span className="hint" id={`${id}-reason-hint`}>
            The revision as it stands is kept in the history. {errorFor("reason")}
          </span>
        </div>
      )}
      <div className="form-grid">
        <div className="field">
          <label className="label" htmlFor={`${id}-at`}>
            When it was assessed
          </label>
          <input id={`${id}-at`} data-field="assessedAt" type="datetime-local" value={draft.assessedAt} onChange={(event) => set({ assessedAt: event.target.value })} aria-describedby={`${id}-at-hint`} />
          <span className="hint" id={`${id}-at-hint`}>
            {amending ? "Leave empty to keep the original time." : "Leave empty for now."} {errorFor("assessedAt")}
          </span>
        </div>
        <div className="field">
          <label className="label" htmlFor={`${id}-scope`}>
            What was inspected or tested
          </label>
          <input id={`${id}-scope`} type="text" value={draft.scope} onChange={(event) => set({ scope: event.target.value })} autoComplete="off" placeholder="For example: powered on, ran the self-test" />
        </div>
      </div>

      {draft.groups.map((group, index) => (
        <fieldset key={index} className="observe-group">
          <legend className="label">{isGroup ? `Group ${index + 1}` : "Condition"}</legend>
          {isGroup && (
            <div className="field">
              <label className="label" htmlFor={`${id}-q${index}`}>
                How many units
              </label>
              <Stepper id={`${id}-q${index}`} value={group.quantity} min={1} onChange={(quantity) => patchGroup(index, { quantity })} invalid={over} />
            </div>
          )}
          <div className="form-grid">
            <div className="field">
              <label className="label" htmlFor={`${id}-f${index}`}>
                Does it work?
              </label>
              <select id={`${id}-f${index}`} data-field="functionalConditionId" value={group.functionalConditionId} onChange={(event) => patchGroup(index, { functionalConditionId: event.target.value })} aria-describedby={`${id}-f${index}-hint`}>
                <option value="">Not recorded</option>
                {usable(lists.functional, [group.functionalConditionId]).map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
              <span className="hint" id={`${id}-f${index}-hint`}>
                {lists.functional.find((option) => option.id === group.functionalConditionId)?.description ?? "Untested means no test was done. Unknown means there is not enough evidence to say."} {errorFor("functionalConditionId", index)}
              </span>
            </div>
            <div className="field">
              <label className="label" htmlFor={`${id}-p${index}`}>
                Physical condition
              </label>
              <select id={`${id}-p${index}`} data-field="physicalConditionId" value={group.physicalConditionId} onChange={(event) => patchGroup(index, { physicalConditionId: event.target.value })} aria-describedby={`${id}-p${index}-hint`}>
                <option value="">Not recorded</option>
                {usable(lists.physical, [group.physicalConditionId]).map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
              <span className="hint" id={`${id}-p${index}-hint`}>
                {lists.physical.find((option) => option.id === group.physicalConditionId)?.description ?? "How it looks. This does not decide whether it works."} {errorFor("physicalConditionId", index)}
              </span>
            </div>
          </div>
          <div className="field">
            <label className="label" htmlFor={`${id}-n${index}`}>
              Note (optional)
            </label>
            <input id={`${id}-n${index}`} type="text" value={group.note} onChange={(event) => patchGroup(index, { note: event.target.value })} autoComplete="off" />
          </div>
          {isGroup && draft.groups.length > 1 && (
            <button type="button" className="button quiet small start" onClick={() => set({ groups: draft.groups.filter((_, i) => i !== index) })}>
              Remove this group
            </button>
          )}
        </fieldset>
      ))}
      {isGroup && (
        <>
          <button type="button" className="button small start" onClick={() => set({ groups: [...draft.groups, { quantity: Math.max(1, item.quantity - total), functionalConditionId: "", physicalConditionId: "", note: "" }] })} disabled={total >= item.quantity || draft.groups.length >= 20}>
            <Icon name="plus" size={16} /> Add a group in a different condition
          </button>
          <p className={over ? "balance-preview bad" : "balance-preview"} role="status">
            {over ? `These groups add up to ${total}, but there are only ${item.quantity}.` : `${total} of ${item.quantity} units covered${total < item.quantity ? `, ${item.quantity - total} not assessed` : ""}`}
          </p>
        </>
      )}

      <fieldset className="field">
        <legend className="label">Issue types (choose all that apply)</legend>
        <div className="check-grid" data-field="issueTypes" tabIndex={-1}>
          {usable(lists.issueTypes, draft.issueTypes.map((type) => type.id)).map((option) => (
            <label key={option.id} className="choice" title={option.description ?? undefined}>
              <input type="checkbox" checked={draft.issueTypes.some((type) => type.id === option.id)} onChange={(event) => toggle("issueTypes", option, event.target.checked)} />
              {option.label}
            </label>
          ))}
        </div>
        {draft.issueTypes.filter((type) => keyOf(lists.issueTypes, type.id) !== NO_ISSUE).map((type) => (
          <div className="field" key={type.id}>
            <label className="label" htmlFor={`${id}-e-${type.id}`}>
              {lists.issueTypes.find((option) => option.id === type.id)?.label}: how sure
            </label>
            <select id={`${id}-e-${type.id}`} value={type.evidence} onChange={(event) => set({ issueTypes: draft.issueTypes.map((entry) => (entry.id === type.id ? { ...entry, evidence: event.target.value as "" | "suspected" | "confirmed" } : entry)) })}>
              <option value="">Not recorded</option>
              <option value="suspected">Suspected</option>
              <option value="confirmed">Confirmed</option>
            </select>
          </div>
        ))}
        {errorFor("issueTypes") && <span className="error-text">{errorFor("issueTypes")}</span>}
      </fieldset>

      <fieldset className="field">
        <legend className="label">Actions needed (choose all that apply)</legend>
        <div className="check-grid" data-field="actionIds" tabIndex={-1}>
          {usable(lists.actions, draft.actionIds).map((option) => (
            <label key={option.id} className="choice" title={option.description ?? undefined}>
              <input type="checkbox" checked={draft.actionIds.includes(option.id)} onChange={(event) => toggle("actions", option, event.target.checked)} />
              {option.label}
            </label>
          ))}
        </div>
        <span className="hint">These say what work is needed, not that it has been done. No Action Needed and No Issue cannot be combined with other choices.</span>
        {errorFor("actionIds") && <span className="error-text">{errorFor("actionIds")}</span>}
      </fieldset>
      {swapped && (
        <p className="notice plain" role="status">
          <Icon name="info" /> {swapped}
        </p>
      )}

      <div className="form-grid">
        <div className="field">
          <label className="label" htmlFor={`${id}-rec`}>
            Recommendation
          </label>
          <select id={`${id}-rec`} data-field="recommendationId" value={draft.recommendationId} onChange={(event) => set({ recommendationId: event.target.value })} aria-describedby={`${id}-rec-hint`}>
            <option value="">Not recorded</option>
            {usable(lists.recommendations, [draft.recommendationId]).map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
          <span className="hint" id={`${id}-rec-hint`}>
            Advice for whoever decides. It does not change the item or order any work.
          </span>
        </div>
        <div className="field">
          <label className="label" htmlFor={`${id}-notes`}>
            Evidence and notes
          </label>
          <input id={`${id}-notes`} data-field="notes" type="text" value={draft.notes} onChange={(event) => set({ notes: event.target.value })} autoComplete="off" aria-invalid={Boolean(errorFor("notes")) || undefined} />
          {errorFor("notes") && <span className="error-text">{errorFor("notes")}</span>}
        </div>
      </div>

      {saver.state === "earlier" && saver.problem}
      {saver.state !== "earlier" && (saver.error || issues.length > 0) && (
        <div className="error-text" role="alert" data-field="groups" tabIndex={-1}>
          <p>{issues.length > 1 ? `${issues.length} things need correcting:` : (issues[0]?.message ?? saver.error)}</p>
          {issues.length > 1 && (
            <ul className="bullets">
              {issues.map((issue, index) => (
                <li key={index}>{issue.message}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="actions">
        <button type="submit" className="button primary" disabled={saver.busy || over}>
          {saver.busy ? "Saving…" : amending ? "Save as a new revision" : "Save assessment"}
        </button>
        <button type="button" className="button quiet" onClick={cancel} disabled={saver.busy}>
          {!form.dirty ? "Cancel" : saver.canDiscard ? "Discard and close" : "Close and keep what I entered"}
        </button>
      </div>
    </form>
  );
}

export { saveFailureText };
/**
 * Settles a save of an amendment whose form can no longer be shown, because the revision it was made on has
 * been replaced (possibly by that very save). It sends again exactly the request that was sent, under the
 * same identity, so the host answers with what happened to it: nothing is rebuilt from the newer revision.
 */
function AmendmentRecovery({ formKey, onSaved, onSettled }: { formKey: string; onSaved: (assessment: Assessment) => void; onSettled: () => void }) {
  const shell = useShell();
  const saver = useSaver(shell.user.id, formKey);
  const userId = shell.user.id;
  async function check() {
    const kept = {
      raw: () => getDraft(userId, formKey),
      clear: () => clearDraft(userId, formKey),
      clearIf: (submitted: unknown) => (getDraft(userId, formKey) === submitted ? (clearDraft(userId, formKey), true) : false),
    };
    const outcome = await saver.retry<{ assessment: Assessment }>(kept);
    if (!outcome) return;
    if (outcome.ok) {
      shell.toast({ message: `Your amendment had been saved, as ${outcome.result.assessment.ref}, revision ${outcome.result.assessment.revision}.${outcome.keptNewer ? " What you typed after saving is still here, unsaved." : ""}` });
      onSaved(outcome.result.assessment);
    } else if (!(outcome.failure instanceof ApiError && outcome.failure.code === "EARLIER_SAVE")) {
      if (getDraft(userId, `${formKey}#request`) === undefined) shell.toast({ message: `Your amendment was not saved: ${saveFailureText(outcome.failure)} What you entered is kept.` });
      onSettled();
    }
  }
  return (
    <div className="stack" data-testid="amendment-recovery">
      {saver.state === "earlier" ? (
        saver.problem
      ) : (
        <>
          <p>It is not known yet whether your own save of this amendment went through. It may be the amendment that replaced the revision. Check before doing anything else: exactly the same request is sent, so it cannot be applied twice.</p>
          <div className="actions">
            <button type="button" className="button primary" onClick={() => void check()} disabled={saver.busy}>
              {saver.busy ? "Checking…" : "Check whether my amendment was saved"}
            </button>
          </div>
        </>
      )}
    </div>
  );
}