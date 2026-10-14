"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ApiError, read } from "@/lib/client/api";
import { formatDate, formatDateTime } from "@/lib/client/format";
import { todayIn } from "@/lib/domain/weeks";
import { saveFailureText, useKept, useSaver, useSaveSettled } from "@/lib/client/save";
import type { Checkout, CheckoutRequest } from "@/lib/client/types";
import { useShell } from "./AppShell";
import { Icon } from "./Icon";
import { Stepper } from "./ItemFields";
import { useForm } from "./useForm";

type Target = { id: string; name: string; tag: string; quantity: number };
type Person = { id: string; name: string };
type Loaded = { checkouts: Checkout[]; nextCursor: string | null; requests: CheckoutRequest[]; awaitingMe: Checkout[]; people: Person[] };
type OpenForm = { kind: "handout" | "return" | "recover" | "decline" | "request" | "declineRequest"; id?: string; requestId?: string; quantity?: number };

const ACCEPTANCE: Record<Checkout["acceptance"], { label: string; tone: string } | null> = {
  not_required: null,
  pending: { label: "Waiting for them to confirm receipt", tone: "info" },
  accepted: { label: "Receipt confirmed", tone: "good" },
  declined: { label: "Receipt disputed by the recipient: needs sorting out", tone: "bad" },
  cancelled: { label: "Returned before it was confirmed", tone: "muted" },
};
const RETURN_REASON = { return: "Returned", declined: "Declined and returned", recovery: "Found and put back, by an administrator", lost: "Written off as lost, by an administrator" } as const;
const units = (count: number) => `${count} ${count === 1 ? "unit" : "units"}`;

/**
 * Who has what. With `item`, it is that item's Custody tab: hand out, take back, requests and history.
 * Without, it is the Checkouts page: what is waiting for you, everything that is out, and open requests.
 */
