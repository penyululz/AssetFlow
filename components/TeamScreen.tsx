"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { ApiError, newRequestId, post, read } from "@/lib/client/api";
import { formatDateTime } from "@/lib/client/format";
import type { TicketOptions } from "@/lib/client/types";
import type { TeamStatus } from "@/lib/server/team";
import type { PendingChange, ReviewItem } from "@/lib/sync/device";
import { useShell } from "./AppShell";
import { Icon } from "./Icon";
import { TicketStatusChip } from "./TicketsScreen";

type TeamTicket = { id: string; subject: string; pending: boolean; snapshot: { ticket: { ref: string; status: "new" | "triaged" | "in_progress" | "waiting" | "resolved" | "closed"; lastActivityAt: string }; conversation: { comments: { id: string; author: string; body: string; at: string }[] } } | null };
type Loaded = { status: TeamStatus; tickets: TeamTicket[]; pending: PendingChange[]; review: ReviewItem[]; options: TicketOptions | null };

const failText = (failure: unknown) => (failure instanceof ApiError ? (failure.issues[0]?.message ?? failure.message) : "AssetFlow did not answer. Try again.");

/**
 * The team workspace, as seen from this computer: link it, see what is waiting to be sent and what the team
 * workspace refused, and read and write the team's tickets, online or offline within the lease.
 * Nothing here touches the local workspace's records.
 */
