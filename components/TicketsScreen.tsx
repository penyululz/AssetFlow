"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError, read, upload } from "@/lib/client/api";
import { formatDate, formatDateTime } from "@/lib/client/format";
import type { Ticket, TicketOptions, TicketStatus, TicketView } from "@/lib/client/types";
import { useEscape } from "@/lib/client/useEscape";
import { useShell } from "./AppShell";
import { Icon } from "./Icon";
import { useForm } from "./useForm";

export const TICKET_STATUS: Record<TicketStatus, { label: string; tone: "info" | "warn" | "good" | "muted"; next: string }> = {
  new: { label: "New", tone: "info", next: "Submitted. Support reviews it." },
  triaged: { label: "Triaged", tone: "info", next: "Sorted and prioritised. Ready to be given to someone." },
  in_progress: { label: "In progress", tone: "info", next: "Someone is handling it." },
  waiting: { label: "Waiting", tone: "warn", next: "Paused. The reason is shown on the ticket." },
  resolved: { label: "Resolved", tone: "good", next: "Support says it is done. The requester checks and confirms." },
  closed: { label: "Closed", tone: "muted", next: "Finished." },
};
const PRIORITY_TONE: Record<string, "bad" | "warn" | undefined> = { "priority.critical": "bad", "priority.high": "warn" };

/** Status in words first; the colour only supports it. */
export function TicketStatusChip({ status }: { status: TicketStatus }) {
  return (
    <span className="status-chip" data-tone={TICKET_STATUS[status].tone} title={TICKET_STATUS[status].next} data-testid="ticket-status">
      {TICKET_STATUS[status].label}
    </span>
  );
}
export function PriorityChip({ ticket }: { ticket: Pick<Ticket, "priority" | "priorityKey"> }) {
  return (
    <span className="status-chip" data-tone={PRIORITY_TONE[ticket.priorityKey ?? ""]}>
      {ticket.priority}
    </span>
  );
}

const FILTERS = ["view", "q", "status", "category", "priority", "assignee", "lab", "due", "item"] as const;
type Filter = Record<(typeof FILTERS)[number], string>;
type Page = { tickets: Ticket[]; total: number; nextCursor: string | null; counts: Record<TicketView, number> & { support: boolean } };

const SUPPORT_VIEWS: { key: TicketView; label: string; hint: string }[] = [
  { key: "unassigned", label: "Unassigned", hint: "Open tickets nobody has been given yet" },
  { key: "assigned", label: "Assigned to me", hint: "Open tickets you are handling" },
  { key: "open", label: "Open", hint: "Every ticket that is not resolved or closed" },
  { key: "waiting", label: "Waiting", hint: "Paused, with the reason on the ticket" },
  { key: "confirm", label: "Awaiting confirmation", hint: "Resolved, waiting for the requester to confirm" },
  { key: "overdue", label: "Overdue", hint: "Open and past the due date" },
  { key: "mine", label: "My tickets", hint: "Tickets you raised yourself" },
  { key: "all", label: "All", hint: "Every ticket you can open, closed ones included" },
];

