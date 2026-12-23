"use client";
import {WeeklySummary} from "./WeeklySummary";
import {InspectionDecision} from "../inspections/InspectionDecision";
import {FlowHeading} from "../ui/FlowUI";
import {Button} from "../ui/WorkspaceUI";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ApiError, read } from "@/lib/client/api";
import { saveFailureText, useKept, useSaver } from "@/lib/client/save";
import { formatDate, formatDateTime } from "@/lib/client/format";
import type { RevisionMeta, WeekReport } from "@/lib/client/types";
import { useManagement } from "../shell/AppShell";
import { Icon, type IconName } from "../ui/Icon";
import { PeriodForm } from "./PeriodScreen";
import { GroupSummary } from "../inspections/WeekScreen";

const failureText = saveFailureText;

const STATUS: Record<WeekReport["summary"]["status"], { label: string; tone: string; icon: IconName }> = {
  GOOD: { label: "Good", tone: "good", icon: "check" },
  WATCH: { label: "Watch", tone: "warn", icon: "info" },
  CRITICAL: { label: "Critical", tone: "bad", icon: "warning" },
  UNAVAILABLE: { label: "Status unavailable", tone: "muted", icon: "clock" },
};
const DECISION: Record<string, { label: string; tone: string }> = { approved: { label: "Approved", tone: "good" }, returned: { label: "Returned for changes", tone: "warn" } };
const RESULT = { pass: "Pass", fail: "Fail", na: "Not applicable" } as const;
const ACTIVITY: Record<string, string> = {
  issue_raised: "Issue reported", issue_partly_resolved: "Issue partly resolved", issue_resolved: "Issue resolved", issue_reopened: "Issue reopened",
  work_created: "Work order created", work_progress: "Work order updated", work_completed: "Work completed", work_cancelled: "Work cancelled", work_reopened: "Work reopened",
};

