"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ApiError, read } from "@/lib/client/api";
import { formatDate, formatDateTime } from "@/lib/client/format";
import type { Ticket, TicketComment, TicketEvent, TicketFile, TicketLink, TicketOptions, TicketStatus } from "@/lib/client/types";
import { useShell } from "./AppShell";
import { Icon } from "./Icon";
import { FilePicker, PriorityChip, TICKET_STATUS, TicketStatusChip, type KeptFile } from "./TicketsScreen";
import { useForm } from "./useForm";

type Linkable = { kind: "issue" | "workOrder"; id: string; ref: string; title: string; status: string };
type Detail = { ticket: Ticket; files: TicketFile[]; links: TicketLink[]; events: TicketEvent[]; conversation: { comments: TicketComment[]; nextCursor: string | null }; linkable: Linkable[] };

/** The ordinary next steps from each status, as the buttons name them. Closing and reopening are separate. */
const STEPS: Record<TicketStatus, { to: TicketStatus; label: string; needs?: "reason" | "summary" | "assignee" }[]> = {
  new: [{ to: "triaged", label: "Mark as triaged" }],
  triaged: [{ to: "in_progress", label: "Start work", needs: "assignee" }, { to: "waiting", label: "Set to waiting", needs: "reason" }],
  in_progress: [{ to: "resolved", label: "Resolve", needs: "summary" }, { to: "waiting", label: "Set to waiting", needs: "reason" }],
  waiting: [{ to: "in_progress", label: "Resume work", needs: "assignee" }],
  resolved: [],
  closed: [],
};
const STAGES: TicketStatus[] = ["new", "triaged", "in_progress", "resolved", "closed"];

const EVENT_WORDS: Record<string, (event: TicketEvent) => string> = {
  created: () => "Submitted",
  status: (event) => `Set to ${TICKET_STATUS[(event.detail?.to as TicketStatus) ?? "new"]?.label ?? "a new status"}`,
  assigned: (event) => `Given to ${String(event.detail?.to ?? "someone")}`,
  unassigned: () => "Taken back: assigned to nobody",
  updated: (event) => `Changed ${Object.entries(event.detail ?? {}).map(([key, value]) => (key === "moved" ? "the site or asset" : key === "dueDate" ? `the due date to ${value === "none" ? "none" : formatDate(String(value))}` : `${key} to ${String(value)}`)).join(", ")}`,
  replied: () => "Replied",
  noted: () => "Added an internal note",
  linked: (event) => `Linked ${String(event.detail?.ref ?? "work")}`,
  confirmed: () => "Confirmed by the requester and closed",
  closed: () => "Closed by an administrator",
  reopened: () => "Reopened",
};