export function TicketsScreen() {
  const shell = useShell();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const urlKey = FILTERS.map((key) => params.get(key) ?? "").join("\u0000");
  const fromUrl = () => Object.fromEntries(FILTERS.map((key) => [key, params.get(key) ?? ""])) as Filter;
  const [filter, setFilterState] = useState<Filter>(fromUrl);
  const [search, setSearch] = useState(params.get("q") ?? "");
  useEffect(() => {
    setFilterState(fromUrl());
    setSearch(params.get("q") ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlKey]);

  const [options, setOptions] = useState<TicketOptions | null>(null);
  const [page, setPage] = useState<Page | null>(null);
  const [rows, setRows] = useState<Ticket[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [adding, setAdding] = useState(params.get("new") === "1");
  const generation = useRef(0);

  useEffect(() => {
    read<TicketOptions>("/api/tickets/options", { timeoutMs: 8_000 })
      .then(setOptions)
      .catch(() => undefined); // the list works without the filter choices
  }, []);

  // Support opens on the queue that needs someone; everyone else on their own tickets.
  const support = page?.counts.support ?? options?.support ?? false;
  const view = (filter.view || (support ? "open" : "mine")) as TicketView;
  const query = FILTERS.filter((key) => key !== "view" && filter[key]).map((key) => `${key}=${encodeURIComponent(filter[key])}`).join("&");
  const address = `/api/tickets?view=${view}${query ? `&${query}` : ""}`;

  const load = useCallback(async () => {
    const mine = ++generation.current;
    try {
      const found = await read<Page>(address);
      if (mine !== generation.current) return;
      setPage(found);
      setRows(found.tickets);
      setLoadError(null);
    } catch (error) {
      if (mine !== generation.current) return;
      setLoadError(error instanceof ApiError ? error.message : "Could not refresh the list of tickets.");
      setPage((current) => current ?? { tickets: [], total: 0, nextCursor: null, counts: { mine: 0, unassigned: 0, assigned: 0, open: 0, waiting: 0, confirm: 0, overdue: 0, all: 0, support: false } });
    }
  }, [address]);
  useEffect(() => void load(), [load]);
  useEffect(() => shell.onChanges((changes) => (changes.reload || changes.changes.some((change) => change.entity === "ticket")) && void load()), [shell, load]);

  async function loadMore() {
    if (!page?.nextCursor || loadingMore) return;
    const mine = generation.current;
    setLoadingMore(true);
    try {
      const more = await read<Page>(`${address}&cursor=${page.nextCursor}`);
      if (mine !== generation.current) return;
      setRows((current) => [...current, ...more.tickets.filter((ticket) => !current.some((row) => row.id === ticket.id))]);
      setPage({ ...more, tickets: [] });
    } catch {
      if (mine === generation.current) setLoadError("Could not load more tickets.");
    } finally {
      if (mine === generation.current) setLoadingMore(false);
    }
  }

  function setFilter(patch: Partial<Filter>) {
    const next = { ...filter, ...patch };
    setFilterState(next);
    const search = new URLSearchParams();
    for (const key of FILTERS) if (next[key]) search.set(key, next[key]);
    router.replace(search.size ? `${pathname}?${search}` : pathname);
  }
  const narrowed = FILTERS.some((key) => key !== "view" && filter[key]);
  const clear = () => {
    setSearch("");
    router.replace(filter.view ? `${pathname}?view=${filter.view}` : pathname);
  };
  const views = support ? SUPPORT_VIEWS : SUPPORT_VIEWS.filter((entry) => entry.key === "mine");

  return (
    <div className="stack-lg">
      <header className="page-head">
        <div>
          <h1>Tickets</h1>
          <p className="muted">
            {support
              ? "Requests for help, about an asset or about anything else. A ticket is the conversation and the triage; the work itself stays in Issues and work orders."
              : "Ask for help, about an asset or about anything else, and follow what happens."}
          </p>
        </div>
        <div className="actions">
          <button type="button" className="button primary" onClick={() => setAdding(true)} aria-expanded={adding} data-testid="new-ticket">
            <Icon name="plus" /> New ticket
          </button>
        </div>
      </header>

      {/* The queues: each is a way of looking at the same tickets, with how many are in it now. */}
      {views.length > 1 && (
        <div className="tabs" role="tablist" aria-label="Ticket queues" data-testid="ticket-queues">
          {views.map((entry) => (
            <button key={entry.key} type="button" role="tab" id={`queue-${entry.key}`} aria-selected={view === entry.key} aria-controls="ticket-list" tabIndex={view === entry.key ? 0 : -1} title={entry.hint} onClick={() => setFilter({ view: entry.key })}
              onKeyDown={(event) => {
                if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
                const at = views.findIndex((candidate) => candidate.key === view);
                const next = views[(at + (event.key === "ArrowRight" ? 1 : views.length - 1)) % views.length]!;
                setFilter({ view: next.key });
                document.getElementById(`queue-${next.key}`)?.focus();
              }}>
              {entry.label}
              {page && <span className="tab-count">{page.counts[entry.key]}</span>}
            </button>
          ))}
        </div>
      )}

      <div className="card workspace-tools">
        <form className="toolbar" role="search" onSubmit={(event) => { event.preventDefault(); setFilter({ q: search.trim() }); }}>
          <div className="tool-group">
            <div className="field grow">
              <label className="label" htmlFor="ticket-search">Search</label>
              <div className="search-row">
                <input id="ticket-search" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Reference such as TKT-000123, or words from the subject" />
                <button type="submit" className="button"><Icon name="search" /> Search</button>
              </div>
            </div>
            <div className="field">
              <label className="label" htmlFor="ticket-status">Status</label>
              <select id="ticket-status" value={filter.status} onChange={(event) => setFilter({ status: event.target.value })}>
                <option value="">Any status</option>
                {(Object.keys(TICKET_STATUS) as TicketStatus[]).map((key) => <option key={key} value={key}>{TICKET_STATUS[key].label}</option>)}
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="ticket-category">Category</label>
              <select id="ticket-category" value={filter.category} onChange={(event) => setFilter({ category: event.target.value })}>
                <option value="">Any category</option>
                {options?.categories.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="ticket-priority">Priority</label>
              <select id="ticket-priority" value={filter.priority} onChange={(event) => setFilter({ priority: event.target.value })}>
                <option value="">Any priority</option>
                {options?.priorities.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
              </select>
            </div>
          </div>
          {support && (
            <div className="tool-group" role="group" aria-labelledby="ticket-narrow">
              <p className="tool-title" id="ticket-narrow">Narrow by person, site and due date</p>
              <div className="field">
                <label className="label" htmlFor="ticket-assignee">Assigned to</label>
                <select id="ticket-assignee" value={filter.assignee} onChange={(event) => setFilter({ assignee: event.target.value })}>
                  <option value="">Anyone</option>
                  <option value="none">Nobody yet</option>
                  {options?.assignees.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
                </select>
              </div>
              <div className="field">
                <label className="label" htmlFor="ticket-lab">Site</label>
                <select id="ticket-lab" value={filter.lab} onChange={(event) => setFilter({ lab: event.target.value })}>
                  <option value="">Any site</option>
                  <option value="none">No site (general requests)</option>
                  {options?.sites.map((entry) => <option key={entry.id} value={entry.id}>{entry.code} – {entry.name}</option>)}
                </select>
              </div>
              <div className="field">
                <label className="label" htmlFor="ticket-due">Due on or before</label>
                <input id="ticket-due" type="date" value={filter.due} onChange={(event) => setFilter({ due: event.target.value })} />
              </div>
              {narrowed && (
                <button type="button" className="button quiet" onClick={clear} data-testid="ticket-reset">
                  <Icon name="close" size={16} /> Reset all filters
                </button>
              )}
            </div>
          )}
        </form>
      </div>

      {loadError && (
        <p className="notice" role="status" data-testid="ticket-list-error">
          <Icon name="info" /> {loadError}
          <button type="button" className="button quiet" onClick={() => void load()}>Refresh</button>
        </p>
      )}

      <div id="ticket-list" role="tabpanel" aria-labelledby={views.length > 1 ? `queue-${view}` : undefined} className="stack">
        {page === null ? (
          <div className="skeleton" role="status" aria-busy="true" aria-label="Loading tickets" />
        ) : rows.length === 0 ? (
          <div className="empty">
            <Icon name="ticket" size={32} />
            {narrowed ? (
              <>
                <p>No tickets match these filters.</p>
                <button type="button" className="button" onClick={clear}>Clear filters</button>
              </>
            ) : page.counts.all === 0 ? (
              <>
                <p>No tickets yet.</p>
                <span>Describe what you need, add a photo if it helps, and choose the asset if it is about one. You can follow the reply here.</span>
                <button type="button" className="button primary" onClick={() => setAdding(true)}>Submit the first ticket</button>
              </>
            ) : (
              <p>Nothing in this queue.</p>
            )}
          </div>
        ) : (
          <>
            <p className="muted" aria-live="polite" data-testid="ticket-count">
              {page.total} {page.total === 1 ? "ticket" : "tickets"}
              {rows.length < page.total ? `, showing ${rows.length}` : ""}
            </p>
            <div className="table-wrap">
              <table className="inventory tickets" data-testid="tickets">
                <thead>
                  <tr>
                    <th scope="col">Reference</th>
                    <th scope="col">Subject</th>
                    <th scope="col">Status</th>
                    <th scope="col">Priority</th>
                    <th scope="col">Category</th>
                    {support && <th scope="col">Requester</th>}
                    {support && <th scope="col">Assigned to</th>}
                    <th scope="col">Site and asset</th>
                    <th scope="col">Due</th>
                    <th scope="col">Last activity</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((ticket) => (
                    <tr key={ticket.id}>
                      <td data-label="Tag"><span className="tag">{ticket.ref}</span></td>
                      <th scope="row" data-label="Subject"><Link href={`/tickets/${ticket.id}`}>{ticket.subject}</Link></th>
                      <td data-label="Status"><TicketStatusChip status={ticket.status} /></td>
                      <td data-label="Priority"><PriorityChip ticket={ticket} /></td>
                      <td data-label="Category">{ticket.category}</td>
                      {support && <td data-label="Requester">{ticket.contactName ? `${ticket.contactName} (entered by ${ticket.requester})` : ticket.requester}</td>}
                      {support && <td data-label="Assigned to">{ticket.assignee ?? <span className="muted">Nobody yet</span>}</td>}
                      <td data-label="Site and asset">
                        {ticket.lab ?? <span className="muted">General request</span>}
                        {ticket.itemTag && <span className="type-line muted">{ticket.itemTag} {ticket.itemName}</span>}
                      </td>
                      <td data-label="Due">
                        {ticket.dueDate ? formatDate(ticket.dueDate) : <span className="muted">Not set</span>}
                        {ticket.overdue && <span className="chip-status" data-tone="bad"><Icon name="warning" size={16} /> Overdue</span>}
                      </td>
                      <td data-label="Last activity">{formatDateTime(ticket.lastActivityAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {page.nextCursor && (
              <button type="button" className="button start" onClick={loadMore} disabled={loadingMore}>
                {loadingMore ? "Loading…" : "Show more tickets"}
              </button>
            )}
          </>
        )}
      </div>

      {adding && (
        <NewTicketPanel
          options={options}
          onClose={() => setAdding(false)}
          onSaved={(ticket) => {
            setAdding(false);
            shell.toast({ message: `Submitted ${ticket.ref}.`, actionLabel: "Open", onAction: () => router.push(`/tickets/${ticket.id}`) });
            void load();
          }}
        />
      )}
    </div>
  );
}

export type KeptFile = { id: string; name: string; size: number };
export const MAX_FILES = 5;

/**
 * Files for a ticket or a reply: up to five, a photo or a PDF, 10 MB each. A file is sent as soon as it is chosen,
 * and only becomes part of the ticket when the form is saved; what is listed here is exactly what will be attached.
 */
export function FilePicker({ id, files, onChange, disabled }: { id: string; files: KeptFile[]; onChange: (files: KeptFile[]) => void; disabled?: boolean }) {
  const [sending, setSending] = useState(false);
  const [issue, setIssue] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  async function add(chosen: FileList | null) {
    if (!chosen?.length) return;
    setIssue(null);
    const room = MAX_FILES - files.length;
    if (chosen.length > room) setIssue(`Up to ${MAX_FILES} files. ${room > 0 ? `Only the first ${room} ${room === 1 ? "was" : "were"} added.` : "Remove one first."}`);
    setSending(true);
    let kept = files;
    for (const file of Array.from(chosen).slice(0, Math.max(room, 0))) {
      try {
        const stored = await upload(file, "ticket");
        kept = [...kept, { id: stored.id, name: stored.name, size: stored.size }];
        onChange(kept);
      } catch (failure) {
        setIssue(`${file.name}: ${failure instanceof ApiError ? failure.message : "could not be sent."}`);
      }
    }
    setSending(false);
    if (input.current) input.current.value = "";
  }
  return (
    <div className="field">
      <label className="label" htmlFor={id}>Photos or PDFs (optional)</label>
      <input id={id} ref={input} type="file" multiple accept="image/jpeg,image/png,image/webp,application/pdf" disabled={disabled || sending || files.length >= MAX_FILES} onChange={(event) => void add(event.target.files)} aria-describedby={`${id}-hint`} />
      <span className="hint" id={`${id}-hint`}>
        {sending ? "Sending…" : `Up to ${MAX_FILES} files, 10 MB each: JPEG, PNG, WebP or PDF.`}
      </span>
      {issue && <span className="field-error" role="alert">{issue}</span>}
      {files.length > 0 && (
        <ul className="picked" aria-label="Files to attach">
          {files.map((file) => (
            <li key={file.id}>
              <span className="picked-name">{file.name}</span>
              <span className="muted">{Math.max(1, Math.round(file.size / 1024))} KB</span>
              <button type="button" className="button small quiet" onClick={() => onChange(files.filter((entry) => entry.id !== file.id))} aria-label={`Remove ${file.name}`}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type Draft = { subject: string; description: string; categoryId: string; priorityId: string; labId: string; itemId: string; itemLabel: string; contactName: string; files: KeptFile[] };
type Asset = { id: string; tag: string; name: string; lab: string };

export function NewTicketPanel({ options, onClose, onSaved, asset }: { options: TicketOptions | null; onClose: () => void; onSaved: (ticket: Ticket) => void; asset?: { id: string; label: string } }) {
  const uid = useId();
  const form = useForm<Draft>(asset ? `ticket:new:${asset.id}` : "ticket:new", { subject: "", description: "", categoryId: "", priorityId: "", labId: "", itemId: asset?.id ?? "", itemLabel: asset?.label ?? "", contactName: "", files: [] });
  const value = form.value;
  const set = (patch: Partial<Draft>) => form.set({ ...value, ...patch });
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [find, setFind] = useState("");
  const [found, setFound] = useState<Asset[] | null>(null);
  const close = () => {
    form.abandon();
    onClose();
  };
  useEscape(close);
  const medium = options?.priorities.find((entry) => entry.key === "priority.medium")?.id ?? "";

  async function lookUp() {
    setFound(null);
    try {
      setFound((await read<{ assets: Asset[] }>(`/api/tickets/assets?q=${encodeURIComponent(find.trim())}${value.labId ? `&lab=${value.labId}` : ""}`)).assets);
    } catch {
      setFound([]);
    }
  }

  const error = (path: string) => issues[path] && <span className="field-error" id={`${uid}-${path}-error`} role="alert">{issues[path]}</span>;
  const described = (path: string) => (issues[path] ? { "aria-invalid": true, "aria-describedby": `${uid}-${path}-error` } : {});

  return (
    <aside className="panel" role="dialog" aria-labelledby={`${uid}-title`} data-testid="new-ticket-panel">
      <header className="panel-head">
        <h2 id={`${uid}-title`}>New ticket</h2>
        <button type="button" className="button quiet icon-button" onClick={close} aria-label="Close">
          <Icon name="close" />
        </button>
      </header>
      <form
        className="panel-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          setIssues({});
          setFailure(null);
          void form.save<{ ticket: Ticket }>(
            "ticket.create",
            { subject: value.subject, description: value.description, categoryId: value.categoryId, priorityId: value.priorityId || medium || null, labId: value.itemId ? null : value.labId || null, itemId: value.itemId || null, contactName: value.contactName, fileIds: value.files.map((file) => file.id) },
            (saved) => onSaved(saved.ticket),
            () => undefined,
            (refused) => {
              setIssues(Object.fromEntries(refused.issues.map((entry) => [entry.path, entry.message])));
              if (refused.issues.length === 0) setFailure(refused.message);
            },
          );
        }}
      >
        <div className="panel-body stack">
          {Object.keys(issues).length > 0 && (
            <div className="error-summary" role="alert" data-testid="error-summary">
              <p><Icon name="warning" /> The ticket was not submitted. What you entered is kept.</p>
            </div>
          )}
          <div className="field">
            <label className="label" htmlFor={`${uid}-subject`}>Subject</label>
            <input id={`${uid}-subject`} type="text" value={value.subject} onChange={(event) => set({ subject: event.target.value })} autoComplete="off" autoFocus maxLength={200} {...described("subject")} />
            <span className="hint">A few words: what is wrong, or what you need.</span>
            {error("subject")}
          </div>
          <div className="field">
            <label className="label" htmlFor={`${uid}-description`}>Description</label>
            <textarea id={`${uid}-description`} rows={6} value={value.description} onChange={(event) => set({ description: event.target.value })} {...described("description")} />
            <span className="hint">What happened, where, since when, and what you have already tried.</span>
            {error("description")}
          </div>
          <div className="field-row">
            <div className="field">
              <label className="label" htmlFor={`${uid}-category`}>Category</label>
              <select id={`${uid}-category`} value={value.categoryId} onChange={(event) => set({ categoryId: event.target.value })} {...described("categoryId")}>
                <option value="">Choose a category</option>
                {options?.categories.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
              </select>
              {error("categoryId")}
            </div>
            <div className="field">
              <label className="label" htmlFor={`${uid}-priority`}>Priority</label>
              <select id={`${uid}-priority`} value={value.priorityId || medium} onChange={(event) => set({ priorityId: event.target.value })} {...described("priorityId")}>
                {options?.priorities.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
              </select>
              {error("priorityId")}
            </div>
          </div>

          <fieldset className="classification stack">
            <legend className="label">What it is about (optional)</legend>
            <p className="hint">Leave this empty for a general request. Choose an asset if the ticket is about one; its site is then taken from the asset.</p>
            {value.itemId ? (
              <p className="picked" data-testid="ticket-asset">
                <span className="picked-name">{value.itemLabel}</span>
                {!asset && (
                  <button type="button" className="button small quiet" onClick={() => set({ itemId: "", itemLabel: "" })}>
                    Remove asset
                  </button>
                )}
              </p>
            ) : (options?.sites.length ?? 0) === 0 ? (
              <p className="muted">No sites are available to you, so this will be a general request.</p>
            ) : (
              <>
                <div className="field">
                  <label className="label" htmlFor={`${uid}-lab`}>Site</label>
                  <select id={`${uid}-lab`} value={value.labId} onChange={(event) => { set({ labId: event.target.value }); setFound(null); }} {...described("labId")}>
                    <option value="">No site: a general request</option>
                    {options?.sites.map((entry) => <option key={entry.id} value={entry.id}>{entry.code} – {entry.name}</option>)}
                  </select>
                  {error("labId")}
                </div>
                <div className="field">
                  <label className="label" htmlFor={`${uid}-find`}>Asset</label>
                  <div className="search-row">
                    <input id={`${uid}-find`} type="search" value={find} onChange={(event) => setFind(event.target.value)} placeholder="Tag or name" onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void lookUp(); } }} {...described("itemId")} />
                    <button type="button" className="button" onClick={() => void lookUp()}>Find asset</button>
                  </div>
                  {error("itemId")}
                  {found && (found.length === 0 ? (
                    <span className="hint" role="status">No asset matches. The ticket can be submitted without one.</span>
                  ) : (
                    <ul className="pick-results" aria-label="Matching assets">
                      {found.map((entry) => (
                        <li key={entry.id}>
                          <span className="tag small">{entry.tag}</span>
                          <span className="picked-name">{entry.name}</span>
                          <span className="muted">{entry.lab}</span>
                          <button type="button" className="button small" onClick={() => { set({ itemId: entry.id, itemLabel: `${entry.tag} ${entry.name}, ${entry.lab}` }); setFound(null); setFind(""); }} aria-label={`Choose ${entry.tag} ${entry.name}`}>
                            Choose
                          </button>
                        </li>
                      ))}
                    </ul>
                  ))}
                </div>
              </>
            )}
          </fieldset>

          {options?.support && (
            <div className="field">
              <label className="label" htmlFor={`${uid}-contact`}>Raised for (optional)</label>
              <input id={`${uid}-contact`} type="text" value={value.contactName} onChange={(event) => set({ contactName: event.target.value })} autoComplete="off" maxLength={120} />
              <span className="hint">The person who asked, when you are entering this for someone else.</span>
            </div>
          )}
          <FilePicker id={`${uid}-files`} files={value.files} onChange={(files) => set({ files })} disabled={form.busy} />
          {error("fileIds")}
          {failure && <p className="error-text" role="alert">{failure}</p>}
          {!failure && form.problem}
        </div>
        <footer className="panel-foot">
          <button type="submit" className="button primary" disabled={form.busy}>
            {form.busy ? "Submitting…" : "Submit ticket"}
          </button>
          <button type="button" className="button quiet" onClick={close}>
            Cancel
          </button>
        </footer>
      </form>
    </aside>
  );
}