/** The body of a weekly report. The preview and the stored, reviewed report are drawn by this one component from the same data shape. */
export function ReportView({ report }: { report: WeekReport }) {
  const status = STATUS[report.summary.status];
  const a = report.availability;
  return (
    <div className="stack-lg report" data-testid="report" tabIndex={-1}>
      <section className="card stack" aria-labelledby="summary-title">
        <h2 id="summary-title">Summary</h2>
        <p className="transfer-head">
          <span className="status-chip" data-tone={status.tone}>
            <Icon name={status.icon} size={16} /> {status.label}
          </span>
          <strong>{report.summary.headline}</strong>
        </p>
        {report.summary.attention.length > 0 && (
          <>
            <h3>Needs attention</h3>
            <ul className="bullets">
              {report.summary.attention.map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ul>
          </>
        )}
        <dl className="facts">
          <div>
            <dt>Availability</dt>
            <dd>{a.percent === null ? "Not available" : `${a.percent}%`}</dd>
          </div>
          <div>
            <dt>Working and present</dt>
            <dd>
              {a.workingUnits} of {a.eligibleUnits} units
            </dd>
          </div>
          <div>
            <dt>Checked this week</dt>
            <dd>{a.coveragePercent === null ? "Nothing to check" : `${a.checkedUnits} of ${a.eligibleUnits} units (${a.coveragePercent}%)`}</dd>
          </div>
          {(a.carriedUnits ?? 0) > 0 && (
            <div>
              <dt>Carried over, not re-checked</dt>
              <dd>{a.carriedUnits} units</dd>
            </div>
          )}
          <div>
            <dt>Not checked</dt>
            <dd>{a.unknownUnits} units</dd>
          </div>
        </dl>
        <p className="hint">
          Availability counts units found present and working, out of all equipment and tools at the site. Supplies are not counted. A unit nobody checked this week counts with its last result, carried over and marked as not re-checked; a unit with no result is not assumed to work.
        </p>
      </section>

      <section className="card stack" aria-labelledby="equipment-title">
        <h2 id="equipment-title">Equipment and tools</h2>
        {report.rows.length === 0 ? (
          <p className="muted">Nothing to inspect in this site.</p>
        ) : (
          <table className="plain-table">
            <thead>
              <tr>
                <th scope="col">Tag</th>
                <th scope="col">Item</th>
                <th scope="col" className="num">Units</th>
                <th scope="col">This week</th>
                <th scope="col">Checked</th>
              </tr>
            </thead>
            <tbody>
              {report.rows.map((row) => (
                <tr key={row.item.id}>
                  <td data-label="Tag">
                    <span className="tag small">{row.item.tag}</span>
                  </td>
                  <td data-label="Item">{row.item.name}</td>
                  <td data-label="Units" className="num">{row.item.quantity}</td>
                  <td data-label="This week">
                    {row.current ? <GroupSummary groups={row.current.groups} total={row.item.quantity} /> : <span className="muted">Not checked this week</span>}
                    {row.current?.autoCarried && <span className="muted"> Carried over from the last check, not re-checked this week.</span>}
                    {row.departed && <span className="muted"> This item {row.departed} after it was checked; it is not counted in the figures.</span>}
                  </td>
                  <td data-label="Checked">{row.current ? `${formatDate(row.current.checkedAt)}, ${row.current.checkedBy}${row.current.autoCarried ? " (carried over, not re-checked)" : row.current.carried ? " (confirmed unchanged)" : ""}` : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {report.assessments && (
        <section className="card stack" aria-labelledby="assess-title" data-testid="report-assessments">
          <h2 id="assess-title">Latest detailed assessments</h2>
          <p className="muted">
            {report.assessments.length} of {report.rows.length} listed items had a detailed assessment by the end of this week. The others have none, so their detailed condition is not known.
          </p>
          {report.assessments.length > 0 && (
            <table className="plain-table">
              <thead>
                <tr>
                  <th scope="col">Item</th>
                  <th scope="col">Assessed</th>
                  <th scope="col">Condition</th>
                  <th scope="col">Findings and actions</th>
                </tr>
              </thead>
              <tbody>
                {report.assessments.map((line) => (
                  <tr key={line.itemId}>
                    <td data-label="Item">
                      <span className="tag small">{line.tag}</span> {line.itemName}
                    </td>
                    <td data-label="Assessed">
                      {formatDate(line.assessedAt)} by {line.assessor} <span className="muted">{line.ref}{line.revision > 1 ? `, revision ${line.revision}` : ""}</span>
                    </td>
                    <td data-label="Condition">
                      {line.groups.map((group, index) => (
                        <div key={index}>
                          {group.quantity}: {group.functional ?? "function not recorded"}, {group.physical ?? "physical condition not recorded"}
                          {group.note ? ` (${group.note})` : ""}
                        </div>
                      ))}
                      {line.poolChanged && <div className="muted">Assessed when the record held {line.assessedQuantity} units; it held a different number at the end of this week.</div>}
                    </td>
                    <td data-label="Findings and actions">
                      {[...line.issueTypes, ...line.actions, line.recommendation].filter(Boolean).join("; ") || "None recorded"}
                      {line.attachments > 0 ? ` (${line.attachments} ${line.attachments === 1 ? "attachment" : "attachments"})` : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
      <section className="card stack" aria-labelledby="work-title">
        <h2 id="work-title">Maintenance and incidents</h2>
        {report.issues.length === 0 && report.workOrders.length === 0 && (report.activity ?? []).length === 0 && (
          <p className={report.noIncidentsDeclared ? undefined : "muted"}>{report.noIncidentsDeclared ? "Confirmed: no maintenance or incidents to report this week." : "Nothing recorded."}</p>
        )}
        {(report.activity ?? []).length > 0 && (
          <>
            <h3>During the week ({report.activity!.length})</h3>
            <table className="plain-table" data-testid="report-activity">
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">What happened</th>
                  <th scope="col">Item</th>
                  <th scope="col">Details</th>
                  <th scope="col">By</th>
                </tr>
              </thead>
              <tbody>
                {report.activity!.map((line, index) => (
                  <tr key={index}>
                    <td data-label="Date">{formatDate(line.on)}</td>
                    <td data-label="What happened">
                      {ACTIVITY[line.kind] ?? line.kind} <span className="muted">{line.ref}</span>
                    </td>
                    <td data-label="Item">
                      <span className="tag small">{line.tag}</span> {line.itemName}
                    </td>
                    <td data-label="Details">{line.text}</td>
                    <td data-label="By">{line.by}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {report.issues.length > 0 && (
          <>
            <h3>Open issues at the end of the week ({report.issues.length})</h3>
            <table className="plain-table">
              <thead>
                <tr>
                  <th scope="col">Issue</th>
                  <th scope="col">Item</th>
                  <th scope="col">Problem</th>
                  <th scope="col">First noticed</th>
                  <th scope="col" className="num">Outstanding</th>
                </tr>
              </thead>
              <tbody>
                {report.issues.map((issue) => (
                  <tr key={issue.ref}>
                    <td data-label="Issue">{issue.ref}</td>
                    <td data-label="Item">
                      <span className="tag small">{issue.tag}</span> {issue.itemName}
                    </td>
                    <td data-label="Problem">
                      {issue.summary} <span className="muted">{issue.types.join(", ")}</span>
                    </td>
                    <td data-label="First noticed">
                      {formatDate(issue.firstIdentified)}, {issue.ageDays} days before this report
                    </td>
                    <td data-label="Outstanding" className="num">
                      {issue.outstanding} of {issue.affected}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {report.workOrders.length > 0 && (
          <>
            <h3>Open work orders ({report.workOrders.length})</h3>
            <table className="plain-table">
              <thead>
                <tr>
                  <th scope="col">Work order</th>
                  <th scope="col">Item</th>
                  <th scope="col">Priority</th>
                  <th scope="col">Status</th>
                  <th scope="col">Owner</th>
                  <th scope="col">Due</th>
                </tr>
              </thead>
              <tbody>
                {report.workOrders.map((order) => (
                  <tr key={order.ref}>
                    <td data-label="Work order">
                      {order.ref} {order.title}
                    </td>
                    <td data-label="Item">
                      <span className="tag small">{order.tag}</span> {order.itemName}
                    </td>
                    <td data-label="Priority">{order.priority}</td>
                    <td data-label="Status">
                      {order.status}
                      {order.holdReason ? `: ${order.holdReason}` : ""}
                    </td>
                    <td data-label="Owner">{order.owner ?? "Not assigned"}</td>
                    <td data-label="Due">
                      {order.dueDate ? formatDate(order.dueDate) : "No date set"}
                      {order.overdue && (
                        <span className="status-chip" data-tone="bad">
                          <Icon name="warning" size={16} /> Overdue
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>

      <section className="card stack" aria-labelledby="checklist-title">
        <h2 id="checklist-title">Checklist</h2>
        {report.inspectionNotes&&<p><strong>Inspection notes</strong> {report.inspectionNotes}</p>}
        {!report.checklist ? (
          <p className="muted">No checklist is set up for this site.</p>
        ) : (
          <>
            <p className="muted">
              {report.checklist.name}, version {report.checklist.version}
            </p>
            <table className="plain-table">
              <thead>
                <tr>
                  <th scope="col">Check</th>
                  <th scope="col">Result</th>
                  <th scope="col">Note</th>
                </tr>
              </thead>
              <tbody>
                {report.checklist.items.map((item) => (
                  <tr key={item.key}>
                    <td data-label="Check">{item.text}</td>
                    <td data-label="Result">
                      {item.result ? (
                        <span className="status-chip" data-tone={item.result === "pass" ? "good" : item.result === "fail" ? "bad" : "muted"}>
                          <Icon name={item.result === "pass" ? "check" : item.result === "fail" ? "close" : "info"} size={16} /> {RESULT[item.result]}
                        </span>
                      ) : (
                        <span className="muted">Not answered</span>
                      )}
                    </td>
                    <td data-label="Note">{item.note ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>
    </div>
  );
}

/** Reports: weeks waiting for review first, then everything that has been submitted. */
export function ReportsScreen({ReviewList,Library,related,lab,preview,finance,review=true,exports,financialExport,approver}:ReportViews & {related?:{loans?:string;maintenance?:string};approver?:boolean;review?:boolean;exports?:boolean;financialExport?:boolean;lab?:string;preview?:boolean;finance?:boolean}) {
  const [weekly,setWeekly]=useState(()=>!!lab&&new URLSearchParams(location.search).has("review"));
  const suffix=lab?"&lab="+lab:"";
  const shell = useManagement();
  const [data, setData] = useState<{ queue: RevisionMeta[]; history: RevisionMeta[]; nextCursor: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  /** Submitted reports come 100 at a time, newest first. This fetches the next 100 and adds them to the list. */
  async function loadMore() {
    if (!data?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const next = await read<{ history: RevisionMeta[]; nextCursor: string | null }>(`/api/review?after=${encodeURIComponent(data.nextCursor)}${suffix}`);
      setData({ ...data, history: [...data.history, ...next.history], nextCursor: next.nextCursor });
      setError(null);
    } catch (failure) {
      setError(`The older reports could not be loaded. ${failureText(failure)}`);
    } finally {
      setLoadingMore(false);
    }
  }
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await read("/api/review"+(lab?"?lab="+lab:"")));
      setError(null);
    } catch (failure) {
      setError(failureText(failure));
      setData((current) => current ?? { queue: [], history: [], nextCursor: null });
    }
  }, [lab]);
  useEffect(() => void load(), [load]);

  const row = (entry: RevisionMeta) => (
    <tr key={`${entry.inspectionId}-${entry.revision}`}>
      <td data-label="Report">
        <Link href={`/reports/${entry.inspectionId}?revision=${entry.revision}${suffix}${lab&&entry.decision===null&&review?"&review=1":""}`}>
          {entry.ref}
          {entry.revision > 1 ? `, revision ${entry.revision}` : ""}
        </Link>
      </td>
      <td data-label="Site">{entry.lab}</td>
      <td data-label="Week ending">{formatDate(entry.weekEnding)}</td>
      <td data-label="Submitted">
        {entry.submittedBy}, {formatDateTime(entry.submittedAt)}
      </td>
      <td data-label="Decision">
        {entry.decision ? (
          <span className="status-chip" data-tone={DECISION[entry.decision]!.tone}>
            {DECISION[entry.decision]!.label}
          </span>
        ) : (
          <span className="status-chip" data-tone="info">
            <Icon name="clock" size={16} /> Waiting for review
          </span>
        )}
      </td>
    </tr>
  );
  const head = (
    <thead>
      <tr>
        <th scope="col">Report</th>
        <th scope="col">Site</th>
        <th scope="col">Week ending</th>
        <th scope="col">Submitted</th>
        <th scope="col">Decision</th>
      </tr>
    </thead>
  );

  if(ReviewList&&lab&&approver&&review&&!weekly&&data&&!error){
    return <ReviewList lab={lab} site={shell.summary.labs[0]?.name??"Site"} queue={data.queue} history={data.history} library={!!preview}/>;
  }
  if(lab&&approver&&review&&!weekly&&!data)return <p role="status">Loading reports…</p>;
  return (
    <div className="stack-lg">
      {Library&&lab&&preview&&!weekly?<Library related={{...related,period:"/reports?lab="+lab+"&review=1"}} site={shell.summary.labs[0]?.name??"Site"} lab={lab}
        exports={!!exports} finance={!!finance} financialExport={!!financialExport}
        weekly={()=>{setWeekly(true);window.scrollTo(0,0);}} review={review} queue={review&&data?.queue.length||0}/>
        :lab&&<FlowHeading title="Weekly reports" kicker={"Reports  /  "+(shell.summary.labs[0]?.name??"Site")}
          action={preview&&<Button onClick={()=>setWeekly(false)}>Report library</Button>}/>}
      {!lab && <header className="page-head">
        <div>
          <h1>Reports</h1>
          <p className="muted">Submitted weekly reports. Each is kept exactly as submitted.</p>
        </div>
      </header>}
      {error && (
        <p className="notice" role="status">
          <Icon name="info" /> {error}
          <button type="button" className="button quiet" onClick={() => void load()}>
            Refresh
          </button>
        </p>
      )}
      {data === null ? (
        <div className="skeleton" role="status" aria-busy="true" aria-label="Loading reports" />
      ) : (
        <>
          {review && (!lab||weekly||!preview||data.queue.length>0) && <section className="card stack" aria-labelledby="queue-title">
            <h2 id="queue-title">{`Waiting for your review (${data.queue.length})`}</h2>
            {error && data.queue.length === 0 ? null : data.queue.length === 0 ? (
              <p className="muted">Nothing is waiting for review.</p>
            ) : (
              <table className="plain-table" data-testid="review-queue">
                {head}
                <tbody>{data.queue.map(row)}</tbody>
              </table>
            )}
          </section>}

          {!shell.hosted && (
            <section className="card stack" aria-labelledby="period-title">
              <h2 id="period-title">Report for a month or another period</h2>
              <p className="muted">A site&apos;s weekly reports together, with its issues and work orders reconciled across the period.</p>
              <PeriodForm />
            </section>
          )}
          {(!lab||weekly||!preview)&&<section className="card stack" aria-labelledby="history-title">
            <h2 id="history-title">Submitted reports</h2>
            {error && data.history.length === 0 ? null : data.history.length === 0 ? (
              <p className="muted">No reports yet. They are submitted from a site&apos;s weekly inspection.</p>
            ) : (
              <table className="plain-table" data-testid="report-history">
                {head}
                <tbody>{data.history.map(row)}</tbody>
              </table>
            )}
            {data.nextCursor && (
              <button type="button" className="button start" onClick={() => void loadMore()} disabled={loadingMore}>
                {loadingMore ? "Loading…" : "Show older reports"}
              </button>
            )}
          </section>}
        </>
      )}
    </div>
  );
}

/** One stored report revision, with the reviewer's decision controls when it is waiting for review. */
/** `canDecide` is false for someone who may read the report but not review it (a hosted inspector). */
export function ReportScreen({ inspectionId, revision, canDecide = true, exportWeek=false, canReport=false }: { canReport?:boolean;exportWeek?:boolean; inspectionId: string; revision?: number; canDecide?: boolean }) {
  const shell = useManagement();
  const [data, setData] = useState<{ meta: RevisionMeta; report: WeekReport } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A comment being written, and a decision whose outcome is not known yet, are kept if the reviewer leaves this page.
  const reviewKey = `review:${inspectionId}`;
  const [decidedHere,markDecided]=useState<number>();
  const commentKept = useKept(shell.user.id, reviewKey, "");
  const saver = useSaver(shell.user.id, reviewKey);
  const comment = commentKept.value;
  const setComment = commentKept.set;
  const busy = saver.busy;

  const load = useCallback(async () => {
    try {
      setData(await read(`/api/reports/${inspectionId}${revision ? `?revision=${revision}` : ""}`));
      setError(null);
    } catch (failure) {
      setError(failureText(failure));
    }
  }, [inspectionId, revision]);
  useEffect(() => void load(), [load]);

  async function decide(decision: "approved" | "returned") {
    if (!data || busy) return;
    const outcome = await saver.save("inspection.review", { inspectionId, expectedVersion: data.meta.inspectionVersion, decision, comment }, commentKept);
    if (outcome.ok) {
      if(shell.hosted)markDecided(data.meta.revision);
      if(!shell.hosted)shell.toast({ message: decision === "approved" ? `Approved ${data.meta.ref}.` : `Returned ${data.meta.ref} for changes.` });
      await load();
      return;
    }
    const code = outcome.failure instanceof ApiError ? outcome.failure.code : "";
    if (code === "VERSION_CONFLICT" || code === "EARLIER_SAVE") await load(); // show the report as it stands now; the comment stays
  }

  if (error && !data) {
    // The address still names the site and says whether this was opened from the reviews.
    const query = shell.hosted ? new URLSearchParams(location.search) : null;
    return (
      <div className="stack-lg">
        <p className="notice">
          <Icon name="info" /> {error}
        </p>
        <Link href={query?.get("lab") ? `/reports?lab=${query.get("lab")}${query.has("review") ? "&review=1" : ""}` : "/reports"}>{query?.has("review") ? "Back to reviews" : "Back to Reports"}</Link>
      </div>
    );
  }
  if (!data) return <div className="skeleton" role="status" aria-busy="true" aria-label="Loading the report" />;
  const { meta, report } = data;
  const waiting = canDecide && meta.decision === null && meta.inspectionStatus === "submitted";

  // Only a successful decision in this view should produce the receipt.
  const guided=!!shell.hosted&&(waiting||(meta.decision!==null&&decidedHere===meta.revision));
  const content=(
    <div className="stack-lg">
      {shell.hosted&&<WeeklySummary key={meta.revision} meta={meta} report={report} canExport={exportWeek} canReport={canReport} secondary={guided}/>}
      {!guided&&<nav aria-label="Breadcrumb">
        <Link href={shell.hosted?"/reports?lab="+meta.labId:"/reports"} className="back-link">
          <Icon name="back" size={16} /> Reports
        </Link>
      </nav>}
      <header className="page-head">
        <div>
          {shell.hosted?<h2>Submitted report</h2>:<h1>Weekly report</h1>}
          <p className="week-identity">
            <span className="tag plain">{meta.ref}</span>
            <strong>{meta.lab}</strong>
            <span>Week ending Fri {formatDate(meta.weekEnding)}</span>
            <span>Revision {meta.revision}</span>
          </p>
          <p className="muted">
            Submitted by {meta.submittedBy}, {formatDateTime(meta.submittedAt)}. Later inventory changes do not alter it.
          </p>
        </div>
        <div className="actions">
          {(!shell.hosted || exportWeek) && (
            <>
              <a className="button" href={`/api/reports/${inspectionId}/export?format=pdf&revision=${meta.revision}`} download>
                Download PDF
              </a>
              <a className="button" href={`/api/reports/${inspectionId}/export?format=xlsx&revision=${meta.revision}`} download>
                Download Excel
              </a>
            </>
          )}
          <button type="button" className="button quiet" onClick={() => window.print()}>
            Print
          </button>
        </div>
      </header>

      {meta.decision ? (
        <p className={meta.decision === "approved" ? "saved-note" : "notice"} data-testid={guided?undefined:"decision"}>
          <Icon name={meta.decision === "approved" ? "check" : "info"} />
          <span>
            <strong>{DECISION[meta.decision]!.label}</strong> by {meta.reviewer}, {meta.reviewedAt ? formatDateTime(meta.reviewedAt) : ""}
            {meta.comment ? `. ${meta.comment}` : "."}
          </span>
        </p>
      ) : (
        <p className="notice plain" data-testid="decision">
          <Icon name="clock" /> Waiting for review.
        </p>
      )}

      {!shell.hosted&&waiting && (
        <form
          className="card stack"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void decide("approved");
          }}
        >
          <h2>Your decision</h2>
          <div className="field">
            <label className="label" htmlFor="review-comment">
              Comment
            </label>
            <textarea id="review-comment" rows={3} value={comment} onChange={(event) => setComment(event.target.value)} aria-describedby="review-comment-hint" />
            <span className="hint" id="review-comment-hint">
              Needed when returning for changes: say what must change. Optional when approving.
            </span>
          </div>
          {saver.problem}
          <div className="actions">
            <button type="submit" className="button primary" disabled={busy}>
              {busy ? "Saving…" : "Approve report"}
            </button>
            <button type="button" className="button" disabled={busy} onClick={() => void decide("returned")}>
              Return for changes
            </button>
          </div>
        </form>
      )}

      <ReportView report={report} />
    </div>
  );
  if(guided)return <InspectionDecision meta={meta} report={report} waiting={waiting} busy={busy}
    comment={comment} change={setComment} problem={saver.problem} decide={decide}>{content}</InspectionDecision>;
  return content;
}

type ReportViews = {
  ReviewList?: React.ComponentType<{ lab: string; site: string; queue: RevisionMeta[]; history: RevisionMeta[]; library: boolean }>;
  Library?: React.ComponentType<{
    lab: string; site: string; exports: boolean; finance: boolean; financialExport: boolean;
    weekly: () => void; review: boolean; queue: number;
    related?: { loans?: string; maintenance?: string; period?: string };
  }>;
};
