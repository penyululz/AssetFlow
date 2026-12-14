"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, read } from "@/lib/client/api";
import { type DraftHandle, useKept, useSaver, useSaveSettled } from "@/lib/client/save";
import { formatDate, formatDateTime } from "@/lib/client/format";
import type { IssueSummary, RefOption, TrackedIssue, WorkOrder } from "@/lib/client/types";
import { COMPLETED, NEEDS_REASON, REOPEN_TO, TRANSITIONS } from "@/lib/client/work-status";
import { todayIn } from "@/lib/domain/weeks";
import { useShell } from "./AppShell";
import { Icon } from "./Icon";
import { Stepper } from "./ItemFields";

const failureText = (error: unknown) =>
  error instanceof ApiError
    ? error.code === "VERSION_CONFLICT"
      ? "Someone else changed this. The latest version is now shown; check it and try again."
      : (error.issues[0]?.message ?? error.message)
    : "Could not confirm whether this was saved. Try again: the same request is sent, so it cannot be applied twice.";

const PRIORITY_TONE: Record<string, string> = { Critical: "bad", High: "warn", Medium: "info", Low: "muted" };

type Lists = { issueTypes: RefOption[]; actions: RefOption[]; priorities: RefOption[]; statuses: RefOption[] };
type Target = { id: string; name: string; tag: string; quantity: number };

/**
 * Issues and work orders. Used as the Actions screen (everything the person may see) and,
 * with `item`, as the Issues and work section of one item's page.
 */
