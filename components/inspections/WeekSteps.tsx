"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, definitelyRejected, newRequestId, read, write } from "@/lib/client/api";
import { saveFailureText, useKept, useSaver, useSaveSettled } from "@/lib/client/save";
import { formatDate, formatDateTime } from "@/lib/client/format";
import type { ChecklistAnswer, RefOption, RevisionMeta, WeekReport, WorkOrder } from "@/lib/client/types";
import { COMPLETED, TRANSITIONS } from "@/lib/client/work-status";
import { todayIn } from "@/lib/domain/weeks";
import { StepForm } from "../maintenance/ActionsScreen";
import { useManagement } from "../shell/AppShell";
import { Icon } from "../ui/Icon";
import {Glyph} from "../ui/FlowUI";
import { ReportView } from "../reports/ReportsScreen";

type Loaded = { report: WeekReport; revisions: RevisionMeta[] };
export type StepProps = { labId: string; friday: string; editable: boolean; ensureInspection: () => Promise<string>; goTo: (step: 1 | 2 | 3 | 4) => void; onChanged: () => void };

const failureText = saveFailureText;
const units=(n:number)=>n+(n===1?" unit":" units");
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
function useLiveOrders(labId: string, hosted:boolean, repairs:boolean) {
  const [orders, setOrders] = useState<WorkOrder[] | null>(null);
  const [statuses, setStatuses] = useState<RefOption[]>([]);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    if(hosted&&!repairs)return;
    try {
      const [found, options] = await Promise.all([
        read<{ workOrders: WorkOrder[] }>(`/api/workorders?lab=${labId}&open=1`),
        hosted?{options:[]}:read<{ options: RefOption[] }>("/api/reference?field=work_status"),
      ]);
      setOrders(found.workOrders);
      setStatuses(options.options);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [labId,hosted,repairs]);
  useEffect(() => void load(), [load]);
  const labelOf = (key: string) => statuses.find((option) => option.seedKey === key)?.label ?? key;
  return { orders, failed, load, labelOf };
}

