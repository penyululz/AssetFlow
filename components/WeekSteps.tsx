"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, newRequestId, read, write } from "@/lib/client/api";
import { formatDate, formatDateTime } from "@/lib/client/format";
import type { ChecklistAnswer, RevisionMeta, WeekReport } from "@/lib/client/types";
import { useShell } from "./AppShell";
import { Icon } from "./Icon";
import { ReportView } from "./ReportsScreen";

type Loaded = { report: WeekReport; revisions: RevisionMeta[] };
export type StepProps = { labId: string; friday: string; editable: boolean; ensureInspection: () => Promise<string>; goTo: (step: 1 | 2 | 3 | 4) => void; onChanged: () => void };

const failureText = (error: unknown) =>
  error instanceof ApiError ? (error.issues[0]?.message ?? error.message) : "Could not confirm whether this was saved. Try again: the same request is sent, so it cannot be applied twice.";

/** The week's report as it stands, shared by steps 2 to 4. */
function useReport(labId: string, friday: string) {
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await read<Loaded>(`/api/labs/${labId}/week/${friday}/report`));
      setError(null);
    } catch (failure) {
      setError(failureText(failure));
    }
  }, [labId, friday]);
  useEffect(() => void load(), [load]);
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
    <div className="skeleton" aria-busy="true" aria-label="Loading" />
  );
}

/** Step 2: what is open in this lab, and an explicit "nothing to report" when there is nothing. */
export function MaintenanceStep({ labId, friday, editable, ensureInspection, goTo, onChanged }: StepProps) {
  const shell = useShell();
  const { data, error, load } = useReport(labId, friday);
  const [busy, setBusy] = useState(false);
  if (!data) return <Loading error={error} retry={load} />;
  const { report } = data;
  const nothingOpen = report.issues.length === 0 && report.workOrders.length === 0;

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
          Problems and work in this lab as of the week ending {formatDate(friday)}. Issues stay here, with their original date, until someone records that they are resolved.
        </p>
        {nothingOpen ? (
          <label className="choice">
            <input type="checkbox" checked={report.noIncidentsDeclared} disabled={!editable || busy} onChange={(event) => void declare(event.target.checked)} />
            I confirm there was no maintenance and no incident to report this week
          </label>
        ) : (
          <p>
            <strong>{report.issues.length}</strong> open {report.issues.length === 1 ? "issue" : "issues"} and <strong>{report.workOrders.length}</strong> open work {report.workOrders.length === 1 ? "order" : "orders"}.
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
          <ul className="resolution-list">
            {report.workOrders.map((order) => (
              <li key={order.ref}>
                <strong>
                  {order.ref} {order.title}
                </strong>{" "}
                <span className="muted">
                  {order.tag} {order.itemName}. {order.priority} priority, {order.status}. Owner: {order.owner ?? "not assigned"}. Due: {order.dueDate ? formatDate(order.dueDate) : "no date set"}
                  {order.overdue ? " (overdue)" : ""}.
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** Step 3: the lab's checklist for this week. Each answer is saved on its own. */
export function ChecklistStep({ labId, friday, editable, ensureInspection, onChanged }: StepProps) {
  const { data, error, load } = useReport(labId, friday);
  if (!data) return <Loading error={error} retry={load} />;
  const checklist = data.report.checklist;
  if (!checklist) {
    return (
      <section className="card stack">
        <h2>Checklists</h2>
        <p className="muted">No checklist is set up for this lab, so there is nothing to answer here. An administrator can add one under Checklists.</p>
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
      <ul className="check-list" data-testid="checklist">
        {checklist.items.map((item) => (
          <CheckRow
            key={item.key}
            item={item}
            editable={editable}
            ensureInspection={ensureInspection}
            onSaved={async () => {
              await load();
              onChanged();
            }}
          />
        ))}
      </ul>
    </section>
  );
}

function CheckRow({ item, editable, ensureInspection, onSaved }: { item: ChecklistAnswer; editable: boolean; ensureInspection: () => Promise<string>; onSaved: () => Promise<void> }) {
  const [result, setResult] = useState(item.result);
  const [note, setNote] = useState(item.note ?? "");
  const [state, setState] = useState<"idle" | "saving" | "failed">("idle");
  const [message, setMessage] = useState<string | null>(null);
  const requestId = useRef(newRequestId());
  const dirty = result !== item.result || note !== (item.note ?? "");
  const id = `check-${item.key}`;

  async function save(next = result) {
    if (!next) return;
    setState("saving");
    setMessage(null);
    try {
      await write("inspection.answer", { inspectionId: await ensureInspection(), itemKey: item.key, result: next, note }, requestId.current);
      requestId.current = newRequestId();
      setState("idle");
      await onSaved();
    } catch (failure) {
      setState("failed");
      setMessage(failureText(failure));
      if (failure instanceof ApiError) requestId.current = newRequestId();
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
                  setResult(value);
                  // A pass needs nothing else, so it is saved at once. Fail and Not applicable wait for the note.
                  if (value === "pass") void save("pass");
                }}
              />
              <span>{{ pass: "Pass", fail: "Fail", na: "Not applicable" }[value]}</span>
            </label>
          ))}
        </fieldset>
        {(result === "fail" || result === "na") && (
          <div className="field">
            <label className="label" htmlFor={`${id}-note`}>
              {result === "fail" ? "What failed" : "Why it does not apply"}
            </label>
            <input id={`${id}-note`} type="text" value={note} onChange={(event) => setNote(event.target.value)} autoComplete="off" disabled={!editable} />
          </div>
        )}
        <p className="save-state" data-state={state === "failed" ? "failed" : dirty ? "unsaved" : item.result ? "saved" : undefined} aria-live="polite">
          {message ?? (state === "saving" ? "Saving…" : dirty ? "Not saved yet" : item.result && item.checkedBy && item.checkedAt ? `Saved. ${item.checkedBy}, ${formatDateTime(item.checkedAt)}` : "Not answered")}
        </p>
        {editable && (result === "fail" || result === "na") && (
          <div className="actions">
            <button type="submit" className="button small primary" disabled={state === "saving" || !dirty}>
              Save answer
            </button>
          </div>
        )}
        {/* A pass saves itself, but the form still has a real submit control for keyboards and assistive technology. */}
        {editable && result !== "fail" && result !== "na" && (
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
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const requestId = useRef(newRequestId());
  if (!data) return <Loading error={error} retry={load} />;
  const { report, revisions } = data;
  const status = report.inspection?.status ?? "draft";
  const latest = revisions[0];

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const inspectionId = await ensureInspection();
      // The version may have moved while answering; read it fresh so an honest retry is not a false conflict.
      const fresh = await read<Loaded>(`/api/labs/${labId}/week/${friday}/report`);
      await write("inspection.submit", { inspectionId, expectedVersion: fresh.report.inspection?.version ?? 1 }, requestId.current);
      requestId.current = newRequestId();
      shell.toast({ message: `Submitted ${report.ref} for review.` });
      await load();
      onChanged();
    } catch (failure) {
      setMessage(failureText(failure));
      if (failure instanceof ApiError) requestId.current = newRequestId();
      await load();
    } finally {
      setBusy(false);
    }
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
          {message && (
            <p className="error-text" role="alert">
              {message}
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