/* `canHandOut` is false for an item that is archived, retired or in transit: nothing new can go out, but what is out can still be returned. */
export function CheckoutsScreen({ item, canHandOut = true, onChanged }: { item?: Target; canHandOut?: boolean; onChanged?: () => void }) {
  const shell = useShell();
  const canWrite = shell.summary.canAddItems;
  const isAdmin = shell.user.role === "administrator";
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showReturned, setShowReturned] = useState(Boolean(item));
  const openKept = useKept<OpenForm | null>(shell.user.id, `custody:open:${item?.id ?? "all"}`, null);
  const open = openKept.value;
  const setOpen = (next: OpenForm | null) => (next ? openKept.set(next) : openKept.clear());
  const url = `/api/checkouts?${item ? `item=${item.id}` : ""}${showReturned ? "" : "&active=1"}`;

  const load = useCallback(async () => {
    try {
      setData(await read<Loaded>(url));
      setError(null);
    } catch (failure) {
      setError(saveFailureText(failure));
      setData((current) => current ?? { checkouts: [], nextCursor: null, requests: [], awaitingMe: [], people: [] });
    }
  }, [url]);
  useEffect(() => void load(), [load]);
  // A save that finished after its form was closed and opened again still shows up here.
  useSaveSettled(load);

  async function showMore() {
    if (!data?.nextCursor) return;
    try {
      const next = await read<Loaded>(`${url}&after=${encodeURIComponent(data.nextCursor)}`);
      setData({ ...data, checkouts: [...data.checkouts, ...next.checkouts], nextCursor: next.nextCursor });
    } catch (failure) {
      setError(saveFailureText(failure));
    }
  }
  const done = async (message: string) => {
    setOpen(null);
    shell.toast({ message });
    onChanged?.(); // the item page shows availability, which depends on what is checked out
    await load();
  };

  const active = (data?.checkouts ?? []).filter((entry) => entry.status === "active");
  const out = active.reduce((sum, entry) => sum + entry.outstanding, 0);
  const free = item ? item.quantity - out : 0;
  const openRequests = (data?.requests ?? []).filter((entry) => entry.status === "pending" || entry.status === "partly_fulfilled");

  return (
    <div className="stack-lg">
      {!item && (
        <header className="page-head">
          <div>
            <h1>Checkouts</h1>
            <p className="muted">Equipment and tools that are in someone&apos;s hands, and requests for them. To hand something out, open the item and choose its Custody tab.</p>
          </div>
        </header>
      )}
      {error && (
        <p className="notice" role="status">
          <Icon name="info" /> {error}
          <button type="button" className="button quiet" onClick={() => void load()}>
            Refresh
          </button>
        </p>
      )}

      {data && data.awaitingMe.length > 0 && (
        <section className="card stack" aria-labelledby="awaiting-title">
          <h2 id="awaiting-title">Waiting for you to confirm ({data.awaitingMe.length})</h2>
          <ul className="work-list" data-testid="awaiting-me">
            {data.awaitingMe.map((entry) => (
              <li key={entry.id} className="stack">
                <p>
                  <span className="tag small">{entry.tag}</span> <strong>{entry.itemName}</strong>
                  {entry.quantity > 1 ? `, ${units(entry.outstanding)}` : ""}. Handed to you by {entry.checkedOutBy}, {formatDateTime(entry.checkedOutAt)}.
                  {entry.dueDate ? ` Due back ${formatDate(entry.dueDate)}.` : ""}
                </p>
                {open?.kind === "decline" && open.id === entry.id ? (
                  <NoteForm formKey={`custody:decline:${entry.id}`} title={`You do not have ${entry.tag}, or it is wrong`} label="What is wrong?" hint="This tells the site. The item stays recorded as out until the site finds it and records its return, or accounts for it." button="Tell the site" action="checkout.respond" payload={(note) => ({ id: entry.id, expectedVersion: entry.version, decision: "declined", note })} onCancel={() => setOpen(null)} onStale={load} onSaved={() => done(`The site has been told. ${entry.tag} stays recorded as out until they sort it out.`)} />
                ) : (
                  <ConfirmButtons entry={entry} onDecline={() => setOpen({ kind: "decline", id: entry.id })} onStale={load} onSaved={() => done(`Confirmed that you have ${entry.tag}.`)} />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="stack" aria-labelledby="out-title">
        <div className="section-head">
          <h2 id="out-title">{item ? "Custody" : "Out now"}</h2>
          {item && canWrite && canHandOut && !open && (
            <button type="button" className="button primary small" onClick={() => setOpen({ kind: "handout" })} disabled={free < 1}>
              <Icon name="plus" size={16} /> Hand out
            </button>
          )}
        </div>
        {item && data && (
          <p data-testid="custody-summary">
            {out === 0 ? (item.quantity === 1 ? "At the site: not checked out." : `All ${units(item.quantity)} are at the site.`) : item.quantity === 1 ? "Checked out." : `${out} of ${units(item.quantity)} checked out; ${free} free.`}
          </p>
        )}
        {!item && (
          <label className="choice">
            <input type="checkbox" checked={showReturned} onChange={(event) => setShowReturned(event.target.checked)} />
            Show returned as well
          </label>
        )}
        {open?.kind === "handout" && open.requestId && data && !openRequests.some((entry) => entry.id === open.requestId) && (
          <p className="notice" role="alert">
            <Icon name="info" /> That request has been fulfilled or cancelled, so nothing can be handed out for it.
            <button type="button" className="button quiet" onClick={() => setOpen(null)}>
              Close
            </button>
          </p>
        )}
        {open?.kind === "handout" && item && data && (!open.requestId || openRequests.some((entry) => entry.id === open.requestId)) && (
          <HandoutForm key={`handout:${item.id}:${open.requestId ?? "new"}`} item={item} free={free} people={data.people} request={openRequests.find((entry) => entry.id === open.requestId)} onCancel={() => setOpen(null)} onStale={load} onSaved={(saved) => done(`Handed ${saved.quantity > 1 ? `${units(saved.quantity)} of ` : ""}${item.tag} to ${saved.recipient}.`)} />
        )}
        {data === null ? (
          <div className="skeleton" role="status" aria-busy="true" aria-label="Loading checkouts" />
        ) : data.checkouts.length === 0 ? (
          <p className="muted">{item ? "This item has never been checked out." : "Nothing is checked out."}</p>
        ) : (
          <ul className="work-list" data-testid="checkouts">
            {data.checkouts.map((entry) => {
              const acceptance = ACCEPTANCE[entry.acceptance];
              return (
                <li key={entry.id} className="card stack" data-ref={entry.ref}>
                  <div className="transfer-head">
                    <span className="tag plain">{entry.ref}</span>
                    <strong>{entry.recipient}</strong>
                    <span className="muted">{{ user: "Staff member", person: "Person", location: "Place" }[entry.recipientKind]}</span>
                    {entry.status === "active" ? (
                      <span className="status-chip" data-tone="info">
                        {entry.quantity > 1 ? `${entry.outstanding} of ${entry.quantity} out` : "Out"}
                      </span>
                    ) : (
                      <span className="status-chip" data-tone="good">
                        <Icon name="check" size={16} /> Returned
                      </span>
                    )}
                    {entry.overdue && (
                      <span className="status-chip" data-tone="bad">
                        <Icon name="warning" size={16} /> Overdue
                      </span>
                    )}
                    {acceptance && (
                      <span className="status-chip" data-tone={acceptance.tone}>
                        {acceptance.label}
                      </span>
                    )}
                  </div>
                  <p className="muted">
                    {!item && (
                      <>
                        <span className="tag small">{entry.tag}</span> <Link href={`/inventory/${entry.itemId}?tab=custody`}>{entry.itemName}</Link>.{" "}
                      </>
                    )}
                    Handed out {formatDateTime(entry.checkedOutAt)} by {entry.checkedOutBy}. Due back: {entry.dueDate ? formatDate(entry.dueDate) : "no date set"}.
                    {entry.purpose ? ` For: ${entry.purpose}.` : ""}
                    {entry.requestRef ? ` Request ${entry.requestRef}.` : ""}
                    {entry.acceptanceNote ? ` Recipient's note: ${entry.acceptanceNote}.` : ""}
                  </p>
                  {entry.returns.length > 0 && (
                    <ul className="resolution-list" aria-label={`Returns on ${entry.ref}`}>
                      {entry.returns.map((row, index) => (
                        <li key={index}>
                          <strong>
                            {RETURN_REASON[row.reason]}
                            {entry.quantity > 1 ? `: ${row.quantity}` : ""}
                          </strong>{" "}
                          <span className="muted">
                            {row.receivedBy}, {formatDateTime(row.returnedAt)}. {row.note}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {open?.id === entry.id && open.kind === "return" ? (
                    <ReturnForm entry={entry} onCancel={() => setOpen(null)} onStale={load} onSaved={(saved) => done(saved.status === "returned" ? `${entry.ref} returned.` : `${entry.ref}: ${units(saved.outstanding)} still out.`)} />
                  ) : open?.id === entry.id && open.kind === "recover" ? (
                    <RecoverForm entry={entry} onCancel={() => setOpen(null)} onStale={load} onSaved={(saved) => done(saved.returns.at(-1)?.reason === "lost" ? `${entry.ref} closed. The missing units have been taken off the record.` : `${entry.ref} closed. The units are available again.`)} />
                  ) : (
                    entry.status === "active" &&
                    canWrite && (
                      <div className="actions">
                        <button type="button" className="button small primary" onClick={() => setOpen({ kind: "return", id: entry.id })} aria-label={`Record the return of ${entry.ref}`}>
                          Record return
                        </button>
                        {isAdmin && (
                          <button type="button" className="button small quiet" onClick={() => setOpen({ kind: "recover", id: entry.id })} aria-label={`Close ${entry.ref}: found or lost`}>
                            It cannot be returned normally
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
        {data?.nextCursor && (
          <button type="button" className="button start" onClick={() => void showMore()}>
            Show more
          </button>
        )}
      </section>

      <section className="stack" aria-labelledby="requests-title">
        <div className="section-head">
          <h2 id="requests-title">Requests</h2>
          {item && !open && (
            <button type="button" className="button small" onClick={() => setOpen({ kind: "request" })}>
              <Icon name="plus" size={16} /> Request this item
            </button>
          )}
        </div>
        {open?.kind === "request" && item && <RequestForm item={item} onCancel={() => setOpen(null)} onStale={load} onSaved={(saved) => done(`Requested as ${saved.ref}. Nothing is set aside until it is handed out.`)} />}
        {data && (item ? data.requests : openRequests).length === 0 ? (
          <p className="muted">{item ? "No requests for this item." : "No open requests."}</p>
        ) : (
          <ul className="work-list" data-testid="requests">
            {(item ? (data?.requests ?? []) : openRequests).map((entry) => {
              const isOpen = entry.status === "pending" || entry.status === "partly_fulfilled";
              const own = entry.requesterId === shell.user.id;
              return (
                <li key={entry.id} className="card stack" data-ref={entry.ref}>
                  <div className="transfer-head">
                    <span className="tag plain">{entry.ref}</span>
                    <strong>
                      {entry.requester} asks for {units(entry.quantity)}
                    </strong>
                    <span className="status-chip" data-tone={isOpen ? "info" : entry.status === "fulfilled" ? "good" : "muted"}>
                      {{ pending: "Waiting", partly_fulfilled: `${entry.fulfilledQuantity} of ${entry.quantity} handed out`, fulfilled: "Handed out", cancelled: "Cancelled" }[entry.status]}
                    </span>
                  </div>
                  <p className="muted">
                    {!item && (
                      <>
                        <span className="tag small">{entry.tag}</span> <Link href={`/inventory/${entry.itemId}?tab=custody`}>{entry.itemName}</Link>.{" "}
                      </>
                    )}
                    Asked {formatDateTime(entry.createdAt)}. Needed by: {entry.neededBy ? formatDate(entry.neededBy) : "no date given"}.{entry.purpose ? ` For: ${entry.purpose}.` : ""}
                    {entry.closeNote ? ` ${entry.closeNote}` : ""}
                  </p>
                  {open?.kind === "declineRequest" && open.id === entry.id ? (
                    <NoteForm formKey={`custody:declineRequest:${entry.id}`} title={own ? `Withdraw ${entry.ref}` : `Decline ${entry.ref}`} label={own ? "Reason (optional)" : "Why is it being declined?"} button={own ? "Withdraw request" : "Decline request"} action="request.cancel" payload={(note) => ({ id: entry.id, expectedVersion: entry.version, note })} onCancel={() => setOpen(null)} onStale={load} onSaved={() => done(`${entry.ref} cancelled.`)} />
                  ) : (
                    isOpen && (
                      <div className="actions">
                        {item && canWrite && canHandOut && (
                          <button type="button" className="button small primary" onClick={() => setOpen({ kind: "handout", requestId: entry.id })} disabled={free < 1} aria-label={`Hand out for ${entry.ref}`}>
                            Hand out for this request
                          </button>
                        )}
                        {(own || canWrite) && (
                          <button type="button" className="button small" onClick={() => setOpen({ kind: "declineRequest", id: entry.id })} aria-label={`${own ? "Withdraw" : "Decline"} ${entry.ref}`}>
                            {own ? "Withdraw" : "Decline"}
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
      </section>
    </div>
  );
}

function ConfirmButtons({ entry, onDecline, onSaved, onStale }: { entry: Checkout; onDecline: () => void; onSaved: () => void; onStale: () => void }) {
  const form = useForm(`custody:accept:${entry.id}`, null);
  return (
    <form
      className="stack"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.save("checkout.respond", { id: entry.id, expectedVersion: entry.version, decision: "accepted" }, onSaved, onStale);
      }}
    >
      {form.problem}
      <div className="actions">
        <button type="submit" className="button primary small" disabled={form.busy}>
          {form.busy ? "Saving…" : "I have it"}
        </button>
        <button type="button" className="button small" onClick={onDecline}>
          I do not have it, or it is wrong
        </button>
      </div>
    </form>
  );
}

function HandoutForm({ item, free, people, request, onCancel, onSaved, onStale }: { item: Target; free: number; people: Person[]; request?: CheckoutRequest; onCancel: () => void; onSaved: (checkout: Checkout) => void; onStale: () => void }) {
  const shell = useShell();
  const dueDays = shell.summary.settings.checkoutDueDays;
  const form = useForm(`custody:handout:${item.id}:${request?.id ?? "new"}`, {
    quantity: Math.max(1, Math.min(free, request?.outstanding ?? 1)),
    recipientKind: (shell.user.localWorkspace && !request ? "person" : "user") as Checkout["recipientKind"],
    recipientUserId: request?.requesterId ?? "",
    recipientName: "",
    purpose: request?.purpose ?? "",
    // The settings can suggest a due date; it is only a starting value and can be cleared.
    dueDate: dueDays ? new Date(Date.parse(`${todayIn()}T00:00:00Z`) + dueDays * 86_400_000).toISOString().slice(0, 10) : "",
    requireAcceptance: false,
  });
  const value = form.value;
  const set = (change: Partial<typeof value>) => form.set({ ...value, ...change });
  const most = Math.min(free, request?.outstanding ?? free);
  return (
    <form
      className="card stack"
      noValidate
      data-testid="handout-form"
      onSubmit={(event) => {
        event.preventDefault();
        void form.save<{ checkout: Checkout }>("checkout.create", { itemId: item.id, ...value, quantity: item.quantity > 1 ? value.quantity : 1, requestId: request?.id ?? null }, (result) => onSaved(result.checkout), onStale);
      }}
    >
      <h3>
        Hand out {item.name} {request ? `for ${request.ref}` : ""}
      </h3>
      {item.quantity > 1 && (
        <div className="field">
          <label className="label" htmlFor="handout-quantity">
            How many, of {most} that can go
          </label>
          <Stepper id="handout-quantity" value={value.quantity} min={1} onChange={(quantity) => set({ quantity: Math.min(quantity, Math.max(1, most)) })} />
        </div>
      )}
      <fieldset className="segmented">
        <legend className="label">Who or where is it going?</legend>
        {(
          [
            ...(!shell.user.localWorkspace ? [["user", "A staff member"] as const] : []),
            ["person", shell.user.localWorkspace ? "A person" : "Someone else"],
            ["location", "A place"],
          ] as const
        ).map(([kind, label]) => (
          <label key={kind}>
            <input type="radio" name="handout-kind" checked={value.recipientKind === kind} onChange={() => set({ recipientKind: kind, requireAcceptance: kind === "user" ? value.requireAcceptance : false })} />
            <span>{label}</span>
          </label>
        ))}
      </fieldset>
      {value.recipientKind === "user" ? (
        <div className="field">
          <label className="label" htmlFor="handout-user">
            Staff member
          </label>
          <select id="handout-user" value={value.recipientUserId} onChange={(event) => set({ recipientUserId: event.target.value })}>
            <option value="">Choose a person</option>
            {people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <div className="field">
          <label className="label" htmlFor="handout-name">
            {value.recipientKind === "person" ? "Their name, and class or contact" : "The place"}
          </label>
          <input id="handout-name" type="text" value={value.recipientName} onChange={(event) => set({ recipientName: event.target.value })} autoComplete="off" />
        </div>
      )}
      <div className="form-grid">
        <div className="field">
          <label className="label" htmlFor="handout-purpose">
            What for (optional)
          </label>
          <input id="handout-purpose" type="text" value={value.purpose} onChange={(event) => set({ purpose: event.target.value })} autoComplete="off" />
        </div>
        <div className="field">
          <label className="label" htmlFor="handout-due">
            Due back (optional)
          </label>
          <input id="handout-due" type="date" value={value.dueDate} onChange={(event) => set({ dueDate: event.target.value })} />
        </div>
      </div>
      {value.recipientKind === "user" && !shell.user.localWorkspace && (
        <label className="choice">
          <input type="checkbox" checked={value.requireAcceptance} onChange={(event) => set({ requireAcceptance: event.target.checked })} />
          Ask them to confirm they have received it
        </label>
      )}
      {form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy}>
          {form.busy ? "Saving…" : "Hand out"}
        </button>
        <button
          type="button"
          className="button quiet"
          onClick={() => {
            form.abandon();
            onCancel();
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

function ReturnForm({ entry, onCancel, onSaved, onStale }: { entry: Checkout; onCancel: () => void; onSaved: (checkout: Checkout) => void; onStale: () => void }) {
  const form = useForm(`custody:return:${entry.id}`, { quantity: entry.outstanding, note: "" });
  const quantity = Math.min(form.value.quantity, Math.max(1, entry.outstanding));
  const id = `return-${entry.id}`;
  return (
    <form
      className="stack inset"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.save<{ checkout: Checkout }>("checkout.return", { id: entry.id, expectedVersion: entry.version, quantity, note: form.value.note }, (result) => onSaved(result.checkout), onStale);
      }}
    >
      <h3>Record the return of {entry.ref}</h3>
      {entry.outstanding > 1 && (
        <div className="field">
          <label className="label" htmlFor={`${id}-quantity`}>
            How many came back, of {entry.outstanding} still out
          </label>
          <Stepper id={`${id}-quantity`} value={quantity} min={1} onChange={(value) => form.set({ ...form.value, quantity: Math.min(value, entry.outstanding) })} />
        </div>
      )}
      <div className="field">
        <label className="label" htmlFor={`${id}-note`}>
          Note (optional)
        </label>
        <input id={`${id}-note`} type="text" value={form.value.note} onChange={(event) => form.set({ ...form.value, note: event.target.value })} autoComplete="off" aria-describedby={`${id}-hint`} />
        <span className="hint" id={`${id}-hint`}>
          If it came back damaged, say so here and record an assessment of the item afterwards. A return does not change its condition.
        </span>
      </div>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy}>
          {form.busy ? "Saving…" : "Record return"}
        </button>
        <button
          type="button"
          className="button quiet"
          onClick={() => {
            form.abandon();
            onCancel();
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

function RequestForm({ item, onCancel, onSaved, onStale }: { item: Target; onCancel: () => void; onSaved: (request: CheckoutRequest) => void; onStale: () => void }) {
  const form = useForm(`custody:request:${item.id}`, { quantity: 1, purpose: "", neededBy: "" });
  const value = form.value;
  return (
    <form
      className="card stack"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.save<{ request: CheckoutRequest }>("request.create", { itemId: item.id, ...value }, (result) => onSaved(result.request), onStale);
      }}
    >
      <h3>Request {item.name}</h3>
      <p className="muted">A request asks the site&apos;s staff for the item. It does not set anything aside.</p>
      <div className="form-grid">
        {item.quantity > 1 && (
          <div className="field">
            <label className="label" htmlFor="request-quantity">
              How many, of {item.quantity}
            </label>
            <Stepper id="request-quantity" value={value.quantity} min={1} onChange={(quantity) => form.set({ ...value, quantity: Math.min(quantity, item.quantity) })} />
          </div>
        )}
        <div className="field">
          <label className="label" htmlFor="request-purpose">
            What for
          </label>
          <input id="request-purpose" type="text" value={value.purpose} onChange={(event) => form.set({ ...value, purpose: event.target.value })} autoComplete="off" />
        </div>
        <div className="field">
          <label className="label" htmlFor="request-needed">
            Needed by (optional)
          </label>
          <input id="request-needed" type="date" value={value.neededBy} onChange={(event) => form.set({ ...value, neededBy: event.target.value })} />
        </div>
      </div>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy}>
          {form.busy ? "Saving…" : "Send request"}
        </button>
        <button
          type="button"
          className="button quiet"
          onClick={() => {
            form.abandon();
            onCancel();
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

/** A one-field form for an action that needs a written reason. */
function NoteForm({ formKey, title, label, hint, button, action, payload, onCancel, onSaved, onStale }: { formKey: string; title: string; label: string; hint?: string; button: string; action: string; payload: (note: string) => unknown; onCancel: () => void; onSaved: () => void; onStale: () => void }) {
  const form = useForm(formKey, "");
  const id = formKey.replace(/[^a-z0-9]/gi, "-");
  return (
    <form
      className="stack inset"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.save(action, payload(form.value), onSaved, onStale);
      }}
    >
      <h3>{title}</h3>
      <div className="field">
        <label className="label" htmlFor={id}>
          {label}
        </label>
        <input id={id} type="text" value={form.value} onChange={(event) => form.set(event.target.value)} autoComplete="off" autoFocus aria-describedby={hint ? `${id}-hint` : undefined} />
        {hint && (
          <span className="hint" id={`${id}-hint`}>
            {hint}
          </span>
        )}
      </div>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy}>
          {form.busy ? "Saving…" : button}
        </button>
        <button
          type="button"
          className="button quiet"
          onClick={() => {
            form.abandon();
            onCancel();
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

/** An administrator closes a checkout its recipient cannot return, saying which is true: the units are back, or they are lost. */
function RecoverForm({ entry, onCancel, onSaved, onStale }: { entry: Checkout; onCancel: () => void; onSaved: (checkout: Checkout) => void; onStale: () => void }) {
  const form = useForm(`custody:recover:${entry.id}`, { disposition: "" as "" | "found" | "lost", note: "" });
  const value = form.value;
  const id = `recover-${entry.id}`;
  return (
    <form
      className="stack inset"
      noValidate
      data-testid="recover-form"
      onSubmit={(event) => {
        event.preventDefault();
        void form.save<{ checkout: Checkout }>("checkout.recover", { id: entry.id, expectedVersion: entry.version, disposition: value.disposition, note: value.note }, (result) => onSaved(result.checkout), onStale);
      }}
    >
      <h3>
        {entry.ref} cannot be returned by {entry.recipient}
      </h3>
      <fieldset className="segmented">
        <legend className="label">
          What is true of the {entry.outstanding > 1 ? `${entry.outstanding} units` : "item"}?
        </legend>
        <label>
          <input type="radio" name={id} checked={value.disposition === "found"} onChange={() => form.set({ ...value, disposition: "found" })} />
          <span>Found: physically back at the site</span>
        </label>
        <label>
          <input type="radio" name={id} checked={value.disposition === "lost"} onChange={() => form.set({ ...value, disposition: "lost" })} />
          <span>Lost: cannot be found</span>
        </label>
      </fieldset>
      <p className="hint">
        {value.disposition === "lost"
          ? "The missing units are taken off the record now: a single item is marked lost, a group is reduced by the number missing. They cannot be handed out again."
          : value.disposition === "found"
            ? "The units become available to hand out again. Choose this only if someone has seen them at the site."
            : "Choose one. A note alone does not put anything back into use."}
      </p>
      <div className="field">
        <label className="label" htmlFor={`${id}-note`}>
          {value.disposition === "lost" ? "What is known about the loss" : "Where they were found, and who checked"}
        </label>
        <input id={`${id}-note`} type="text" value={value.note} onChange={(event) => form.set({ ...value, note: event.target.value })} autoComplete="off" />
      </div>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy || !value.disposition}>
          {form.busy ? "Saving…" : value.disposition === "lost" ? "Write off as lost" : "Record as found"}
        </button>
        <button
          type="button"
          className="button quiet"
          disabled={form.busy}
          onClick={() => {
            form.abandon();
            onCancel();
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