export function TicketDetailScreen({ id }: { id: string }) {
  const shell = useShell();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [comments, setComments] = useState<TicketComment[]>([]);
  const [more, setMore] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [options, setOptions] = useState<TicketOptions | null>(null);
  const [acting, setActing] = useState<null | { to: TicketStatus; label: string; needs?: string } | "close" | "reopen" | "edit" | "link">(null);

  const load = useCallback(async () => {
    try {
      const found = await read<Detail>(`/api/tickets/${id}`);
      setDetail(found);
      setComments(found.conversation.comments);
      setMore(found.conversation.nextCursor);
      setError(null);
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "AssetFlow did not answer.");
    }
  }, [id]);
  useEffect(() => void load(), [load]);
  useEffect(() => shell.onChanges((page) => (page.reload || page.changes.some((change) => change.entity === "ticket" && change.entityId === id)) && void load()), [shell, load, id]);
  useEffect(() => {
    read<TicketOptions>("/api/tickets/options", { timeoutMs: 8_000 }).then(setOptions).catch(() => undefined);
  }, []);

  if (error && !detail) {
    return (
      <div className="stack-lg">
        <p className="notice" role="status">
          <Icon name="info" /> {error}
          <button type="button" className="button quiet" onClick={() => void load()}>Try again</button>
        </p>
        <Link href="/tickets">Back to Tickets</Link>
      </div>
    );
  }
  if (!detail) return <div className="skeleton" role="status" aria-busy="true" aria-label="Loading ticket" />;

  const { ticket } = detail;
  const done = () => {
    setActing(null);
    void load();
  };
  const isAdmin = shell.user.role === "administrator";
  const mayClose = ticket.status !== "closed" && ((ticket.mine && ticket.status === "resolved") || isAdmin);
  const mayReopen = (ticket.status === "resolved" || ticket.status === "closed") && (ticket.mine || isAdmin);
  const stageAt = ticket.status === "waiting" ? 2 : STAGES.indexOf(ticket.status);

  async function older() {
    if (!more) return;
    try {
      const next = await read<{ comments: TicketComment[]; nextCursor: string | null }>(`/api/tickets/${id}?after=${more}`);
      setComments((current) => [...current, ...next.comments.filter((entry) => !current.some((seen) => seen.id === entry.id))]);
      setMore(next.nextCursor);
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "Could not load more of the conversation.");
    }
  }

  return (
    <div className="stack-lg">
      <nav aria-label="Breadcrumb">
        <Link href="/tickets" className="back-link">
          <Icon name="back" size={16} /> Tickets
        </Link>
      </nav>
      <header className="page-head">
        <div>
          <div className="item-title">
            <span className="tag large">{ticket.ref}</span>
            <h1>{ticket.subject}</h1>
          </div>
          <p className="week-identity">
            <TicketStatusChip status={ticket.status} />
            <PriorityChip ticket={ticket} />
            {ticket.overdue && <span className="chip-status" data-tone="bad"><Icon name="warning" size={16} /> Overdue</span>}
            <span className="muted">{TICKET_STATUS[ticket.status].next}</span>
          </p>
        </div>
      </header>

      {/* Where the ticket is. It shows the stage; pressing it does nothing. Waiting is a pause inside "In progress". */}
      <ol className="flow" aria-label="Ticket stages" data-testid="ticket-stages">
        {STAGES.map((stage, index) => (
          <li key={stage} aria-current={index === stageAt ? "step" : undefined} data-done={index < stageAt || undefined}>
            <span className="step-number">{index + 1}</span>
            <span>{stage === "in_progress" && ticket.status === "waiting" ? "Waiting" : TICKET_STATUS[stage].label}</span>
          </li>
        ))}
      </ol>

      {error && <p className="notice" role="status"><Icon name="info" /> {error}</p>}
      {ticket.status === "waiting" && ticket.waitingReason && (
        <p className="notice" data-testid="waiting-reason"><Icon name="clock" /> Waiting: {ticket.waitingReason}</p>
      )}
      {ticket.resolution && (ticket.status === "resolved" || ticket.status === "closed") && (
        <p className="saved-note" data-testid="resolution"><Icon name="check" /> <span>Resolution: {ticket.resolution}</span></p>
      )}
      {ticket.status === "closed" && ticket.closedReason && <p className="notice plain"><Icon name="info" /> Closed: {ticket.closedReason}</p>}

      <div className="detail-grid">
        <div className="detail-main">
          {/* The next step, where the person's eye already is: above the conversation, with only what applies now. */}
          {(ticket.canSupport || mayClose || mayReopen) && (
            <section className="card stack" aria-labelledby="ticket-next" data-testid="ticket-actions">
              <h2 id="ticket-next">Next step</h2>
              <div className="actions">
                {ticket.canSupport && STEPS[ticket.status].map((step, index) => (
                  <button key={step.to} type="button" className={index === 0 ? "button primary" : "button"} onClick={() => setActing(step)} aria-expanded={acting !== null && typeof acting === "object" && acting.to === step.to}>
                    {step.label}
                  </button>
                ))}
                {mayClose && (
                  <button type="button" className={ticket.mine && ticket.status === "resolved" ? "button primary" : "button"} onClick={() => setActing("close")} aria-expanded={acting === "close"}>
                    {ticket.mine && ticket.status === "resolved" ? "Confirm it is resolved" : "Close ticket"}
                  </button>
                )}
                {mayReopen && (
                  <button type="button" className="button" onClick={() => setActing("reopen")} aria-expanded={acting === "reopen"}>
                    Reopen
                  </button>
                )}
              </div>
              {ticket.canSupport && ticket.status === "resolved" && <p className="muted">Waiting for the requester to confirm. Nothing closes by itself.</p>}
              {acting !== null && typeof acting === "object" && <StepForm ticket={ticket} step={acting} onCancel={() => setActing(null)} onDone={done} onStale={load} />}
              {(acting === "close" || acting === "reopen") && <EndForm ticket={ticket} mode={acting} confirming={acting === "close" && ticket.mine && ticket.status === "resolved"} onCancel={() => setActing(null)} onDone={done} onStale={load} />}
            </section>
          )}

          <section className="card stack" aria-labelledby="ticket-talk">
            <h2 id="ticket-talk">Conversation</h2>
            <article className="message" data-testid="ticket-description">
              <header>
                <strong>{ticket.contactName ? `${ticket.contactName} (entered by ${ticket.requester})` : ticket.requester}</strong>
                <span className="muted">{formatDateTime(ticket.createdAt)}</span>
              </header>
              <p className="message-body">{ticket.description}</p>
              <Files files={detail.files} />
            </article>
            <ol className="messages" data-testid="ticket-comments">
              {comments.map((entry) => (
                <li key={entry.id} className="message" data-internal={entry.internal || undefined}>
                  <header>
                    <strong>{entry.author}</strong>
                    {entry.internal && <span className="status-chip" data-tone="warn"><Icon name="info" size={16} /> Internal note: not shown to the requester</span>}
                    <span className="muted">{formatDateTime(entry.at)}</span>
                  </header>
                  <p className="message-body">{entry.body}</p>
                  <Files files={entry.attachments} />
                </li>
              ))}
            </ol>
            {more && <button type="button" className="button start" onClick={() => void older()}>Show more of the conversation</button>}
            {ticket.status === "closed" ? (
              <p className="muted">This ticket is closed. Reopen it to add to it.</p>
            ) : (
              <ReplyForm ticket={ticket} onDone={load} />
            )}
          </section>
        </div>

        <aside className="detail-side" aria-label="Ticket details">
          <section className="card stack" aria-labelledby="ticket-facts">
            <div className="section-head">
              <h2 id="ticket-facts">Details</h2>
              {ticket.canSupport && ticket.status !== "closed" && (
                <button type="button" className="button small" onClick={() => setActing(acting === "edit" ? null : "edit")} aria-expanded={acting === "edit"}>
                  <Icon name="pencil" size={16} /> Edit
                </button>
              )}
            </div>
            {acting === "edit" && options ? (
              <EditForm ticket={ticket} options={options} onCancel={() => setActing(null)} onDone={done} onStale={load} />
            ) : (
              <dl className="facts">
                <div><dt>Requester</dt><dd>{ticket.contactName ? `${ticket.contactName} (entered by ${ticket.requester})` : ticket.requester}</dd></div>
                <div><dt>Assigned to</dt><dd className={ticket.assignee ? undefined : "muted"}>{ticket.assignee ?? "Nobody yet"}</dd></div>
                <div><dt>Category</dt><dd>{ticket.category}</dd></div>
                <div><dt>Priority</dt><dd>{ticket.priority}</dd></div>
                <div><dt>Due</dt><dd className={ticket.dueDate ? undefined : "muted"}>{ticket.dueDate ? formatDate(ticket.dueDate) : "Not set"}</dd></div>
                <div><dt>Site</dt><dd className={ticket.lab ? undefined : "muted"}>{ticket.lab ?? "General request"}</dd></div>
                <div>
                  <dt>Asset</dt>
                  <dd className={ticket.itemId ? undefined : "muted"}>
                    {ticket.itemId ? (
                      ticket.canSupport ? <Link href={`/inventory/${ticket.itemId}`}>{ticket.itemTag} {ticket.itemName}</Link> : `${ticket.itemTag} ${ticket.itemName}`
                    ) : "None"}
                  </dd>
                </div>
                <div><dt>Submitted</dt><dd>{formatDateTime(ticket.createdAt)}</dd></div>
              </dl>
            )}
            {ticket.canSupport && ticket.status !== "closed" && options && acting !== "edit" && <AssignForm ticket={ticket} options={options} onDone={load} />}
          </section>

          {ticket.canSupport && (
            <section className="card stack" aria-labelledby="ticket-work" data-testid="ticket-links">
              <h2 id="ticket-work">Linked issues and work</h2>
              <p className="muted">Shown beside the ticket, never changed by it: resolving this ticket does not resolve an issue, finish a work order or change an asset.</p>
              {detail.links.length === 0 ? (
                <p className="muted">Nothing linked.</p>
              ) : (
                <ul className="resolution-list">
                  {detail.links.map((link) => (
                    <li key={link.id}>
                      <Link href={`/inventory/${link.itemId}?tab=work`}><span className="tag small">{link.ref}</span> {link.title}</Link>{" "}
                      <span className="status-chip">{link.kind === "issue" ? (link.status === "open" ? "Issue open" : "Issue resolved") : link.status}</span>
                    </li>
                  ))}
                </ul>
              )}
              <div className="actions">
                {ticket.itemId && (
                  <>
                    <button type="button" className="button small" onClick={() => setActing(acting === "link" ? null : "link")} aria-expanded={acting === "link"}>
                      Link existing issue or work
                    </button>
                    <Link className="button small" href={`/inventory/${ticket.itemId}?tab=work`}>
                      Report an issue or raise work on the asset
                    </Link>
                  </>
                )}
              </div>
              {!ticket.itemId && <p className="hint">Choose an asset for this ticket (Edit) to link its issues and work orders.</p>}
              {acting === "link" && <LinkForm ticket={ticket} linkable={detail.linkable.filter((entry) => !detail.links.some((link) => link.targetId === entry.id))} onCancel={() => setActing(null)} onDone={done} />}
            </section>
          )}

          <section className="card" aria-labelledby="ticket-history">
            <h2 id="ticket-history">Activity</h2>
            <ol className="timeline" data-testid="ticket-timeline">
              {detail.events.map((entry) => (
                <li key={entry.id}>
                  <strong>{(EVENT_WORDS[entry.kind] ?? (() => entry.kind))(entry)}</strong>
                  {entry.note && <span>{entry.note}</span>}
                  <span className="muted">{entry.actor}, {formatDateTime(entry.at)}</span>
                </li>
              ))}
            </ol>
          </section>
        </aside>
      </div>
    </div>
  );
}

