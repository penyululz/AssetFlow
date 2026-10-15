"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, definitelyRejected, newRequestId, read, write } from "@/lib/client/api";
import { saveFailureText, useKept, useSaver, useSaveSettled } from "@/lib/client/save";
import { formatDate, formatDateTime } from "@/lib/client/format";
import type { ChecklistAnswer, RefOption, RevisionMeta, WeekReport, WorkOrder } from "@/lib/client/types";
import { COMPLETED, TRANSITIONS } from "@/lib/client/work-status";
import { todayIn } from "@/lib/domain/weeks";
import { StepForm } from "./ActionsScreen";
import { useShell } from "./AppShell";
import { Icon } from "./Icon";
import { ReportView } from "./ReportsScreen";

type Loaded = { report: WeekReport; revisions: RevisionMeta[] };
export type StepProps = { labId: string; friday: string; editable: boolean; ensureInspection: () => Promise<string>; goTo: (step: 1 | 2 | 3 | 4) => void; onChanged: () => void };

const failureText = saveFailureText;
const ACTIVITY: Record<string, string> = {
  issue_raised: "Issue reported", issue_partly_resolved: "Issue partly resolved", issue_resolved: "Issue resolved", issue_reopened: "Issue reopened",
  work_created: "Work order created", work_progress: "Work order updated", work_completed: "Work completed", work_cancelled: "Work cancelled", work_reopened: "Work reopened",
};

/** The week's report as it stands, shared by steps 2 to 4. */
function useReport(labId: string, friday: string) {
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loads = useRef(0);
  const load = useCallback(async () => {
    const mine = ++loads.current;
    try {
      const loaded = await read<Loaded>(`/api/labs/${labId}/week/${friday}/report`);
      if (mine !== loads.current) return;
      setData(loaded);
      setError(null);
    } catch (failure) {
      if (mine === loads.current) setError(failureText(failure));
    }
  }, [labId, friday]);
  useEffect(() => void load(), [load]);
  useSaveSettled(load);
  return { data, error, load };
}

function Loading({ error, retry }: { error: string | null; retry: () => void }) {
  return error ? (
    <p className="notice" role="status">
      <Icon name="info" /> {error}
      <button type="button" className="button quiet" onClick={retry}>
        Try again
      </button>
    </p>
  ) : (
    <div className="skeleton" role="status" aria-busy="true" aria-label="Loading" />
  );
}

/**
 * The work orders open now in this site, with the status they have now, so they can be moved on from the
 * weekly report without going to Issues and work orders. The report itself lists them as they were at the
 * end of the week. The list comes 100 at a time, like the Actions screen: beyond that, use Actions.
 */
function useLiveOrders(labId: string) {
  const [orders, setOrders] = useState<WorkOrder[] | null>(null);
  const [statuses, setStatuses] = useState<RefOption[]>([]);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      const [found, options] = await Promise.all([
        read<{ workOrders: WorkOrder[] }>(`/api/workorders?lab=${labId}&open=1`),
        read<{ options: RefOption[] }>("/api/reference?field=work_status"),
      ]);
      setOrders(found.workOrders);
      setStatuses(options.options);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [labId]);
  useEffect(() => void load(), [load]);
  const labelOf = (key: string) => statuses.find((option) => option.seedKey === key)?.label ?? key;
  return { orders, failed, load, labelOf };
}