/** Step 2: what is open in this lab, and an explicit "nothing to report" when there is nothing. */
export function MaintenanceStep({ labId, friday, editable, ensureInspection, goTo, onChanged, repairs=false }: StepProps&{repairs?:boolean}) {
  const shell = useManagement();
  const { data, error, load } = useReport(labId, friday);
  const live = useLiveOrders(labId,!!shell.hosted,repairs);
  const [busy, setBusy] = useState(false);
  const [changing, setChanging] = useState<{ id: string; to: string } | null>(null);
  if (!data) return <Loading error={error} retry={load} />;
  // Hosted, work orders move on in the repair workspace, which checks repair access; here they are only listed.
  const canWrite = shell.summary.canAddItems && !shell.hosted;
  const weekOver = friday < todayIn();
  const { report } = data;
  const activity = report.activity ?? [];
  // Work finished or an issue resolved during the week is still something that happened this week.
  const nothingOpen = report.issues.length === 0 && report.workOrders.length === 0 && activity.length === 0;

  const issue=report.issues[0];
  const order=report.workOrders.find(o=>o.tag===issue?.tag)??report.workOrders[0];
  const repair=live.orders?.find(o=>o.ref===order?.ref&&(!issue||o.tag===issue.tag));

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
      {shell.hosted?<section className="af-panel" aria-labelledby="step2-title">
        <h2 id="step2-title">Review maintenance</h2>
        <dl>
          <div><dt>Site</dt><dd>{report.lab.name}</dd></div>
          <div><dt>Open issues</dt><dd>{report.issues.length}</dd></div>
          <div><dt>Work orders</dt><dd>{report.workOrders.length}{order&&report.workOrders.length===1?" "+order.status:""}</dd></div>
        </dl>
        {nothingOpen?<label className="af-choice">
          <input type="checkbox" checked={report.noIncidentsDeclared} disabled={!editable||busy} onChange={event=>void declare(event.target.checked)}/>
          I confirm there was no maintenance and no incident to report this week
        </label>:<div className="af-advice" role="status"><Glyph name="info"/>
          <span><strong>{issue?issue.tag+" needs attention":order?order.ref+" · "+order.status:"Activity this week"}</strong>
            {issue?.summary??order?.title??activity[0]?.text}
            {repair&&issue&&" · "+repair.ref+" · "+repair.status}
          </span>
        </div>}
        {repairs&&<a className="af-text" aria-label={repair?"Open repair record · "+repair.ref+" · "+repair.tag:undefined} href={repair?"/maintenance/"+repair.id+"?lab="+labId:"/maintenance?lab="+labId}>
          {repair?"Open repair record":"Open repairs"}
        </a>}
        <div className="ws-row">
          <button type="button" className="af-primary" disabled={busy} onClick={()=>goTo(3)}>Continue to checklist</button>
          <button type="button" className="button" disabled={busy} onClick={()=>goTo(1)}>Back</button>
        </div>
      </section>:<section className="card stack" aria-labelledby="step2-title">
        <h2 id="step2-title">Maintenance and incidents</h2>
        <p className="muted">
          Problems and work in this site as of the week ending {formatDate(friday)}. Issues stay here, with their original date, until resolved.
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
      </section>}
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
              Move work orders on here, as under Issues and work orders.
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

type InspectionNote = {note:string; base:number};
const noteKey=(labId:string,friday:string)=>"inspection-notes:"+labId+":"+friday;

function InspectionNotes({report,labId,friday,editable,ensureInspection,goTo,onChanged,reload}:StepProps&{
  report:WeekReport;reload:()=>Promise<void>;
}){
  const shell=useManagement();
  const version=report.notesVersion??0;
  const key=noteKey(labId,friday);
  const draft=useKept<InspectionNote>(shell.user.id,key,{note:report.inspectionNotes??"",base:version});
  const saver=useSaver(shell.user.id,key);
  const conflict=draft.dirty&&draft.value.base!==version;
  const busy=saver.busy;
  async function saveNotes(advance:boolean){
    if(busy)return;
    if(editable&&draft.dirty){
      if(conflict&&advance)return;
      const submitted=draft.raw();
      const result=await (saver.retry()??saver.save("inspection.notes",async()=>({
        inspectionId:await ensureInspection(),note:draft.value.note,expectedVersion:version
      })));
      await reload();
      if(!result.ok)return;
      onChanged();
      if(!draft.clearIf(submitted))return;
    }
    if(advance)goTo(4);
  }
  return <>
    <label className="ws-field">Inspection notes
      <input type="text" maxLength={500} value={editable?draft.value.note:report.inspectionNotes??""}
        disabled={!editable||busy||saver.state!=="idle"}
        onChange={event=>draft.set({...draft.value,note:event.target.value})}/>
    </label>
    {editable&&draft.dirty&&<>
      {conflict&&<p role="alert">Saved notes: {report.inspectionNotes||"None"}</p>}
      {saver.problem}
      <div className="ws-row">
        <button className="button" type="button" disabled={busy||saver.state==="earlier"} onClick={()=>void saveNotes(false)}>
          {saver.state==="unknown"?"Retry save":conflict?"Replace saved notes":"Save notes"}
        </button>
        <button className="button" type="button" disabled={!saver.canDiscard} onClick={()=>saver.discard(draft)}>Discard my change</button>
      </div>
    </>}
    <button type="button" className="af-text" disabled={busy} onClick={()=>goTo(2)}>Review open issues</button>
    <div className="ws-row">
      <button type="button" className="af-primary" disabled={busy||(editable&&conflict)} onClick={()=>void saveNotes(true)}>Review inspection</button>
      <button type="button" className="button" disabled={busy} onClick={()=>goTo(2)}>Back</button>
    </div>
  </>;
}

/** Step 3: the lab's checklist for this week. Each answer is saved on its own. */
export function ChecklistStep(props: StepProps) {
  const { labId, friday, editable, ensureInspection, onChanged }=props;
  const { data, error, load } = useReport(labId, friday);
  const shell=useManagement();
  const [replaced, setReplaced] = useState(false);
  if (!data) return <Loading error={error} retry={load} />;
  const checklist = data.report.checklist;
  const notes=shell.hosted&&<InspectionNotes {...props} report={data.report} reload={load}/>;
  if (!checklist) {
    if(shell.hosted)return <section className="af-panel">
      <h2>Complete the site checklist</h2>
      <p className="muted">This site has no checklist. You can still record inspection notes.</p>
      {notes}
    </section>;
    return (
      <section className="card stack">
        <h2>Checklists</h2>
        <p className="muted">This site has no checklist. Add one under Checklists.</p>
      </section>
    );
  }
  const answered = checklist.items.filter((item) => item.result !== null).length;
  return (
    <section className={shell.hosted?"af-panel af-site-checks":"card stack"} aria-labelledby="step3-title">
      <h2 id="step3-title">{shell.hosted?"Complete the site checklist":"Checklists"}</h2>
      <p className={shell.hosted?"visually-hidden":"muted"} data-testid="checklist-progress" aria-live="polite">
        {checklist.name}, version {checklist.version}. {answered} of {checklist.items.length} answered.
      </p>
      {replaced && (
        <p className="notice" role="alert">
          <Icon name="info" /> The checklist changed while you had it open. Your answer was not saved: answer the current question below.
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
      {notes}
    </section>
  );
}

const RESULT_LABEL = { pass: "Pass", fail: "Fail", na: "Not applicable" } as const;
type AnswerDraft = { result: ChecklistAnswer["result"]; note: string; base: number };

function CheckRow({ item, templateId, draftKey, editable, ensureInspection, onSaved, onReplaced }: { item: ChecklistAnswer; templateId: string; draftKey: string; editable: boolean; ensureInspection: () => Promise<string>; onSaved: () => Promise<void>; onReplaced: () => Promise<void> }) {
  const shell = useManagement();
  const [expanded,expand]=useState(false);
  const toggle=useRef<HTMLButtonElement>(null);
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
      if(form.clearIf(submitted)&&shell.hosted){
        expand(false);
        toggle.current?.focus({preventScroll:true});
      }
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

  const open=!shell.hosted||expanded||dirty||!!saver.error;
  return (
    <li>
      {shell.hosted&&<button ref={toggle} type="button" className="af-answer" aria-expanded={open} aria-controls={id}
        disabled={saver.busy||dirty} data-result={item.result??"unanswered"} onClick={()=>expand(!open)}>
        <span className="af-result-icon">{item.result==="pass"?<Glyph name="check16"/>:item.result==="fail"?"!":item.result==="na"?"–":null}</span>
        <span className="af-copy"><strong>{item.text}{!item.required&&" (optional)"}</strong>
          <small>{item.result==="pass"&&item.note?<><span className="visually-hidden">Pass · </span>{item.note}</>:
            item.result?RESULT_LABEL[item.result]+(item.note?" · "+item.note:""):"Not answered"}</small>
        </span>
      </button>}
      <form id={id} hidden={!open}
        className="stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <fieldset className="segmented" disabled={!editable||saver.busy}>
          <legend className="label">
            {item.text} {!item.required && <span className="muted">(optional)</span>}
          </legend>
          {(["pass", "fail", "na"] as const).map((value) => (
            <label key={value}>
              <input
                type="radio"
                name={id}
                value={value} checked={result === value}
                onChange={() => {
                  const nextNote=shell.hosted&&result!==value?"":note;
                  change({ result: value, note: nextNote });
                  // A pass needs nothing else, so it is saved at once. Fail and Not applicable wait for the note.
                  if (value === "pass"&&!overtaken) void save("pass",nextNote);
                }}
              />
              <span>{RESULT_LABEL[value]}</span>
            </label>
          ))}
        </fieldset>
        {shell.hosted&&result==="pass"&&<label className="ws-field">Check note (optional)
          <input maxLength={500} type="text" value={note} disabled={!editable||saver.busy} onChange={event=>change({note:event.target.value})}/>
        </label>}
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
  const shell = useManagement();
  const { data, error, load } = useReport(labId, friday);
  const submitKey = `submit:${labId}:${friday}`;
  const pendingNotes=useKept<InspectionNote|null>(shell.user.id,noteKey(labId,friday),null).dirty;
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
    if (busy||pendingNotes) return;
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
      if(!shell.hosted)shell.toast({ message: `Submitted ${report.ref} for review.` });
    } else if (definitelyRejected(outcome.failure) || (outcome.failure instanceof ApiError && outcome.failure.code === "EARLIER_SAVE")) {
      sent.clear(); // the host refused it, so the next attempt is a new request for the report as it is then
      const code = outcome.failure instanceof ApiError ? outcome.failure.code : "";
      if (code === "VERSION_CONFLICT" || code === "PREVIEW_CHANGED") setNotice("The report below is now the latest. Read it again, then press Submit if it is right.");
    }
    await load();
    onChanged();
  }
  if(shell.hosted&&status==="submitted"&&latest){
    return <section className="af-panel af-receipt" data-testid="week-status" role="status">
      <span className="af-tile"><Glyph name="check26"/></span>
      <h2>Inspection sent for review</h2>
      <dl>
        <div><dt>Reference</dt><dd>{latest.ref}</dd></div>
        <div><dt>Submitted by</dt><dd>{latest.submittedBy}</dd></div>
        <div><dt>Review status</dt><dd>Waiting for review</dd></div>
      </dl>
      <div className="actions">
        <Link className="af-primary" href={`/reports/${latest.inspectionId}?revision=${latest.revision}&lab=${labId}`}>View submission</Link>
        <Link className="button" href={`/?lab=${labId}`}>My work</Link>
      </div>
    </section>;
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
        <form onSubmit={submit} className={shell.hosted?"af-panel":"card stack"} noValidate>
          <h2>{shell.hosted?"Review before submitting":"Before you submit"}</h2>
          {shell.hosted&&<dl>
            <div><dt>Week ending</dt><dd>{formatDate(friday)}</dd></div>
            <div><dt>Registered</dt><dd>{units(report.availability.eligibleUnits)}</dd></div>
            <div><dt>Checked this week</dt><dd>{units(report.availability.checkedUnits)}</dd></div>
            <div><dt>Carried forward</dt><dd>{units(report.availability.carriedUnits??0)}</dd></div>
          </dl>}
          {report.blockers.length===0&&shell.hosted?<div className="af-advice">
            <Glyph name="info"/><span>{report.availability.carriedUnits?
              <><strong>{units(report.availability.carriedUnits)} {report.availability.carriedUnits===1?"was":"were"} not rechecked</strong>The report will show the previous results and their original dates.</>:
              <><strong>Everything needed is in place</strong>Submitting locks this report until it is approved or returned for changes.</>}</span>
          </div>:report.blockers.length === 0 ? (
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
          {pendingNotes&&<p role="alert">Save or discard your inspection notes in the checklist before submitting.</p>}
          {shell.hosted&&<button type="button" disabled={busy} className="af-text" onClick={()=>goTo(1)}>Go back to equipment</button>}
          <div className="actions">
            <button type="submit" className={shell.hosted?"af-primary":"button primary large"} disabled={busy || pendingNotes || report.blockers.length > 0}>
              {busy ? "Submitting…" : status === "returned" ? "Submit again for review" : shell.hosted?"Submit report":"Submit for review"}
            </button>
            {shell.hosted&&<button type="button" className="button" disabled={busy} onClick={()=>goTo(3)}>Edit checklist</button>}
          </div>
          {(!shell.hosted||!!report.availability.carriedUnits)&&<p className="hint">Submitting locks this report until it is approved or returned for changes.</p>}
        </form>
      )}

      <ReportView report={report} />
    </div>
  );
}