function Files({ files }: { files: TicketFile[] }) {
  if (files.length === 0) return null;
  return (
    <ul className="chips" aria-label="Attached files">
      {files.map((file) => (
        <li key={file.id}>
          <a className="chip" href={`/api/files/${file.fileId}${file.mime.startsWith("image/") ? "?view=1" : ""}`} target="_blank" rel="noreferrer">
            <Icon name="file" size={16} /> {file.name}
          </a>
        </li>
      ))}
    </ul>
  );
}

type FormProps = { ticket: Ticket; onCancel: () => void; onDone: () => void; onStale: () => void };

/** Triaging, starting, pausing and resolving. A pause and a resolution carry words the requester reads. */
function StepForm({ ticket, step, onCancel, onDone, onStale }: FormProps & { step: { to: TicketStatus; label: string; needs?: string } }) {
  const form = useForm(`ticket:step:${ticket.id}:${step.to}`, { note: "" });
  const [issue, setIssue] = useState<string | null>(null);
  const asks = step.needs === "reason" || step.needs === "summary";
  const blocked = step.needs === "assignee" && !ticket.assigneeId;
  return (
    <form
      className="inset stack"
      noValidate
      data-testid="ticket-step"
      onSubmit={(event) => {
        event.preventDefault();
        setIssue(null);
        void form.save("ticket.transition", { id: ticket.id, expectedVersion: ticket.version, to: step.to, note: form.value.note }, onDone, onStale, (failure) => setIssue(failure.issues[0]?.message ?? failure.message));
      }}
    >
      <h3>{step.label}</h3>
      {blocked && <p className="notice"><Icon name="info" /> Give the ticket to someone first (Assigned to, on the right). Work starts once someone is handling it.</p>}
      {asks && (
        <div className="field">
          <label className="label" htmlFor={`step-note-${step.to}`}>{step.needs === "summary" ? "What was done" : "What it is waiting for"}</label>
          <textarea id={`step-note-${step.to}`} rows={3} value={form.value.note} onChange={(event) => form.set({ note: event.target.value })} aria-invalid={Boolean(issue) || undefined} aria-describedby={`step-hint-${step.to}`} />
          <span className="hint" id={`step-hint-${step.to}`}>
            {step.needs === "summary" ? "The requester reads this and confirms it, or reopens the ticket. It does not change any asset, issue or work order." : "The requester sees this reason."}
          </span>
        </div>
      )}
      {issue && <p className="error-text" role="alert">{issue}</p>}
      {!issue && form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy || blocked}>{form.busy ? "Saving…" : step.label}</button>
        <button type="button" className="button quiet" onClick={() => { form.abandon(); onCancel(); }}>Cancel</button>
      </div>
    </form>
  );
}