/** Step 2: what is open in this lab, and an explicit "nothing to report" when there is nothing. */
export function MaintenanceStep({ labId, friday, editable, ensureInspection, goTo, onChanged }: StepProps) {
  const shell = useShell();
  const { data, error, load } = useReport(labId, friday);
  const live = useLiveOrders(labId);
  const [busy, setBusy] = useState(false);
  const [changing, setChanging] = useState<{ id: string; to: string } | null>(null);
  if (!data) return <Loading error={error} retry={load} />;
  const canWrite = shell.summary.canAddItems;
  const weekOver = friday < todayIn();
  const { report } = data;
  const activity = report.activity ?? [];
  // Work finished or an issue resolved during the week is still something that happened this week.
  const nothingOpen = report.issues.length === 0 && report.workOrders.length === 0 && activity.length === 0;

  async function declare(noIncidents: boolean) {
    setBusy(true);
    try {
      await write("inspection.declare", { inspectionId: await ensureInspection(), noIncidents }, newRequestId());
      await load();
      onChanged();
    } catch (failure) {
      shell.toast({ message: failureText(failure) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack-lg">
      <section className="card stack" aria-labelledby="step2-title">
        <h2 id="step2-title">Maintenance and incidents</h2>
        <p className="muted">
          Problems and work in this site as of the week ending {formatDate(friday)}. Issues stay here, with their original date, until someone records that they are resolved.
        </p>
        {nothingOpen ? (
          <label className="choice">
            <input type="checkbox" checked={report.noIncidentsDeclared} disabled={!editable || busy} onChange={(event) => void declare(event.target.checked)} />
            I confirm there was no maintenance and no incident to report this week
          </label>
        ) : (
          <p>
            At the end of this week: <strong>{report.issues.length}</strong> open {report.issues.length === 1 ? "issue" : "issues"} and <strong>{report.workOrders.length}</strong> open work {report.workOrders.length === 1 ? "order" : "orders"}.
            During the week: <strong>{activity.length}</strong> recorded {activity.length === 1 ? "event" : "events"}.
          </p>
        )}
        <div className="actions">
          <Link className="button" href="/actions">
            <Icon name="wrench" /> Open Actions to update them
          </Link>
          <button type="button" className="button quiet" onClick={() => goTo(1)}>
            Report a new issue from an item in step 1
          </button>
        </div>
      </section>
      {activity.length > 0 && (
        <section className="card stack" aria-labelledby="step2-activity">
          <h3 id="step2-activity">During this week</h3>
          <ul className="resolution-list" data-testid="week-activity">
            {activity.map((line, index) => (
              <li key={index}>
                <strong>
                  {ACTIVITY[line.kind] ?? line.kind}: {line.ref}
                </strong>{" "}
                <span className="muted">
                  {line.tag} {line.itemName}. {line.text}. {formatDate(line.on)}
                  {line.by ? `, ${line.by}` : ""}.
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {report.issues.length > 0 && (
        <section className="card stack" aria-labelledby="step2-issues">
          <h3 id="step2-issues">Open issues</h3>
          <ul className="resolution-list">
            {report.issues.map((issue) => (
              <li key={issue.ref}>
                <strong>
                  {issue.ref} {issue.summary}
                </strong>{" "}
                <span className="muted">
                  {issue.tag} {issue.itemName}. First noticed {formatDate(issue.firstIdentified)} ({issue.ageDays} days). {issue.outstanding} of {issue.affected} outstanding.
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {report.workOrders.length > 0 && (
        <section className="card stack" aria-labelledby="step2-orders">
          <h3 id="step2-orders">Open work orders</h3>
          {canWrite && (
            <p className="hint">
              Move a work order on here, the same way as under Issues and work orders.
              {weekOver ? " A change counts from today: this week's report keeps the status each work order had at the end of the week." : ""}
            </p>
          )}
          {canWrite && live.failed && (
            <p className="notice plain" role="status">
              <Icon name="info" /> The current status of these work orders could not be loaded, so they cannot be changed here.{" "}
              <button type="button" className="button quiet" onClick={() => void live.load()}>
                Try again
              </button>
            </p>
          )}
          <ul className="resolution-list" data-testid="step2-work-orders">
            {report.workOrders.map((order) => {
              const now = live.orders?.find((entry) => entry.ref === order.ref);
              const steps = now?.statusKey ? (TRANSITIONS[now.statusKey] ?? []) : [];
              return (
                <li key={order.ref} data-ref={order.ref}>
                  <strong>
                    {order.ref} {order.title}
                  </strong>{" "}
                  <span className="muted">
                    {order.tag} {order.itemName}. {order.priority} priority, {order.status}. Owner: {order.owner ?? "not assigned"}. Due: {order.dueDate ? formatDate(order.dueDate) : "no date set"}
                    {order.overdue ? " (overdue)" : ""}.
                  </span>
                  {now && now.status !== order.status && <span> Now: {now.status}.</span>}
                  {canWrite && now && (changing?.id === now.id ? (
                    <StepForm
                      order={now}
                      to={changing.to}
                      toLabel={live.labelOf(changing.to)}
                      onCancel={() => setChanging(null)}
                      onStale={() => void live.load()}
                      onSaved={(saved) => {
                        setChanging(null);
                        shell.toast({ message: `${saved.ref} is now ${saved.status}.` });
                        void Promise.all([load(), live.load()]);
                        onChanged();
                      }}
                    />
                  ) : (
                    steps.length > 0 && (
                      <div className="actions" role="group" aria-label={`Change the status of ${order.ref}`}>
                        {steps.map((to) => (
                          <button key={to} type="button" className={to === COMPLETED ? "button small primary" : "button small"} onClick={() => setChanging({ id: now.id, to })}>
                            {to === COMPLETED ? "Complete" : live.labelOf(to)}
                          </button>
                        ))}
                      </div>
                    )
                  ))}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

/** Step 3: the lab's checklist for this week. Each answer is saved on its own. */
export function ChecklistStep({ labId, friday, editable, ensureInspection, onChanged }: StepProps) {
  const { data, error, load } = useReport(labId, friday);
  const [replaced, setReplaced] = useState(false);
  if (!data) return <Loading error={error} retry={load} />;
  const checklist = data.report.checklist;
  if (!checklist) {
    return (
      <section className="card stack">
        <h2>Checklists</h2>
        <p className="muted">No checklist is set up for this site, so there is nothing to answer here. An administrator can add one under Checklists.</p>
      </section>
    );
  }
  const answered = checklist.items.filter((item) => item.result !== null).length;
  return (
    <section className="card stack" aria-labelledby="step3-title">
      <h2 id="step3-title">Checklists</h2>
      <p className="muted" data-testid="checklist-progress">
        {checklist.name}, version {checklist.version}. {answered} of {checklist.items.length} answered.
      </p>
      {replaced && (
        <p className="notice" role="alert">
          <Icon name="info" /> The checklist was changed while you had it open. The questions below are the current ones. Your answer to the earlier version was not saved: answer the question shown now.
        </p>
      )}
      <ul className="check-list" data-testid="checklist">
        {checklist.items.map((item) => (
          <CheckRow
            // A different checklist version is a different set of questions, so its rows start afresh.
            key={`${checklist.templateId}:${item.key}`}
            item={item}
            templateId={checklist.templateId}
            draftKey={`check:${labId}:${friday}:${checklist.templateId}:${item.key}`}
            editable={editable}
            ensureInspection={ensureInspection}
            onSaved={async () => {
              await load();
              onChanged();
            }}
            onReplaced={async () => {
              setReplaced(true);
              await load();
            }}
          />
        ))}
      </ul>
    </section>
  );
}

const RESULT_LABEL = { pass: "Pass", fail: "Fail", na: "Not applicable" } as const;
type AnswerDraft = { result: ChecklistAnswer["result"]; note: string; base: number };

function CheckRow({ item, templateId, draftKey, editable, ensureInspection, onSaved, onReplaced }: { item: ChecklistAnswer; templateId: string; draftKey: string; editable: boolean; ensureInspection: () => Promise<string>; onSaved: () => Promise<void>; onReplaced: () => Promise<void> }) {
  const shell = useShell();
  const version = item.version ?? 0;
  // Unsaved answers are kept under the week, the checklist version and the question, so moving to another step and back does not lose them.
  const form = useKept<AnswerDraft>(shell.user.id, draftKey, { result: item.result, note: item.note ?? "", base: version });
  const saver = useSaver(shell.user.id, draftKey);
  const { result, note } = form.value;
  const dirty = form.dirty && (result !== item.result || note !== (item.note ?? ""));
  // Someone else answered after this draft was started. Their answer is shown; nothing is replaced until this person chooses to.
  const overtaken = dirty && form.value.base !== version;
  const id = `check-${item.key}`;
  const change = (next: Partial<AnswerDraft>) => form.set({ result, note, base: form.dirty ? form.value.base : version, ...next });

  async function save(next = result, text = note) {
    if (!next || saver.busy) return;
    // What is being submitted. Anything typed while the save is on its way makes a newer draft, which is kept.
    const submitted = form.raw();
    // Opening the week (if it is not open yet) happens inside the same attempt, so a second click cannot start another.
    const outcome = await saver.save("inspection.answer", async () => ({ inspectionId: await ensureInspection(), templateId, itemKey: item.key, expectedVersion: version, result: next, note: text }));
    if (outcome.ok) {
      // Reload first, then drop the draft, so the saved answer is on screen the whole time.
      await onSaved();
      form.clearIf(submitted);
      return;
    }
    const code = outcome.failure instanceof ApiError ? outcome.failure.code : "";
    if (code === "CHECKLIST_CHANGED") {
      form.clear(); // the question this answered no longer exists
      await onReplaced();
    } else if (code === "VERSION_CONFLICT" || code === "EARLIER_SAVE") {
      await onSaved(); // show what is saved now; the unsaved answer stays in the form
    }
  }

  return (
    <li>
      <form
        className="stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <fieldset className="segmented" disabled={!editable}>
          <legend className="label">
            {item.text} {!item.required && <span className="muted">(optional)</span>}
          </legend>
          {(["pass", "fail", "na"] as const).map((value) => (
            <label key={value}>
              <input
                type="radio"
                name={id}
                checked={result === value}
                onChange={() => {
                  change({ result: value });
                  // A pass needs nothing else, so it is saved at once. Fail and Not applicable wait for the note.
                  if (value === "pass") void save("pass");
                }}
              />
              <span>{RESULT_LABEL[value]}</span>
            </label>
          ))}
        </fieldset>
        {(result === "fail" || result === "na") && (
          <div className="field">
            <label className="label" htmlFor={`${id}-note`}>
              {result === "fail" ? "What failed" : "Why it does not apply"}
            </label>
            <input id={`${id}-note`} type="text" value={note} onChange={(event) => change({ note: event.target.value })} autoComplete="off" disabled={!editable} />
          </div>
        )}
        {overtaken && (
          <p className="notice" role="alert">
            <Icon name="info" /> {item.checkedBy ?? "Someone else"} answered this after you started: {item.result ? RESULT_LABEL[item.result] : "no answer"}
            {item.note ? ` (${item.note})` : ""}. Your answer here is not saved. Save it to replace theirs, or discard it.
          </p>
        )}
        {saver.problem}
        <p className="save-state" data-state={saver.error ? "failed" : dirty ? "unsaved" : item.result ? "saved" : undefined} aria-live="polite">
          {saver.busy ? "Saving…" : dirty ? "Not saved yet" : item.result && item.checkedBy && item.checkedAt ? `Saved. ${item.checkedBy}, ${formatDateTime(item.checkedAt)}` : "Not answered"}
        </p>
        {editable && (dirty || result === "fail" || result === "na") && (
          <div className="actions">
            <button type="submit" className="button small primary" disabled={saver.busy || !dirty}>
              {overtaken ? "Replace with my answer" : "Save answer"}
            </button>
            {dirty && (
              <button
                type="button"
                className="button small quiet"
                disabled={!saver.canDiscard}
                onClick={() => {
                  saver.discard(form);
                }}
              >
                Discard my change
              </button>
            )}
          </div>
        )}
        {/* A pass saves itself, but the form still has a real submit control for keyboards and assistive technology. */}
        {editable && !dirty && result !== "fail" && result !== "na" && (
          <button type="submit" className="visually-hidden" tabIndex={-1} aria-hidden="true">
            Save answer
          </button>
        )}
      </form>
    </li>
  );
}
const STEP_NAME = { 1: "Inspect", 2: "Maintenance and incidents", 3: "Checklists" } as const;

/** Step 4: the report as it would be submitted, everything still missing, and the Submit button. */
export function PreviewStep({ labId, friday, editable, ensureInspection, goTo, onChanged }: StepProps) {
  const shell = useShell();
  const { data, error, load } = useReport(labId, friday);
  const submitKey = `submit:${labId}:${friday}`;
  // What was sent is kept until the host has answered, so a retry is the same request and cannot be turned into a different one.
  const sent = useKept<{ inspectionId: string; expectedVersion: number; previewToken: string } | null>(shell.user.id, submitKey, null);
  const saver = useSaver(shell.user.id, submitKey);
  const busy = saver.busy;
  const [notice, setNotice] = useState<string | null>(null);
  if (!data) return <Loading error={error} retry={load} />;
  const { report, revisions } = data;
  const status = report.inspection?.status ?? "draft";
  const latest = revisions[0];

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setNotice(null);
    let payload = sent.value;
    if (!payload) {
      if (!report.inspection || !report.token) {
        // Nothing has been recorded for this week yet, so there is no report to submit. Open it and show it first.
        try {
          await ensureInspection();
        } catch (failure) {
          saver.setError(failureText(failure));
        }
        await load();
        return;
      }
      // Exactly what is on the screen is what is submitted: this version and this content, not a fresher one.
      payload = { inspectionId: report.inspection.id, expectedVersion: report.inspection.version, previewToken: report.token };
      sent.set(payload);
    }
    const outcome = await saver.save("inspection.submit", payload);
    if (outcome.ok) {
      sent.clear();
      shell.toast({ message: `Submitted ${report.ref} for review.` });
    } else if (definitelyRejected(outcome.failure) || (outcome.failure instanceof ApiError && outcome.failure.code === "EARLIER_SAVE")) {
      sent.clear(); // the host refused it, so the next attempt is a new request for the report as it is then
      const code = outcome.failure instanceof ApiError ? outcome.failure.code : "";
      if (code === "VERSION_CONFLICT" || code === "PREVIEW_CHANGED") setNotice("The report below is now the latest. Read it again, then press Submit if it is right.");
    }
    await load();
    onChanged();
  }
  return (
    <div className="stack-lg">
      {status === "submitted" && latest && (
        <p className="notice plain" data-testid="week-status">
          <Icon name="clock" /> Submitted by {latest.submittedBy}, {formatDateTime(latest.submittedAt)}. Waiting for review. <Link href={`/reports/${latest.inspectionId}?revision=${latest.revision}`}>Open the submitted report</Link>
        </p>
      )}
      {status === "approved" && latest && (
        <p className="saved-note" data-testid="week-status">
          <Icon name="check" />
          <span>
            Approved by {latest.reviewer}. <Link href={`/reports/${latest.inspectionId}?revision=${latest.revision}`}>Open the approved report</Link>
          </span>
        </p>
      )}
      {status === "returned" && latest && (
        <p className="notice" data-testid="week-status">
          <Icon name="info" /> Returned for changes by {latest.reviewer}: {latest.comment} Make the changes, then submit again.
        </p>
      )}

      {editable && (
        <form onSubmit={submit} className="card stack" noValidate>
          <h2>Before you submit</h2>
          {report.blockers.length === 0 ? (
            <p className="saved-note">
              <Icon name="check" />
              <span>Everything needed is in place.</span>
            </p>
          ) : (
            <>
              <p>
                <strong>{report.blockers.length}</strong> {report.blockers.length === 1 ? "thing needs" : "things need"} completing first:
              </p>
              <ul className="gap-list" data-testid="blockers">
                {report.blockers.map((gap, index) => (
                  <li key={index}>
                    <Icon name="warning" size={16} />
                    <span>{gap.message}</span>
                    <button type="button" className="button quiet small" onClick={() => goTo(gap.step)}>
                      Go to {STEP_NAME[gap.step]}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {report.warnings.length > 0 && (
            <>
              <h3>Worth a look (these do not stop you submitting)</h3>
              <ul className="gap-list">
                {report.warnings.map((gap, index) => (
                  <li key={index}>
                    <Icon name="info" size={16} />
                    <span>{gap.message}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {saver.problem}
          {notice && (
            <p className="notice plain" role="status">
              <Icon name="info" /> {notice}
            </p>
          )}
          <div className="actions">
            <button type="submit" className="button primary large" disabled={busy || report.blockers.length > 0}>
              {busy ? "Submitting…" : status === "returned" ? "Submit again for review" : "Submit for review"}
            </button>
          </div>
          <p className="hint">Submitting stores this report as it is now and sends it to an approver. It cannot be edited afterwards unless it is returned to you.</p>
        </form>
      )}

      <ReportView report={report} />
    </div>
  );
}
