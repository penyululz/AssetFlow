"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ApiError, read } from "@/lib/client/api";
import { formatDate, formatDateTime } from "@/lib/client/format";
import type { PeriodReport } from "@/lib/client/types";
import { todayIn } from "@/lib/domain/weeks";
import { useShell } from "../shell/AppShell";
import { Icon } from "../ui/Icon";
import { useForm } from "../ui/useForm";

const WEEK_STATUS: Record<string, { label: string; tone: string }> = {
  not_started: { label: "Not started", tone: "muted" },
  draft: { label: "Started, not submitted", tone: "warn" },
  submitted: { label: "Waiting for review", tone: "info" },
  returned: { label: "Returned for changes", tone: "warn" },
  approved: { label: "Approved", tone: "good" },
};

const lastDay = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
/** First and last day of the month `offset` months from this one, in the reporting time zone. */
function monthRange(offset: number): { from: string; to: string } {
  const [year, month] = todayIn().split("-").map(Number) as [number, number];
  const start = new Date(Date.UTC(year, month - 1 + offset, 1));
  const y = start.getUTCFullYear();
  const m = start.getUTCMonth() + 1;
  const pad = (value: number) => String(value).padStart(2, "0");
  return { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(lastDay(y, m))}` };
}

/** Chooses a lab and a period, then opens the report for it. Used on the Reports page and above an open period report. */
export function PeriodForm({ lab, from, to }: { lab?: string; from?: string; to?: string }) {
  const shell = useShell();
  const router = useRouter();
  const labs = shell.summary.labs;
  const start = monthRange(-1);
  const [form, setForm] = useState({ lab: lab ?? labs[0]?.id ?? "", from: from ?? start.from, to: to ?? start.to });
  const [error, setError] = useState<string | null>(null);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!form.lab) return setError("Choose a site.");
    if (!form.from || !form.to) return setError("Enter the first and the last day of the period.");
    if (form.to < form.from) return setError("The last day cannot be before the first day.");
    setError(null);
    router.push(`/reports/period?lab=${form.lab}&from=${form.from}&to=${form.to}`);
  }

  if (labs.length === 0) return <p className="muted">You have no site to report on yet.</p>;
  return (
    <form onSubmit={submit} className="stack" noValidate data-testid="period-form">
      <div className="form-grid">
        <div className="field">
          <label className="label" htmlFor="period-lab">
            Site
          </label>
          <select id="period-lab" value={form.lab} onChange={(event) => setForm({ ...form, lab: event.target.value })}>
            {labs.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.code} – {entry.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="label" htmlFor="period-from">
            First day
          </label>
          <input id="period-from" type="date" value={form.from} onChange={(event) => setForm({ ...form, from: event.target.value })} />
        </div>
        <div className="field">
          <label className="label" htmlFor="period-to">
            Last day
          </label>
          <input id="period-to" type="date" value={form.to} onChange={(event) => setForm({ ...form, to: event.target.value })} />
        </div>
      </div>
      <div className="actions" role="group" aria-label="Quick periods">
        <button type="button" className="button small" onClick={() => setForm({ ...form, ...monthRange(-1) })}>
          Last month
        </button>
        <button type="button" className="button small" onClick={() => setForm({ ...form, ...monthRange(0) })}>
          This month
        </button>
      </div>
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="submit" className="button primary">
          Show period report
        </button>
      </div>
    </form>
  );
}

const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div>
    <dt>{label}</dt>
    <dd>{children}</dd>
  </div>
);

/** A lab's report for a month or any other period: the state on the last day, kept apart from what happened during it. */
export function PeriodScreen({ lab, from, to }: { lab?: string; from?: string; to?: string }) {
  const [report, setReport] = useState<PeriodReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const query = `lab=${lab ?? ""}&from=${from ?? ""}&to=${to ?? ""}`;

  const load = useCallback(async () => {
    setReport(null);
    if (!lab) return setError("Choose a site and a period.");
    try {
      setReport((await read<{ report: PeriodReport }>(`/api/reports/period?${query}`)).report);
      setError(null);
    } catch (failure) {
      setError(failure instanceof ApiError ? (failure.issues[0]?.message ?? failure.message) : "AssetFlow did not answer.");
    }
  }, [query, lab]);
  useEffect(() => void load(), [load]);

  return (
    <div className="stack-lg">
      <nav aria-label="Breadcrumb">
        <Link href="/reports" className="back-link">
          <Icon name="back" size={16} /> Reports
        </Link>
      </nav>
      <header className="page-head">
        <div>
          <h1>Period report</h1>
          {report && (
            <p className="week-identity">
              <strong>
                {report.lab.code} – {report.lab.name}
              </strong>
              <span>
                {formatDate(report.from)} to {formatDate(report.to)}
              </span>
            </p>
          )}
        </div>
        {report && (
          <div className="actions">
            <a className="button" href={`/api/reports/period/export?${query}&format=pdf`} download>
              Download PDF
            </a>
            <a className="button" href={`/api/reports/period/export?${query}&format=xlsx`} download>
              Download Excel
            </a>
            <button type="button" className="button quiet" onClick={() => window.print()}>
              Print
            </button>
            <BackgroundExport labId={report.lab.id} from={report.from} to={report.to} />
          </div>
        )}
      </header>

      <details className="card stack no-print" open={!lab||undefined}>
        <summary>Change the site or the period</summary>
        <PeriodForm key={query} lab={lab} from={from} to={to} />
      </details>

      {error && (
        <p className="notice" role="alert">
          <Icon name="info" /> {error}
          {lab && <button type="button" className="button quiet" onClick={() => void load()}>
            Try again
          </button>}
        </p>
      )}
      {!report && !error && <div className="skeleton" role="status" aria-busy="true" aria-label="Loading the period report" />}
      {report && <PeriodView report={report} />}
    </div>
  );
}

function PeriodView({ report }: { report: PeriodReport }) {
  const { coverage, availability, equipment, issues, workOrders } = report;
  return (
    <div className="stack-lg report" data-testid="period-report">
      <section className="card stack" aria-labelledby="period-summary">
        <h2 id="period-summary">Summary</h2>
        <dl className="facts">
          <Fact label="Weekly reports submitted">
            {coverage.storedWeeks} of {coverage.expectedWeeks} weeks
          </Fact>
          <Fact label="Average weekly availability">{availability.meanPercent === null ? "No figure" : `${availability.meanPercent}%`}</Fact>
          <Fact label="Issues open at the end">{issues.closing}</Fact>
          <Fact label="Work orders open at the end">
            {workOrders.closing}
            {workOrders.overdueAtEnd > 0 ? `, ${workOrders.overdueAtEnd} overdue` : ""}
          </Fact>
        </dl>
        {coverage.missingWeeks.length > 0 && (
          <p className="notice" data-testid="period-gaps">
            <Icon name="warning" /> No submitted report for the {coverage.missingWeeks.length === 1 ? "week" : "weeks"} ending {coverage.missingWeeks.map((week) => formatDate(week)).join(", ")}. Those weeks have no figures here; they are not counted as zero.
          </p>
        )}
        <p className="hint">
          The average is of the weekly availability figures in the submitted reports
          {availability.weeksCounted > 0 ? ` (${availability.weeksCounted} ${availability.weeksCounted === 1 ? "week" : "weeks"})` : ""}
          {availability.lowest ? `; the lowest was ${availability.lowest.percent}% in the week ending ${formatDate(availability.lowest.weekEnding)}` : ""}. Ages and overdue work are judged on {formatDate(report.to)}, the last day of the period. Generated {formatDateTime(report.generatedAt)}.
        </p>
      </section>

      <section className="card stack" aria-labelledby="period-weeks">
        <h2 id="period-weeks">Weeks</h2>
        {report.weeks.length === 0 ? (
          <p className="muted">No week ends in this period. Reporting weeks end on a Friday.</p>
        ) : (
          <table className="plain-table" data-testid="period-weeks-table">
            <thead>
              <tr>
                <th scope="col">Week ending</th>
                <th scope="col">Weekly report</th>
                <th scope="col" className="num">Registered units</th>
                <th scope="col" className="num">Checked</th>
                <th scope="col" className="num">Working and present</th>
                <th scope="col" className="num">Availability</th>
              </tr>
            </thead>
            <tbody>
              {report.weeks.map((week) => {
                const status = WEEK_STATUS[week.status]!;
                return (
                  <tr key={week.weekEnding}>
                    <td data-label="Week ending">{formatDate(week.weekEnding)}</td>
                    <td data-label="Weekly report">
                      <span className="status-chip" data-tone={status.tone}>
                        {status.label}
                      </span>{" "}
                      {week.inspectionId && week.revision ? (
                        <Link href={`/reports/${week.inspectionId}?revision=${week.revision}`}>
                          {week.ref}
                          {week.revision > 1 ? `, revision ${week.revision}` : ""}
                        </Link>
                      ) : (
                        <Link href={`/labs/${report.lab.id}/week/${week.weekEnding}`}>{week.ref}</Link>
                      )}
                    </td>
                    <td data-label="Registered units" className="num">{week.registeredUnits ?? "–"}</td>
                    <td data-label="Checked" className="num">{week.checkedUnits ?? "–"}</td>
                    <td data-label="Working and present" className="num">{week.workingUnits ?? "–"}</td>
                    <td data-label="Availability" className="num">{week.revision === null ? "–" : week.percent === null ? "No figure" : `${week.percent}%`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <section className="card stack" aria-labelledby="period-issues">
        <h2 id="period-issues">Issues</h2>
        <p data-testid="issue-balance">
          Open at the start <strong>{issues.opening}</strong> + reported <strong>{issues.raised}</strong> + reopened <strong>{issues.reopened}</strong> + moved in <strong>{issues.transferredIn}</strong> − resolved <strong>{issues.resolved}</strong> − moved out <strong>{issues.transferredOut}</strong> = open at the end <strong>{issues.closing}</strong>
        </p>
        <p className="hint">Moved in and moved out are open issues on equipment that came into this site, or left it, during the period. Everything is counted for the site the equipment was in when it happened.</p>
        {!issues.balanced && (
          <p className="notice" role="alert">
            <Icon name="warning" /> These figures do not add up. The issue history needs checking.
          </p>
        )}
        {issues.rows.length === 0 ? (
          <p className="muted">No issue was open or changed in this period.</p>
        ) : (
          <table className="plain-table">
            <thead>
              <tr>
                <th scope="col">Issue</th>
                <th scope="col">Item</th>
                <th scope="col">Problem</th>
                <th scope="col">First noticed</th>
                <th scope="col">In the period</th>
                <th scope="col">At the end</th>
              </tr>
            </thead>
            <tbody>
              {issues.rows.map((row) => (
                <tr key={row.ref}>
                  <td data-label="Issue">{row.ref}</td>
                  <td data-label="Item">
                    <span className="tag small">{row.tag}</span> {row.itemName}
                  </td>
                  <td data-label="Problem">{row.summary}</td>
                  <td data-label="First noticed">{formatDate(row.firstIdentified)}</td>
                  <td data-label="In the period">{[row.raisedInPeriod && "Reported", row.reopened > 0 && `Reopened${row.reopened > 1 ? ` ${row.reopened} times` : ""}`, row.resolved > 0 && `Resolved${row.resolved > 1 ? ` ${row.resolved} times` : ""}`, row.movedIn > 0 && "Came with equipment moved in", row.movedOut > 0 && "Left with equipment moved out"].filter(Boolean).join(", ") || "No change"}</td>
                  <td data-label="At the end">
                    {row.openAtEnd ? (
                      <span className="status-chip" data-tone="warn">
                        Open, {row.ageDays} {row.ageDays === 1 ? "day" : "days"}
                      </span>
                    ) : (
                      <span className="status-chip" data-tone="good">
                        Resolved
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="card stack" aria-labelledby="period-orders">
        <h2 id="period-orders">Work orders</h2>
        <p data-testid="order-balance">
          Open at the start <strong>{workOrders.opening}</strong> + created <strong>{workOrders.created}</strong> + reopened <strong>{workOrders.reopened}</strong> + moved in <strong>{workOrders.transferredIn}</strong> − completed <strong>{workOrders.completed}</strong> − cancelled <strong>{workOrders.cancelled}</strong> − moved out <strong>{workOrders.transferredOut}</strong> = open at the end <strong>{workOrders.closing}</strong>
        </p>
        {!workOrders.balanced && (
          <p className="notice" role="alert">
            <Icon name="warning" /> These figures do not add up. The work order history needs checking.
          </p>
        )}
        {workOrders.rows.length === 0 ? (
          <p className="muted">No work order was open or changed in this period.</p>
        ) : (
          <table className="plain-table">
            <thead>
              <tr>
                <th scope="col">Work order</th>
                <th scope="col">Item</th>
                <th scope="col">Priority</th>
                <th scope="col">Status at the end</th>
                <th scope="col">Owner</th>
                <th scope="col">Due</th>
              </tr>
            </thead>
            <tbody>
              {workOrders.rows.map((row) => (
                <tr key={row.ref}>
                  <td data-label="Work order">
                    {row.ref} {row.title}
                  </td>
                  <td data-label="Item">
                    <span className="tag small">{row.tag}</span> {row.itemName}
                  </td>
                  <td data-label="Priority">{row.priority}</td>
                  <td data-label="Status at the end">
                    {row.statusAtEnd}
                    {row.finishedOn ? `, ${formatDate(row.finishedOn)}` : ""}
                  </td>
                  <td data-label="Owner">{row.owner ?? "Not assigned"}</td>
                  <td data-label="Due">
                    {row.dueDate ? formatDate(row.dueDate) : "No date set"}
                    {row.overdueAtEnd && (
                      <>
                        {" "}
                        <span className="status-chip" data-tone="bad">
                          <Icon name="warning" size={16} /> Overdue
                        </span>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="hint">Owner, priority and due date are as recorded today. The status and whether it was open are as they were on {formatDate(report.to)}.</p>
      </section>

      <section className="card stack" aria-labelledby="period-equipment">
        <h2 id="period-equipment">Equipment and tools</h2>
        <dl className="facts">
          <Fact label="Different records">{equipment.distinctRecords}</Fact>
          <Fact label="Checked at least once">{equipment.inspectedRecords}</Fact>
          <Fact label="Registered units">{equipment.registeredUnits === null ? "No figure" : `${equipment.registeredUnits} (week ending ${formatDate(equipment.registeredAsOf!)})`}</Fact>
          <Fact label="Unit checks, all weeks added up">{equipment.unitInspections}</Fact>
        </dl>
        <p className="hint">Unit checks count the same unit again each week it is checked, so they are not a number of pieces of equipment.</p>
        {equipment.rows.length === 0 ? (
          <p className="muted">No submitted weekly report in this period lists any equipment.</p>
        ) : (
          <table className="plain-table">
            <thead>
              <tr>
                <th scope="col">Tag</th>
                <th scope="col">Item</th>
                <th scope="col" className="num">Units</th>
                <th scope="col" className="num">Weeks checked</th>
                <th scope="col">Latest finding in the period</th>
              </tr>
            </thead>
            <tbody>
              {equipment.rows.map((row) => (
                <tr key={row.itemId}>
                  <td data-label="Tag">
                    <span className="tag small">{row.tag}</span>
                  </td>
                  <td data-label="Item">{row.name}</td>
                  <td data-label="Units" className="num">{row.units}</td>
                  <td data-label="Weeks checked" className="num">
                    {row.weeksChecked} of {coverage.storedWeeks}
                  </td>
                  <td data-label="Latest finding in the period">
                    {row.latestWeek ? (
                      <>
                        {row.working} working
                        {row.notWorking > 0 && `, ${row.notWorking} not working or needing attention`}
                        {row.missing > 0 && `, ${row.missing} missing`}
                        <span className="muted">
                          {" "}
                          (week ending {formatDate(row.latestWeek)}){row.note ? `. ${row.note}` : ""}
                        </span>
                      </>
                    ) : (
                      <span className="muted">Not checked in the period</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
/** For a long period: the host prepares the Excel file on its own and keeps it on the Background work page. */
function BackgroundExport({ labId, from, to }: { labId: string; from: string; to: string }) {
  const shell = useShell();
  const form = useForm(`period:background:${labId}:${from}:${to}`, null);
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.save("job.start", { kind: "export.period", payload: { labId, from, to, format: "xlsx" } }, () => shell.toast({ message: "AssetFlow is preparing the Excel file. It will be on the Background work page.", actionLabel: "Open it", onAction: () => window.location.assign("/jobs") }), () => undefined);
      }}
    >
      <button type="submit" className="button quiet" disabled={form.busy}>
        {form.busy ? "Starting…" : "Prepare Excel in the background"}
      </button>
      {form.problem}
    </form>
  );
}