/** Confirming, closing for another reason, and reopening. */
function EndForm({ ticket, mode, confirming, onCancel, onDone, onStale }: FormProps & { mode: "close" | "reopen"; confirming: boolean }) {
  const form = useForm(`ticket:${mode}:${ticket.id}`, { reason: "" });
  const [issue, setIssue] = useState<string | null>(null);
  const label = mode === "reopen" ? "Reopen ticket" : confirming ? "Confirm and close" : "Close ticket";
  return (
    <form
      className="inset stack"
      noValidate
      data-testid={`ticket-${mode}`}
      onSubmit={(event) => {
        event.preventDefault();
        setIssue(null);
        void form.save(mode === "reopen" ? "ticket.reopen" : "ticket.close", { id: ticket.id, expectedVersion: ticket.version, reason: form.value.reason }, onDone, onStale, (failure) => setIssue(failure.issues[0]?.message ?? failure.message));
      }}
    >
      <h3>{label}</h3>
      {confirming ? (
        <p>This confirms that the problem is dealt with and closes the ticket. You can reopen it later if it comes back.</p>
      ) : (
        <div className="field">
          <label className="label" htmlFor={`end-reason-${mode}`}>{mode === "reopen" ? "Why it needs looking at again" : "Why it is being closed"}</label>
          <textarea id={`end-reason-${mode}`} rows={3} value={form.value.reason} onChange={(event) => form.set({ reason: event.target.value })} aria-invalid={Boolean(issue) || undefined} />
          <span className="hint">{mode === "reopen" ? "It goes back to Triaged. Everything that happened before stays in the history." : "For example Duplicate or Withdrawn. The requester sees this, and it is kept in the history."}</span>
        </div>
      )}
      {issue && <p className="error-text" role="alert">{issue}</p>}
      {!issue && form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy}>{form.busy ? "Saving…" : label}</button>
        <button type="button" className="button quiet" onClick={() => { form.abandon(); onCancel(); }}>Cancel</button>
      </div>
    </form>
  );
}