export function ActionsScreen({ item, onChanged }: { item?: Target; onChanged?: () => void }) {
  const shell = useShell();
  const canWrite = shell.summary.canAddItems;
  const [issues, setIssues] = useState<TrackedIssue[] | null>(null);
  const [orders, setOrders] = useState<WorkOrder[] | null>(null);
  // The tickets each issue and work order is linked to, by its ID. A ticket never changes the work, or the reverse.
  const [linked, setLinked] = useState<TicketRefs>({});
  const [summary, setSummary] = useState<IssueSummary | null>(null);
  const [owners, setOwners] = useState<{ id: string; name: string }[]>([]);
  const [lists, setLists] = useState<Lists | null>(null);
  const [filter, setFilter] = useState({ lab: "", priority: "", status: "", open: true });
  // Which form is open is kept with its contents, so leaving this page and coming back shows the unsaved form again.
  type OpenForm = { kind: "issue" | "order" | "resolve" | "reopenIssue" | "step" | "reopenOrder"; id?: string; to?: string; issueId?: string };
  const openKept = useKept<OpenForm | null>(shell.user.id, `actions:open:${item?.id ?? "all"}`, null);
  const open = openKept.value;
  const setOpen = (next: OpenForm | null) => (next ? openKept.set(next) : openKept.clear());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [more, setMore] = useState<{ issues: string | null; orders: string | null }>({ issues: null, orders: null });

  const scope = item ? `item=${item.id}` : `lab=${filter.lab}`;
  const issuesUrl = `/api/issues?${scope}${item || !filter.open ? "" : "&status=open"}`;
  // An item's own page shows all of its work, finished or not; the "open only" filter belongs to the Actions list.
  const ordersUrl = `/api/workorders?${scope}&priority=${filter.priority}&status=${filter.status}${!item && filter.open && !filter.status ? "&open=1" : ""}`;
  const load = useCallback(async () => {
    try {
      const [a, b] = await Promise.all([
        read<{ issues: TrackedIssue[]; nextCursor: string | null; summary: IssueSummary; tickets?: TicketRefs }>(issuesUrl),
        read<{ workOrders: WorkOrder[]; nextCursor: string | null; owners: { id: string; name: string }[]; tickets?: TicketRefs }>(ordersUrl),
      ]);
      setLinked({ ...a.tickets, ...b.tickets });
      setIssues(a.issues);
      setSummary(a.summary);
      setOrders(b.workOrders);
      setOwners(b.owners);
      setMore({ issues: a.nextCursor, orders: b.nextCursor });
      setLoadError(null);
    } catch (error) {
      setLoadError(failureText(error));
      setIssues((current) => current ?? []);
      setOrders((current) => current ?? []);
    }
  }, [issuesUrl, ordersUrl]);
  useEffect(() => void load(), [load]);
  // A save that finished after its form was closed and opened again still shows up here.
  useSaveSettled(load);

  /** The lists come 100 at a time. The counts at the top are of everything, so they do not depend on how much is shown. */
  async function showMore(which: "issues" | "orders") {
    try {
      if (which === "issues" && more.issues) {
        const next = await read<{ issues: TrackedIssue[]; nextCursor: string | null; tickets?: TicketRefs }>(`${issuesUrl}&after=${encodeURIComponent(more.issues)}`);
        setLinked((current) => ({ ...current, ...next.tickets }));
        setIssues((current) => [...(current ?? []), ...next.issues]);
        setMore((current) => ({ ...current, issues: next.nextCursor }));
      } else if (which === "orders" && more.orders) {
        const next = await read<{ workOrders: WorkOrder[]; nextCursor: string | null; tickets?: TicketRefs }>(`${ordersUrl}&after=${encodeURIComponent(more.orders)}`);
        setLinked((current) => ({ ...current, ...next.tickets }));
        setOrders((current) => [...(current ?? []), ...next.workOrders]);
        setMore((current) => ({ ...current, orders: next.nextCursor }));
      }
    } catch (error) {
      setLoadError(failureText(error));
    }
  }
  useEffect(() => {
    read<{ options: RefOption[] }>("/api/reference?field=issue_types,required_actions,priority,work_status")
      .then(({ options }) => {
        const of = (field: string) => options.filter((option) => option.field === field);
        setLists({ issueTypes: of("issue_types"), actions: of("required_actions"), priorities: of("priority"), statuses: of("work_status") });
      })
      .catch(() => undefined);
  }, []);

  const done = async (message: string) => {
    setOpen(null);
    shell.toast({ message });
    onChanged?.(); // the item page shows availability, which depends on the work that is under way
    await load();
  };
  const today = todayIn();
  const labelOf = (key: string) => lists?.statuses.find((option) => option.seedKey === key)?.label ?? key;

  return (
    <div className="stack-lg">
      {!item && (
        <header className="page-head">
          <div>
            <h1>Issues and work orders</h1>
            <p className="muted">Problems that have been found, and the work to deal with them. Finishing a job does not change an item&apos;s condition: record that in an inspection.</p>
          </div>
        </header>
      )}

      {summary && (
        <ul className="fact-strip" data-testid="issue-summary">
          <li>
            <strong>{summary.openIssues}</strong> open {summary.openIssues === 1 ? "issue" : "issues"}
            {!item && ` on ${summary.distinctItems} ${summary.distinctItems === 1 ? "item" : "items"}`}
          </li>
          <li>
            <strong>{summary.openWorkOrders}</strong> open work {summary.openWorkOrders === 1 ? "order" : "orders"}
            {summary.highestOpenPriority ? `, highest priority ${summary.highestOpenPriority}` : ""}
          </li>
          {summary.overdueWorkOrders > 0 && (
            <li className="overdue">
              <Icon name="warning" size={16} /> <strong>{summary.overdueWorkOrders}</strong> overdue
            </li>
          )}
        </ul>
      )}

      {loadError && (
        <p className="notice" role="status">
          <Icon name="info" /> {loadError}
          <button type="button" className="button quiet" onClick={() => void load()}>
            Refresh
          </button>
        </p>
      )}

      {!item && lists && (
        <div className="filters card">
          {shell.summary.labs.length > 1 && (
            <div className="field">
              <label className="label" htmlFor="actions-lab">
                Site
              </label>
              <select id="actions-lab" value={filter.lab} onChange={(event) => setFilter({ ...filter, lab: event.target.value })}>
                <option value="">All sites</option>
                {shell.summary.labs.map((lab) => (
                  <option key={lab.id} value={lab.id}>
                    {lab.code} – {lab.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="field">
            <label className="label" htmlFor="actions-priority">
              Priority
            </label>
            <select id="actions-priority" value={filter.priority} onChange={(event) => setFilter({ ...filter, priority: event.target.value })}>
              <option value="">Any priority</option>
              {lists.priorities.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="label" htmlFor="actions-status">
              Work status
            </label>
            <select id="actions-status" value={filter.status} onChange={(event) => setFilter({ ...filter, status: event.target.value })}>
              <option value="">Any status</option>
              {lists.statuses.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <label className="choice">
            <input type="checkbox" checked={filter.open} onChange={(event) => setFilter({ ...filter, open: event.target.checked })} />
            Open only
          </label>
        </div>
      )}

      <section aria-labelledby="orders-title" className="stack">
        <div className="section-head">
          <h2 id="orders-title">Work orders</h2>
          {item && canWrite && lists && (
            <button type="button" className="button small" onClick={() => setOpen({ kind: "order" })}>
              <Icon name="plus" size={16} /> New work order
            </button>
          )}
        </div>
        {open?.kind === "order" && item && lists && (
          <OrderForm item={item} lists={lists} owners={owners} issues={(issues ?? []).filter((issue) => issue.status === "open")} issueId={open.issueId} onCancel={() => setOpen(null)} onStale={load} onSaved={(order) => done(`Created ${order.ref}.`)} />
        )}
        {orders === null ? (
          <div className="skeleton" role="status" aria-busy="true" aria-label="Loading work orders" />
        ) : orders.length === 0 ? (
          <p className="muted">{item ? "No work orders for this item." : "No work orders match."}</p>
        ) : (
          <ul className="work-list" data-testid="work-orders">
            {orders.map((order) => {
              const steps = order.statusKey ? (TRANSITIONS[order.statusKey] ?? []) : [];
              const reopen = order.statusKey ? REOPEN_TO[order.statusKey] : undefined;
              const overdue = order.dueDate !== null && order.dueDate < today && steps.length > 0;
              return (
                <li key={order.id} className="card stack" data-ref={order.ref}>
                  <div className="transfer-head">
                    <span className="tag plain">{order.ref}</span>
                  <LinkedTickets refs={linked[order.id]} />
                    <strong>{order.title}</strong>
                    <span className="status-chip" data-tone={PRIORITY_TONE[order.priority] ?? "muted"}>
                      {order.priority} priority
                    </span>
                    <span className="status-chip" data-tone={reopen ? "muted" : order.holdReason ? "warn" : "info"}>
                      {order.status}
                    </span>
                    {overdue && (
                      <span className="status-chip" data-tone="bad">
                        <Icon name="warning" size={16} /> Overdue
                      </span>
                    )}
                  </div>
                  <p className="muted">
                    {!item && (
                      <>
                        <span className="tag small">{order.tag}</span> <Link href={`/inventory/${order.itemId}`}>{order.itemName}</Link>.{" "}
                      </>
                    )}
                    {order.actions.length > 0 && `${order.actions.join(", ")}. `}
                    Owner: {order.owner ?? "not assigned"}. Due: {order.dueDate ? formatDate(order.dueDate) : "no date set"}.
                    {order.issueRef && ` For ${order.issueRef}.`}
                  </p>
                  {order.holdReason && (
                    <p className="notice plain">
                      <Icon name="clock" /> {order.status}: {order.holdReason}
                    </p>
                  )}
                  {order.outcome && (
                    <p>
                      Outcome: <strong>{order.outcome}</strong>. {order.completionNote}
                      {order.testResult ? ` Test: ${order.testResult}.` : ""} <span className="muted">{order.completedBy && order.completedAt ? `${order.completedBy}, ${formatDateTime(order.completedAt)}` : ""}</span>
                    </p>
                  )}
                  {open?.id === order.id && open.kind === "step" && open.to ? (
                    <StepForm order={order} to={open.to} toLabel={labelOf(open.to)} onCancel={() => setOpen(null)} onStale={load} onSaved={(saved) => done(`${saved.ref} is now ${saved.status}.`)} />
                  ) : open?.id === order.id && open.kind === "reopenOrder" ? (
                    <ReasonForm title={`Reopen ${order.ref}`} label="Why is it being reopened?" action="workorder.reopen" id={order.id} version={order.version} button="Reopen work order" onCancel={() => setOpen(null)} onStale={load} onSaved={() => done(`${order.ref} reopened.`)} />
                  ) : (
                    canWrite && (
                      <div className="actions" role="group" aria-label={`Next steps for ${order.ref}`}>
                        {steps.map((to) => (
                          <button key={to} type="button" className={to === COMPLETED ? "button small primary" : "button small"} onClick={() => setOpen({ kind: "step", id: order.id, to })}>
                            {to === COMPLETED ? "Complete" : labelOf(to)}
                          </button>
                        ))}
                        {reopen && (
                          <button type="button" className="button small" onClick={() => setOpen({ kind: "reopenOrder", id: order.id })}>
                            Reopen
                          </button>
                        )}
                      </div>
                    )
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {more.orders && (
          <button type="button" className="button start" onClick={() => void showMore("orders")}>
            Show more work orders
          </button>
        )}
      </section>

      <section aria-labelledby="issues-title" className="stack">
        <div className="section-head">
          <h2 id="issues-title">Issues</h2>
          {item && canWrite && lists && (
            <button type="button" className="button small" onClick={() => setOpen({ kind: "issue" })}>
              <Icon name="plus" size={16} /> Report an issue
            </button>
          )}
        </div>
        {open?.kind === "issue" && item && lists && <IssueForm item={item} lists={lists} onCancel={() => setOpen(null)} onStale={load} onSaved={(issue) => done(`Recorded ${issue.ref}.`)} />}
        {issues === null ? (
          <div className="skeleton" role="status" aria-busy="true" aria-label="Loading issues" />
        ) : issues.length === 0 ? (
          <p className="muted">{item ? "No issues recorded for this item." : "No issues match."}</p>
        ) : (
          <ul className="work-list" data-testid="issues">
            {issues.map((issue) => (
              <li key={issue.id} className="card stack" data-ref={issue.ref}>
                <div className="transfer-head">
                  <span className="tag plain">{issue.ref}</span>
                  <LinkedTickets refs={linked[issue.id]} />
                  <strong>{issue.summary}</strong>
                  <span className="status-chip" data-tone={issue.status === "open" ? "warn" : "good"}>
                    <Icon name={issue.status === "open" ? "warning" : "check"} size={16} /> {issue.status === "open" ? "Open" : "Resolved"}
                  </span>
                </div>
                <p className="muted">
                  {!item && (
                    <>
                      <span className="tag small">{issue.tag}</span> <Link href={`/inventory/${issue.itemId}`}>{issue.itemName}</Link>.{" "}
                    </>
                  )}
                  {issue.issueTypes.join(", ")}. First noticed {formatDate(issue.firstIdentified)}
                  {issue.status === "open" ? ` (${issue.ageDays} ${issue.ageDays === 1 ? "day" : "days"} ago)` : ""}.
                  {issue.affectedQuantity > 1 && ` ${issue.affectedQuantity} units affected, ${issue.outstandingQuantity} still outstanding.`}
                </p>
                {issue.events.length > 1 && (
                  <ul className="resolution-list" aria-label={`History of ${issue.ref}`}>
                    {issue.events.slice(1).map((entry, index) => (
                      <li key={index}>
                        <strong>{{ partly_resolved: `${entry.quantity} resolved`, resolved: "Resolved", reopened: "Reopened" }[entry.kind] ?? entry.kind}</strong>{" "}
                        <span className="muted">
                          {entry.actor}, {formatDateTime(entry.at)}. {entry.note}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {open?.id === issue.id && open.kind === "resolve" ? (
                  <ResolveIssueForm issue={issue} onCancel={() => setOpen(null)} onStale={load} onSaved={(saved) => done(saved.status === "resolved" ? `${saved.ref} resolved.` : `${saved.ref}: ${saved.outstandingQuantity} still outstanding.`)} />
                ) : open?.id === issue.id && open.kind === "reopenIssue" ? (
                  <ReasonForm title={`Reopen ${issue.ref}`} label="Why is it being reopened?" action="issue.reopen" id={issue.id} version={issue.version} button="Reopen issue" onCancel={() => setOpen(null)} onStale={load} onSaved={() => done(`${issue.ref} reopened. It keeps its original date.`)} />
                ) : (
                  canWrite && (
                    <div className="actions">
                      {issue.status === "open" ? (
                        <button type="button" className="button small" onClick={() => setOpen({ kind: "resolve", id: issue.id })} aria-label={`Record a resolution for ${issue.ref}`}>
                          <Icon name="check" size={16} /> Record resolution
                        </button>
                      ) : (
                        <button type="button" className="button small" onClick={() => setOpen({ kind: "reopenIssue", id: issue.id })} aria-label={`Reopen ${issue.ref}`}>
                          Reopen
                        </button>
                      )}
                      {item && issue.status === "open" && lists && (
                        <button type="button" className="button small" onClick={() => setOpen({ kind: "order", issueId: issue.id })} aria-label={`Create a work order for ${issue.ref}`}>
                          <Icon name="wrench" size={16} /> Create work order
                        </button>
                      )}
                    </div>
                  )
                )}
              </li>
            ))}
          </ul>
        )}
        {more.issues && (
          <button type="button" className="button start" onClick={() => void showMore("issues")}>
            Show more issues
          </button>
        )}
      </section>
    </div>
  );
}

/** Shared save handling: keeps the same request ID while the outcome is unknown. */
function useSave(key: string) {
  const shell = useShell();
  const saver = useSaver(shell.user.id, key);
  /**
   * `kept` is the form's draft. It is cleared on success only if it is still what was submitted; if the
   * person typed more while the save was on its way, the form stays open with those entries, unsaved.
   * When the record turns out to have changed, or an earlier attempt turns out to have been saved,
   * `onStale` reloads the list so the person sees what is really there. Their entries stay in the form.
   */
  async function save<T>(action: string, payload: unknown, onSaved: (result: T) => void, onStale?: () => void, kept?: DraftHandle) {
    const outcome = await saver.save<T>(action, payload, kept);
    if (outcome.ok) {
      if (outcome.keptNewer) {
        shell.toast({ message: "Saved. What you typed after pressing Save is still in the form and has not been saved." });
        onStale?.();
      } else onSaved(outcome.result);
      return;
    }
    const code = outcome.failure instanceof ApiError ? outcome.failure.code : "";
    if (code === "VERSION_CONFLICT" || code === "EARLIER_SAVE") onStale?.();
  }
  /** Closes a form. Its entries are dropped unless a save is unsettled, in which case they are kept for when it is opened again. */
  const abandon = (kept?: DraftHandle) => {
    if (!saver.discard(kept)) shell.toast({ message: "A save from this form has not been confirmed yet, so what you entered is kept. Open the form again to finish it." });
  };
  return { busy: saver.busy, problem: saver.problem, save, abandon, userId: shell.user.id };
}
function Checks({ legend, options, chosen, onChange }: { legend: string; options: RefOption[]; chosen: string[]; onChange: (ids: string[]) => void }) {
  return (
    <fieldset className="field">
      <legend className="label">{legend}</legend>
      <div className="check-grid">
        {options.map((option) => (
          <label key={option.id} className="choice" title={option.description ?? undefined}>
            <input type="checkbox" checked={chosen.includes(option.id)} onChange={(event) => onChange(event.target.checked ? [...chosen, option.id] : chosen.filter((id) => id !== option.id))} />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function IssueForm({ item, lists, onCancel, onSaved, onStale }: { item: Target; lists: Lists; onCancel: () => void; onSaved: (issue: TrackedIssue) => void; onStale: () => void }) {
  const key = `actions:issue:${item.id}`;
  const { busy, problem, save, abandon, userId } = useSave(key);
  const kept = useKept(userId, key, { summary: "", types: [] as string[], affected: 1, first: todayIn() });
  const { summary, types, affected, first } = kept.value;
  const setSummary = (value: string) => kept.set({ ...kept.value, summary: value });
  const setTypes = (value: string[]) => kept.set({ ...kept.value, types: value });
  const setAffected = (value: number) => kept.set({ ...kept.value, affected: value });
  const setFirst = (value: string) => kept.set({ ...kept.value, first: value });
  const cancel = () => {
    abandon(kept);
    onCancel();
  };
  return (
    <form
      className="card stack"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save<{ issue: TrackedIssue }>("issue.create", { itemId: item.id, summary, issueTypeIds: types, affectedQuantity: affected, firstIdentified: first }, (result) => onSaved(result.issue), onStale, kept);
      }}
    >
      <h3>Report an issue with {item.name}</h3>
      <div className="field">
        <label className="label" htmlFor="issue-summary">
          What is wrong?
        </label>
        <input id="issue-summary" type="text" value={summary} onChange={(event) => setSummary(event.target.value)} autoComplete="off" autoFocus />
      </div>
      <Checks legend="Type of issue (choose all that apply)" options={lists.issueTypes.filter((option) => option.seedKey !== "issue_types.no_issue")} chosen={types} onChange={setTypes} />
      <div className="form-grid">
        {item.quantity > 1 && (
          <div className="field">
            <label className="label" htmlFor="issue-affected">
              How many of the {item.quantity} are affected
            </label>
            <Stepper id="issue-affected" value={affected} min={1} onChange={(value) => setAffected(Math.min(value, item.quantity))} />
          </div>
        )}
        <div className="field">
          <label className="label" htmlFor="issue-first">
            First noticed
          </label>
          <input id="issue-first" type="date" value={first} max={todayIn()} onChange={(event) => setFirst(event.target.value)} aria-describedby="issue-first-hint" />
          <span className="hint" id="issue-first-hint">
            The issue&apos;s age is counted from this date and never resets.
          </span>
        </div>
      </div>
      {problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? "Saving…" : "Record issue"}
        </button>
        <button type="button" className="button quiet" onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function OrderForm({ item, lists, owners, issues, issueId, onCancel, onSaved, onStale }: { item: Target; lists: Lists; owners: { id: string; name: string }[]; issues: TrackedIssue[]; issueId?: string; onCancel: () => void; onSaved: (order: WorkOrder) => void; onStale: () => void }) {
  const key = `actions:order:${item.id}`;
  const { busy, problem, save, abandon, userId } = useSave(key);
  const kept = useKept(userId, key, {
    form: { title: "", issueId: issueId ?? "", priorityId: lists.priorities.find((option) => option.seedKey === "priority.medium")?.id ?? "", ownerId: "", dueDate: "", requiresTest: false, assessmentId: "" },
    actions: [] as string[],
  });
  const { form, actions } = kept.value;
  const setForm = (value: typeof form) => kept.set({ ...kept.value, form: value });
  const setActions = (value: string[]) => kept.set({ ...kept.value, actions: value });
  const cancel = () => {
    abandon(kept);
    onCancel();
  };
  return (
    <form
      className="card stack"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save<{ workOrder: WorkOrder }>("workorder.create", { itemId: item.id, ...form, actionIds: actions }, (result) => onSaved(result.workOrder), onStale, kept);
      }}
    >
      <h3>New work order for {item.name}</h3>
      {form.assessmentId && <p className="muted">Filled in from an assessment. Check it, then create the work order; it will be linked to that assessment.</p>}
      <div className="field">
        <label className="label" htmlFor="order-title">
          What needs doing?
        </label>
        <input id="order-title" type="text" value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} autoComplete="off" autoFocus />
      </div>
      <Checks legend="Actions (choose all that apply)" options={lists.actions.filter((option) => option.seedKey !== "required_actions.no_action_needed")} chosen={actions} onChange={setActions} />
      <div className="form-grid">
        <div className="field">
          <label className="label" htmlFor="order-priority">
            Priority
          </label>
          <select id="order-priority" value={form.priorityId} onChange={(event) => setForm({ ...form, priorityId: event.target.value })}>
            {lists.priorities.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="label" htmlFor="order-owner">
            Owner
          </label>
          <select id="order-owner" value={form.ownerId} onChange={(event) => setForm({ ...form, ownerId: event.target.value })}>
            <option value="">Not assigned yet</option>
            {owners.map((owner) => (
              <option key={owner.id} value={owner.id}>
                {owner.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="label" htmlFor="order-due">
            Due date
          </label>
          <input id="order-due" type="date" value={form.dueDate} onChange={(event) => setForm({ ...form, dueDate: event.target.value })} />
        </div>
        {issues.length > 0 && (
          <div className="field">
            <label className="label" htmlFor="order-issue">
              For which issue
            </label>
            <select id="order-issue" value={form.issueId} onChange={(event) => setForm({ ...form, issueId: event.target.value })}>
              <option value="">Not linked to an issue</option>
              {issues.map((issue) => (
                <option key={issue.id} value={issue.id}>
                  {issue.ref} {issue.summary}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      <label className="choice">
        <input type="checkbox" checked={form.requiresTest} onChange={(event) => setForm({ ...form, requiresTest: event.target.checked })} />
        A test result is needed before this can be completed
      </label>
      {problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? "Saving…" : "Create work order"}
        </button>
        <button type="button" className="button quiet" onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Moves a work order on to its next status. Also used in step 2 of the weekly report, so the same rules and fields apply there. */
export function StepForm({ order, to, toLabel, onCancel, onSaved, onStale }: { order: WorkOrder; to: string; toLabel: string; onCancel: () => void; onSaved: (order: WorkOrder) => void; onStale: () => void }) {
  const key = `actions:step:${order.id}:${to}`;
  const { busy, problem, save, abandon, userId } = useSave(key);
  // The test result starts from what has been recorded in this cycle of the work; reopening clears it on the host.
  const kept = useKept(userId, key, { note: "", outcome: "", testResult: order.testResult ?? "" });
  const { note, outcome, testResult } = kept.value;
  const setNote = (value: string) => kept.set({ ...kept.value, note: value });
  const setOutcome = (value: string) => kept.set({ ...kept.value, outcome: value });
  const setTestResult = (value: string) => kept.set({ ...kept.value, testResult: value });
  const cancel = () => {
    abandon(kept);
    onCancel();
  };
  const completing = to === COMPLETED;
  const needsReason = NEEDS_REASON.includes(to);
  const id = `step-${order.id}`;
  return (
    <form
      className="stack inset"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save<{ workOrder: WorkOrder }>("workorder.transition", { id: order.id, expectedVersion: order.version, to, note, outcome, testResult }, (result) => onSaved(result.workOrder), onStale, kept);
      }}
    >
      <h3>{completing ? `Complete ${order.ref}` : `${order.ref}: ${toLabel}`}</h3>
      {completing && (
        <p className="muted">Completing records that this job is done. It does not change the item&apos;s condition or close an issue: record those separately once checked.</p>
      )}
      <div className="field">
        <label className="label" htmlFor={`${id}-note`}>
          {completing ? "What was done" : to.endsWith("waiting_for_parts") ? "Which parts is it waiting for" : to.endsWith("waiting_for_approval") ? "Whose approval is it waiting for" : needsReason ? "Reason" : "Note (optional)"}
        </label>
        <input id={`${id}-note`} type="text" value={note} onChange={(event) => setNote(event.target.value)} autoComplete="off" autoFocus />
      </div>
      {completing && (
        <div className="field">
          <label className="label" htmlFor={`${id}-outcome`}>
            Outcome
          </label>
          <input id={`${id}-outcome`} type="text" value={outcome} onChange={(event) => setOutcome(event.target.value)} autoComplete="off" aria-describedby={`${id}-outcome-hint`} />
          <span className="hint" id={`${id}-outcome-hint`}>
            For example Repaired, or Found beyond repair.
          </span>
        </div>
      )}
      {(completing || to.endsWith("under_testing")) && (
        <div className="field">
          <label className="label" htmlFor={`${id}-test`}>
            Test result {order.requiresTest ? "(needed to complete)" : "(optional)"}
          </label>
          <input id={`${id}-test`} type="text" value={testResult} onChange={(event) => setTestResult(event.target.value)} autoComplete="off" />
        </div>
      )}
      {problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? "Saving…" : completing ? "Complete work order" : `Set to ${toLabel}`}
        </button>
        <button type="button" className="button quiet" onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function ResolveIssueForm({ issue, onCancel, onSaved, onStale }: { issue: TrackedIssue; onCancel: () => void; onSaved: (issue: TrackedIssue) => void; onStale: () => void }) {
  const key = `actions:resolve:${issue.id}`;
  const { busy, problem, save, abandon, userId } = useSave(key);
  const kept = useKept(userId, key, { quantity: issue.outstandingQuantity, note: "" });
  const quantity = Math.min(kept.value.quantity, Math.max(1, issue.outstandingQuantity));
  const note = kept.value.note;
  const setQuantity = (value: number) => kept.set({ ...kept.value, quantity: value });
  const setNote = (value: string) => kept.set({ ...kept.value, note: value });
  const cancel = () => {
    abandon(kept);
    onCancel();
  };
  const id = `resolve-issue-${issue.id}`;
  return (
    <form
      className="stack inset"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save<{ issue: TrackedIssue }>("issue.resolve", { id: issue.id, expectedVersion: issue.version, quantity, note }, (result) => onSaved(result.issue), onStale, kept);
      }}
    >
      <h3>Record a resolution for {issue.ref}</h3>
      {issue.affectedQuantity > 1 && (
        <div className="field">
          <label className="label" htmlFor={`${id}-quantity`}>
            How many units are now resolved, of {issue.outstandingQuantity} outstanding
          </label>
          <Stepper id={`${id}-quantity`} value={quantity} min={1} onChange={(value) => setQuantity(Math.min(value, issue.outstandingQuantity))} />
        </div>
      )}
      <div className="field">
        <label className="label" htmlFor={`${id}-note`}>
          What was done, and how it was checked
        </label>
        <input id={`${id}-note`} type="text" value={note} onChange={(event) => setNote(event.target.value)} autoComplete="off" autoFocus />
      </div>
      {problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? "Saving…" : "Record resolution"}
        </button>
        <button type="button" className="button quiet" onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function ReasonForm({ title, label, action, id, version, button, onCancel, onSaved, onStale }: { title: string; label: string; action: string; id: string; version: number; button: string; onCancel: () => void; onSaved: () => void; onStale: () => void }) {
  const key = `actions:${action}:${id}`;
  const { busy, problem, save, abandon, userId } = useSave(key);
  const kept = useKept(userId, key, "");
  const note = kept.value;
  const setNote = kept.set;
  const cancel = () => {
    abandon(kept);
    onCancel();
  };
  return (
    <form
      className="stack inset"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save(action, { id, expectedVersion: version, note }, onSaved, onStale, kept);
      }}
    >
      <h3>{title}</h3>
      <div className="field">
        <label className="label" htmlFor={`reason-${id}`}>
          {label}
        </label>
        <input id={`reason-${id}`} type="text" value={note} onChange={(event) => setNote(event.target.value)} autoComplete="off" autoFocus />
      </div>
      {problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? "Saving…" : button}
        </button>
        <button type="button" className="button quiet" onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

type TicketRefs = Record<string, { id: string; ref: string }[]>;

/** The tickets this issue or work order is linked to: the way back to the conversation about it. */
function LinkedTickets({ refs }: { refs?: { id: string; ref: string }[] }) {
  if (!refs?.length) return null;
  return (
    <span className="carried" data-testid="linked-tickets">
      <span className="muted">{refs.length === 1 ? "Ticket" : "Tickets"}</span>
      {refs.map((ticket) => (
        <Link key={ticket.id} href={`/tickets/${ticket.id}`}>
          {ticket.ref}
        </Link>
      ))}
    </span>
  );
}