export function TeamScreen() {
  const shell = useShell();
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await read<Loaded>("/api/team"));
      setError(null);
    } catch (failure) {
      setError(failText(failure));
    }
  }, []);
  useEffect(() => void load(), [load]);

  async function act(op: string, body: Record<string, unknown> = {}, done?: (answer: Record<string, unknown>) => void) {
    setBusy(op);
    setError(null);
    try {
      const answer = await post<Record<string, unknown>>("/api/team", { op, ...body });
      done?.(answer);
      await load();
      return true;
    } catch (failure) {
      setError(failText(failure));
      return false;
    } finally {
      setBusy(null);
    }
  }

  if (!data) {
    return error ? (
      <p className="notice" role="status"><Icon name="info" /> {error}</p>
    ) : (
      <div className="skeleton" role="status" aria-busy="true" aria-label="Loading the team workspace" />
    );
  }
  const { status } = data;

  return (
    <div className="stack-lg">
      <header className="page-head">
        <div>
          <h1>Team workspace</h1>
          <p className="muted">
            {status.linked
              ? `Linked to ${status.address} as ${status.user?.name}. The team's tickets are copied here, and what you write offline is sent when this computer reaches the team workspace again.`
              : "Link this computer to your organisation's team workspace to see and raise the team's tickets here, also without a connection. Your local workspace stays exactly as it is."}
          </p>
        </div>
        {status.linked && (
          <div className="actions">
            <button type="button" className="button primary" onClick={() => void act("sync", {}, (answer) => {
              const report = answer.report as { reachable: boolean; revoked: boolean; sent: number; refused: number; received: number };
              shell.toast({ message: report.revoked ? "This computer is no longer accepted by the team workspace. Nothing pending was lost." : report.reachable ? `Synced. Sent ${report.sent}, refused ${report.refused}, received ${report.received}.` : "The team workspace could not be reached. Everything pending is kept." });
            })} disabled={busy !== null} data-testid="team-sync">
              {busy === "sync" ? "Syncing…" : "Sync now"}
            </button>
          </div>
        )}
      </header>

      {error && <p className="notice" role="alert" data-testid="team-error"><Icon name="warning" /> {error}</p>}

      {!status.linked ? (
        <LinkForm status={status} busy={busy} act={act} />
      ) : (
        <>
          <ul className="metrics" aria-label="Team workspace status" data-testid="team-status">
            <li><span className="total-label"><Icon name="clock" size={16} /> Pending sync</span><span className="total-value">{status.pending}</span><span className="total-scope">changes not sent yet</span></li>
            <li><span className="total-label"><Icon name="warning" size={16} /> To review</span><span className="total-value">{status.review}</span><span className="total-scope">refused by the team workspace</span></li>
            <li><span className="total-label"><Icon name="check" size={16} /> Last synced</span><span className="total-value total-small">{status.lastSyncAt ? formatDateTime(status.lastSyncAt) : "Never"}</span></li>
            <li><span className="total-label"><Icon name="monitor" size={16} /> Works offline until</span><span className="total-value total-small">{status.leaseUntil ? formatDateTime(status.leaseUntil) : "Not accepted"}</span></li>
          </ul>
          {!status.canWorkOffline && <p className="notice" role="status"><Icon name="info" /> This computer must reach the team workspace before it takes new changes. What is pending is kept.</p>}

          {data.review.length > 0 && <ReviewList items={data.review} busy={busy} act={act} />}
          {data.pending.length > 0 && (
            <section className="card stack" aria-labelledby="team-pending">
              <h2 id="team-pending">Waiting to be sent</h2>
              <ul className="resolution-list" data-testid="team-pending">
                {data.pending.map((change) => (
                  <li key={change.requestId}><strong>{change.summary}</strong> <span className="muted">written {formatDateTime(change.queuedAt)}</span></li>
                ))}
              </ul>
            </section>
          )}

          <div className="dash-grid">
            <section className="card stack" aria-labelledby="team-tickets">
              <h2 id="team-tickets">The team&apos;s tickets</h2>
              {data.tickets.length === 0 ? (
                <p className="muted">No tickets in the team workspace that you can open.</p>
              ) : (
                <ul className="work-list" data-testid="team-tickets">
                  {data.tickets.map((entry) => <TeamTicketRow key={entry.id} entry={entry} busy={busy} act={act} canWrite={status.canWorkOffline} />)}
                </ul>
              )}
            </section>
            <div className="dash-col">
              {data.options && status.canWorkOffline && <NewTeamTicket options={data.options} busy={busy} act={act} />}
              <section className="card stack" aria-labelledby="team-unlink">
                <h2 id="team-unlink">Unlink</h2>
                <p className="muted">Forgets this computer&apos;s key. The copy and anything waiting to be sent stay on this computer and are sent if you link the same workspace again. To stop this computer at the team workspace itself, remove it under Paired computers there.</p>
                <button type="button" className="button" onClick={() => void act("unlink")} disabled={busy !== null}>Unlink this computer</button>
              </section>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

type Act = (op: string, body?: Record<string, unknown>, done?: (answer: Record<string, unknown>) => void) => Promise<boolean>;

function LinkForm({ status, busy, act }: { status: TeamStatus; busy: string | null; act: Act }) {
  const uid = useId();
  const [address, setAddress] = useState(status.address ?? "");
  const [name, setName] = useState("");
  return (
    <section className="card stack" aria-labelledby={`${uid}-title`} data-testid="team-link">
      <h2 id={`${uid}-title`}>Link to a team workspace</h2>
      <ol className="flow" aria-label="Linking stages">
        <li aria-current={status.pairing ? undefined : "step"} data-done={status.pairing ? true : undefined}><span className="step-number">1</span><span>Enter the address</span></li>
        <li aria-current={status.pairing ? "step" : undefined}><span className="step-number">2</span><span>Approve the code there</span></li>
        <li><span className="step-number">3</span><span>Finish here</span></li>
      </ol>
      {!status.pairing ? (
        <form className="stack" noValidate onSubmit={(event) => { event.preventDefault(); void act("connect", { address, name }); }}>
          <div className="form-grid">
            <div className="field">
              <label className="label" htmlFor={`${uid}-address`}>Team workspace address</label>
              <input id={`${uid}-address`} type="text" inputMode="url" value={address} onChange={(event) => setAddress(event.target.value)} placeholder="https://assets.example.org" autoComplete="url" spellCheck={false} />
              <span className="hint">Ask whoever runs your organisation&apos;s AssetFlow team workspace. It starts with https://.</span>
            </div>
            <div className="field">
              <label className="label" htmlFor={`${uid}-name`}>Name for this computer (optional)</label>
              <input id={`${uid}-name`} type="text" value={name} onChange={(event) => setName(event.target.value)} placeholder="Front desk PC" maxLength={80} />
            </div>
          </div>
          <div className="actions">
            <button type="submit" className="button primary" disabled={busy !== null || !address.trim()}>{busy === "connect" ? "Asking for a code…" : "Get a pairing code"}</button>
          </div>
        </form>
      ) : (
        <div className="stack" data-testid="team-pairing">
          <p>In a browser, sign in to the team workspace, open <strong>Paired computers</strong> at <span className="tag">{status.pairing.approveAt}</span> and enter this code:</p>
          <p className="pairing-code" aria-label={`Pairing code ${status.pairing.code.split("").join(" ")}`}>{status.pairing.code}</p>
          <p className="muted">The code works once and expires at {formatDateTime(status.pairing.expiresAt)}.</p>
          <div className="actions">
            <button type="button" className="button primary" onClick={() => void act("finish")} disabled={busy !== null}>{busy === "finish" ? "Checking…" : "I have approved it: finish linking"}</button>
            <button type="button" className="button quiet" onClick={() => void act("unlink")} disabled={busy !== null}>Cancel</button>
          </div>
        </div>
      )}
    </section>
  );
}

function ReviewList({ items, busy, act }: { items: ReviewItem[]; busy: string | null; act: Act }) {
  return (
    <section className="card stack" aria-labelledby="team-review" data-testid="team-review">
      <h2 id="team-review">Refused by the team workspace</h2>
      <p className="muted">These were written on this computer and the team workspace did not accept them. Nothing has been thrown away: send one again, or discard it once you have read it.</p>
      <ul className="work-list">
        {items.map((item, index) => (
          <li key={item.change.requestId} className="message" data-internal>
            <header><strong>{item.change.summary}</strong><span className="status-chip" data-tone="warn">{item.status === "conflict" ? "Changed meanwhile" : "Refused"}</span></header>
            <p>{item.message}</p>
            <p className="message-body muted">{String((item.change.payload as { body?: unknown; description?: unknown }).body ?? (item.change.payload as { description?: unknown }).description ?? "")}</p>
            <div className="actions">
              <button type="button" className="button small" onClick={() => void act("retry", { index, payload: item.change.payload })} disabled={busy !== null}>Send again as it is</button>
              <button type="button" className="button small quiet" onClick={() => void act("discard", { index })} disabled={busy !== null}>Discard</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function TeamTicketRow({ entry, busy, act, canWrite }: { entry: TeamTicket; busy: string | null; act: Act; canWrite: boolean }) {
  const [open, setOpen] = useState(false);
  const [reply, setReply] = useState("");
  const [requestId, setRequestId] = useState(newRequestId);
  const comments = entry.snapshot?.conversation.comments ?? [];
  return (
    <li className="card stack" data-pending={entry.pending || undefined}>
      <div className="transfer-head">
        {entry.snapshot ? <span className="tag">{entry.snapshot.ticket.ref}</span> : <span className="status-chip" data-tone="muted">Pending sync</span>}
        <strong>{entry.subject}</strong>
        {entry.snapshot && <TicketStatusChip status={entry.snapshot.ticket.status} />}
        <button type="button" className="button small quiet" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? "Hide" : "Open"}</button>
      </div>
      {open && (
        <>
          <ol className="messages">
            {comments.map((comment) => (
              <li key={comment.id} className="message"><header><strong>{comment.author}</strong><span className="muted">{formatDateTime(comment.at)}</span></header><p className="message-body">{comment.body}</p></li>
            ))}
          </ol>
          {canWrite && (
            <form className="stack" noValidate onSubmit={async (event) => { event.preventDefault(); if (await act("comment", { ticketId: entry.id, body: reply, requestId })) { setReply(""); setRequestId(newRequestId()); } }}>
              <div className="field">
                <label className="label" htmlFor={`reply-${entry.id}`}>Reply</label>
                <textarea id={`reply-${entry.id}`} rows={3} value={reply} onChange={(event) => setReply(event.target.value)} />
                <span className="hint">Kept here and sent at the next sync.</span>
              </div>
              <div className="actions"><button type="submit" className="button" disabled={busy !== null || !reply.trim()}>Add reply</button></div>
            </form>
          )}
        </>
      )}
    </li>
  );
}

function NewTeamTicket({ options, busy, act }: { options: TicketOptions; busy: string | null; act: Act }) {
  const uid = useId();
  const [value, setValue] = useState({ subject: "", description: "", categoryId: "" });
  const [requestId, setRequestId] = useState(newRequestId);
  return (
    <form className="card stack" noValidate data-testid="team-new-ticket" onSubmit={async (event) => { event.preventDefault(); if (await act("ticket", { ...value, requestId })) { setValue({ subject: "", description: "", categoryId: "" }); setRequestId(newRequestId()); } }}>
      <h2>New team ticket</h2>
      <div className="field"><label className="label" htmlFor={`${uid}-s`}>Subject</label><input id={`${uid}-s`} type="text" value={value.subject} onChange={(event) => setValue({ ...value, subject: event.target.value })} maxLength={200} /></div>
      <div className="field"><label className="label" htmlFor={`${uid}-d`}>Description</label><textarea id={`${uid}-d`} rows={4} value={value.description} onChange={(event) => setValue({ ...value, description: event.target.value })} /></div>
      <div className="field">
        <label className="label" htmlFor={`${uid}-c`}>Category</label>
        <select id={`${uid}-c`} value={value.categoryId} onChange={(event) => setValue({ ...value, categoryId: event.target.value })}>
          <option value="">Choose a category</option>
          {options.categories.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
        </select>
      </div>
      <p className="hint">Kept on this computer and sent at the next sync. It gets its reference once the team workspace accepts it.</p>
      <div className="actions"><button type="submit" className="button primary" disabled={busy !== null}>Add to the team workspace</button></div>
    </form>
  );
}