/** A reply to the requester, or an internal note. The two are chosen apart and look apart, so one is never sent as the other. */
function ReplyForm({ ticket, onDone }: { ticket: Ticket; onDone: () => void }) {
  const form = useForm<{ body: string; internal: boolean; files: KeptFile[] }>(`ticket:reply:${ticket.id}`, { body: "", internal: false, files: [] });
  const [issue, setIssue] = useState<string | null>(null);
  const value = form.value;
  const internal = ticket.canSupport && value.internal;
  return (
    <form
      className="inset stack reply"
      noValidate
      data-internal={internal || undefined}
      data-testid="ticket-reply"
      onSubmit={(event) => {
        event.preventDefault();
        setIssue(null);
        void form.save("ticket.comment", { ticketId: ticket.id, body: value.body, internal, fileIds: value.files.map((file) => file.id) }, onDone, onDone, (failure) => setIssue(failure.issues[0]?.message ?? failure.message));
      }}
    >
      {ticket.canSupport && (
        <fieldset className="segmented">
          <legend className="label">What you are writing</legend>
          <label>
            <input type="radio" name={`kind-${ticket.id}`} checked={!value.internal} onChange={() => form.set({ ...value, internal: false })} />
            <span>Reply to requester</span>
          </label>
          <label>
            <input type="radio" name={`kind-${ticket.id}`} checked={value.internal} onChange={() => form.set({ ...value, internal: true })} />
            <span>Internal note</span>
          </label>
        </fieldset>
      )}
      <div className="field">
        <label className="label" htmlFor={`reply-${ticket.id}`}>{internal ? "Internal note" : ticket.canSupport ? "Reply to requester" : "Your message"}</label>
        <textarea id={`reply-${ticket.id}`} rows={4} value={value.body} onChange={(event) => form.set({ ...value, body: event.target.value })} aria-invalid={Boolean(issue) || undefined} aria-describedby={`reply-hint-${ticket.id}`} />
        <span className="hint" id={`reply-hint-${ticket.id}`}>
          {internal ? "Only the staff handling this ticket see this note and its files. The requester is not told about it." : "A message does not change the status."}
        </span>
      </div>
      <FilePicker id={`reply-files-${ticket.id}`} files={value.files} onChange={(files) => form.set({ ...value, files })} disabled={form.busy} />
      {issue && <p className="error-text" role="alert">{issue}</p>}
      {!issue && form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy || !value.body.trim()}>
          {form.busy ? "Sending…" : internal ? "Save internal note" : "Send reply"}
        </button>
      </div>
    </form>
  );
}

function AssignForm({ ticket, options, onDone }: { ticket: Ticket; options: TicketOptions; onDone: () => void }) {
  const form = useForm(`ticket:assign:${ticket.id}`, { assigneeId: ticket.assigneeId ?? "" });
  const [issue, setIssue] = useState<string | null>(null);
  return (
    <form
      className="inset stack"
      noValidate
      data-testid="ticket-assign"
      onSubmit={(event) => {
        event.preventDefault();
        setIssue(null);
        void form.save("ticket.assign", { id: ticket.id, expectedVersion: ticket.version, assigneeId: form.value.assigneeId || null }, onDone, onDone, (failure) => setIssue(failure.issues[0]?.message ?? failure.message));
      }}
    >
      <div className="field">
        <label className="label" htmlFor={`assign-${ticket.id}`}>Assigned to</label>
        <select id={`assign-${ticket.id}`} value={form.value.assigneeId} onChange={(event) => form.set({ assigneeId: event.target.value })}>
          <option value="">Nobody yet</option>
          {options.assignees.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
        </select>
      </div>
      {issue && <p className="error-text" role="alert">{issue}</p>}
      {!issue && form.problem}
      <div className="actions">
        <button type="submit" className="button" disabled={form.busy || form.value.assigneeId === (ticket.assigneeId ?? "")}>{form.busy ? "Saving…" : "Save assignment"}</button>
      </div>
    </form>
  );
}

function EditForm({ ticket, options, onCancel, onDone, onStale }: FormProps & { options: TicketOptions }) {
  const form = useForm(`ticket:edit:${ticket.id}`, { categoryId: ticket.categoryId, priorityId: ticket.priorityId, dueDate: ticket.dueDate ?? "", labId: ticket.itemId ? "" : (ticket.labId ?? "") });
  const [issue, setIssue] = useState<string | null>(null);
  const value = form.value;
  return (
    <form
      className="stack"
      noValidate
      data-testid="ticket-edit"
      onSubmit={(event) => {
        event.preventDefault();
        setIssue(null);
        void form.save("ticket.update", { id: ticket.id, expectedVersion: ticket.version, categoryId: value.categoryId, priorityId: value.priorityId, dueDate: value.dueDate || null, labId: ticket.itemId ? ticket.labId : value.labId || null, itemId: ticket.itemId }, onDone, onStale, (failure) => setIssue(failure.issues[0]?.message ?? failure.message));
      }}
    >
      <div className="field">
        <label className="label" htmlFor="edit-category">Category</label>
        <select id="edit-category" value={value.categoryId} onChange={(event) => form.set({ ...value, categoryId: event.target.value })}>
          {!options.categories.some((entry) => entry.id === ticket.categoryId) && <option value={ticket.categoryId}>{ticket.category}</option>}
          {options.categories.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
        </select>
      </div>
      <div className="field">
        <label className="label" htmlFor="edit-priority">Priority</label>
        <select id="edit-priority" value={value.priorityId} onChange={(event) => form.set({ ...value, priorityId: event.target.value })}>
          {!options.priorities.some((entry) => entry.id === ticket.priorityId) && <option value={ticket.priorityId}>{ticket.priority}</option>}
          {options.priorities.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
        </select>
      </div>
      <div className="field">
        <label className="label" htmlFor="edit-due">Due date (optional)</label>
        <input id="edit-due" type="date" value={value.dueDate} onChange={(event) => form.set({ ...value, dueDate: event.target.value })} />
      </div>
      {!ticket.itemId && (
        <div className="field">
          <label className="label" htmlFor="edit-lab">Site</label>
          <select id="edit-lab" value={value.labId} onChange={(event) => form.set({ ...value, labId: event.target.value })}>
            <option value="">No site: a general request</option>
            {options.sites.map((entry) => <option key={entry.id} value={entry.id}>{entry.code} – {entry.name}</option>)}
          </select>
        </div>
      )}
      {issue && <p className="error-text" role="alert">{issue}</p>}
      {!issue && form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy}>{form.busy ? "Saving…" : "Save details"}</button>
        <button type="button" className="button quiet" onClick={() => { form.abandon(); onCancel(); }}>Cancel</button>
      </div>
    </form>
  );
}

function LinkForm({ ticket, linkable, onCancel, onDone }: { ticket: Ticket; linkable: Linkable[]; onCancel: () => void; onDone: () => void }) {
  const form = useForm(`ticket:link:${ticket.id}`, { target: "" });
  const [issue, setIssue] = useState<string | null>(null);
  const chosen = linkable.find((entry) => entry.id === form.value.target);
  return (
    <form
      className="inset stack"
      noValidate
      data-testid="ticket-link"
      onSubmit={(event) => {
        event.preventDefault();
        setIssue(null);
        if (!chosen) return setIssue("Choose an issue or a work order.");
        void form.save("ticket.link", { ticketId: ticket.id, issueId: chosen.kind === "issue" ? chosen.id : null, workOrderId: chosen.kind === "workOrder" ? chosen.id : null }, onDone, onDone, (failure) => setIssue(failure.issues[0]?.message ?? failure.message));
      }}
    >
      {linkable.length === 0 ? (
        <p className="muted">This asset has no other issue or work order to link. Raise one on the asset first.</p>
      ) : (
        <div className="field">
          <label className="label" htmlFor={`link-${ticket.id}`}>Issue or work order of {ticket.itemTag}</label>
          <select id={`link-${ticket.id}`} value={form.value.target} onChange={(event) => form.set({ target: event.target.value })}>
            <option value="">Choose one</option>
            {linkable.map((entry) => <option key={entry.id} value={entry.id}>{entry.ref}: {entry.title} ({entry.kind === "issue" ? `issue ${entry.status}` : entry.status})</option>)}
          </select>
        </div>
      )}
      {issue && <p className="error-text" role="alert">{issue}</p>}
      {!issue && form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy || linkable.length === 0}>{form.busy ? "Saving…" : "Link"}</button>
        <button type="button" className="button quiet" onClick={() => { form.abandon(); onCancel(); }}>Cancel</button>
      </div>
    </form>
  );
}
