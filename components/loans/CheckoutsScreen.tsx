"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import {WorkspaceHelp,HelpLink} from "../shell/WorkspaceNav";
import { useAddressEcho } from "@/lib/client/address";
import { read } from "@/lib/client/api";
import { formatDate, formatDateTime } from "@/lib/client/format";
import { checkoutCapacity, reachesUnestablished, type CurrentCondition } from "@/lib/domain/condition";
import { todayIn } from "@/lib/domain/weeks";
import { loadFailureText, useKept, useSaveSettled } from "@/lib/client/save";
import type { Checkout, CheckoutRequest } from "@/lib/client/types";
import { useShell } from "../shell/AppShell";
import { Icon } from "../ui/Icon";
import { Stepper } from "../assets/ItemFields";
import { RecipientFields, useFreshRecipient } from "./RecipientFields";
import { ReturnMany } from "./ReturnMany";
import { useForm } from "../ui/useForm";

type Target = { id: string; name: string; tag: string; quantity: number };
/** What the hand-out form needs to explain what can go out. The server stays the rule; this only explains and disables Save. */
type Capacity = { quantity: number; checkedOut: number; individual: boolean; activeWork: number; current: CurrentCondition | null };
type Loaded = { checkouts: Checkout[]; nextCursor: string | null; requests: CheckoutRequest[]; awaitingMe: Checkout[] };
type OpenForm = { kind: "handout" | "return" | "due" | "recover" | "decline" | "request" | "declineRequest"; id?: string; requestId?: string; quantity?: number };

const ACCEPTANCE: Record<Checkout["acceptance"], { label: string; tone: string } | null> = {
  not_required: null,
  pending: { label: "Waiting for them to confirm receipt", tone: "info" },
  accepted: { label: "Receipt confirmed", tone: "good" },
  declined: { label: "Receipt disputed by the recipient: needs sorting out", tone: "bad" },
  cancelled: { label: "Returned before it was confirmed", tone: "muted" },
};
const RETURN_REASON = { return: "Returned", declined: "Declined and returned", recovery: "Found and put back", lost: "Written off as lost" } as const;
const units = (count: number) => `${count} ${count === 1 ? "unit" : "units"}`;

/**
 * Who has what. With `item`, it is that item's Custody tab: hand out, take back, requests and history.
 * Without, it is the Checkouts page: handovers waiting to be confirmed, everything that is out, and open requests.
 */
/* `canHandOut` is false for an item that is archived, retired or in transit: nothing new can go out, but what is out can still be returned. */
export function CheckoutsScreen({ item, canHandOut = true, capacity, onChanged }: { item?: Target; canHandOut?: boolean; capacity?: Capacity; onChanged?: () => void }) {
  const shell = useShell();
  const canWrite = shell.summary.canAddItems;
  // With what was asked for to get it, so an answer is never shown as the answer to something else.
  const [data, setData] = useState<(Loaded & { url: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showReturned, setShowReturned] = useState(Boolean(item));
  const openKept = useKept<OpenForm | null>(shell.user.id, `custody:open:${item?.id ?? "all"}`, null);
  const open = openKept.value;
  const setOpen = (next: OpenForm | null) => (next ? openKept.set(next) : openKept.clear());
  // What the page is narrowed to is in its address, so Home, the search box and a reload open the same loans.
  // The controls answer at once; the address follows.
  const params = useSearchParams();
  const router = useRouter();
  const askedQ = item ? "" : (params.get("q") ?? "");
  const askedOverdue = !item && params.get("overdue") === "1";
  const [filter, setFilterState] = useState({ q: askedQ, overdue: askedOverdue });
  const [typed, setTyped] = useState(askedQ);
  const addressOf = (of: { q: string; overdue: boolean }) => new URLSearchParams({ ...(of.q ? { q: of.q } : {}), ...(of.overdue ? { overdue: "1" } : {}) }).toString();
  const echo = useAddressEcho(addressOf({ q: askedQ, overdue: askedOverdue }));
  useEffect(() => {
    if (echo.isEcho()) return;
    setFilterState({ q: askedQ, overdue: askedOverdue });
    setTyped(askedQ);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askedQ, askedOverdue]);
  // What stands in the search box counts whichever control is used, so the list never shows something else than the box says.
  function setFilter(patch: Partial<typeof filter>) {
    const next = { ...filter, q: typed.trim(), ...patch };
    setFilterState(next);
    const query = addressOf(next);
    echo.writing(query);
    router.replace(query ? `/checkouts?${query}` : "/checkouts");
  }
  const { q, overdue } = filter;
  const url = `/api/checkouts?${item ? `item=${item.id}` : ""}${showReturned ? "" : "&active=1"}${overdue ? "&overdue=1" : ""}${q ? `&q=${encodeURIComponent(q)}` : ""}`;
  // Loans ticked to be returned together: always ones on this page that were ticked, never everything that matches.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  useEffect(() => setSelected(new Set()), [url]);

  // What is asked for in this very render. An answer to anything else, however late, is thrown away: one person's loans
  // must never appear under another's name.
  const asked = useRef(url);
  asked.current = url;
  const searching = data !== null && data.url !== url;

  const load = useCallback(async () => {
    try {
      const found = await read<Loaded>(url);
      if (asked.current !== url) return;
      setData({ ...found, url });
      setError(null);
    } catch (failure) {
      if (asked.current !== url) return;
      setError(loadFailureText(failure));
      // A list that could not be refreshed stays; one that belongs to another search does not.
      setData((current) => (current?.url === url ? current : { checkouts: [], nextCursor: null, requests: [], awaitingMe: [], url }));
    }
  }, [url]);
  useEffect(() => void load(), [load]);
  // A save that finished after its form was closed and opened again still shows up here.
  useSaveSettled(load);

  async function showMore() {
    if (!data?.nextCursor) return;
    try {
      const next = await read<Loaded>(`${url}&after=${encodeURIComponent(data.nextCursor)}`);
      if (asked.current !== url) return;
      setData({ ...data, checkouts: [...data.checkouts, ...next.checkouts], nextCursor: next.nextCursor });
    } catch (failure) {
      setError(loadFailureText(failure));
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
  const chosen = active.filter((entry) => selected.has(entry.id));
  // Chosen from "Can be lent now": the hand-out form is what the person came for, so it is open already. Once only.
  const lendNow = Boolean(item) && params.get("lend") === "1";
  const offered = useRef(false);
  useEffect(() => {
    if (!lendNow || offered.current || !data) return;
    offered.current = true;
    // Asked for once: left in the address, it would open the form again each time this tab is come back to.
    router.replace(`/inventory/${item!.id}?tab=custody`);
    if (canWrite && canHandOut && free > 0 && !openKept.value) openKept.set({ kind: "handout" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lendNow, data]);
  const openRequests = (data?.requests ?? []).filter((entry) => entry.status === "pending" || entry.status === "reserved" || entry.status === "partly_fulfilled");

  return (
    <div className="stack-lg">
      {!item && (
        <header className="page-head">
          <div>
            <h1>Loans</h1>
            <p className="muted">Who has borrowed what.</p>
          </div>
          <div className="actions">
            <Link className="button" href="/inventory?bucket=lend">Choose something to lend</Link>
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
          <h2 id="awaiting-title">Handovers waiting to be confirmed ({data.awaitingMe.length})</h2>
          <ul className="work-list" data-testid="awaiting-me">
            {data.awaitingMe.map((entry) => (
              <li key={entry.id} className="stack">
                <p>
                  <span className="tag small">{entry.tag}</span> <strong>{entry.itemName}</strong>
                  {entry.quantity > 1 ? `, ${units(entry.outstanding)}` : ""}. Handed to {entry.recipient} by {entry.checkedOutBy}, {formatDateTime(entry.checkedOutAt)}.
                  {entry.dueDate ? ` Due back ${formatDate(entry.dueDate)}.` : ""}
                </p>
                {open?.kind === "decline" && open.id === entry.id ? (
                  <NoteForm formKey={`custody:decline:${entry.id}`} title={`${entry.recipient} does not have ${entry.tag}, or it is wrong`} label="What is wrong?" hint="The item stays recorded as out until you find it and record its return, or account for it as lost." button="Save" action="checkout.respond" payload={(note) => ({ id: entry.id, expectedVersion: entry.version, decision: "declined", note })} onCancel={() => setOpen(null)} onStale={load} onSaved={() => done(`Saved. ${entry.tag} stays recorded as out until you record its return or account for it.`)} />
                ) : (
                  <ConfirmButtons entry={entry} onDecline={() => setOpen({ kind: "decline", id: entry.id })} onStale={load} onSaved={() => done(`Confirmed ${entry.recipient} has ${entry.tag}.`)} />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="stack" aria-labelledby="out-title">
        <div className="section-head">
          <h2 id="out-title">{item ? "Loans" : "Out now"}</h2>
          {item && canWrite && canHandOut && !open && (
            <button type="button" className="button primary small" onClick={() => setOpen({ kind: "handout" })} disabled={free < 1}>
              <Icon name="handout" size={16} /> Hand out
            </button>
          )}
        </div>
        {item && data && (
          <p data-testid="custody-summary">
            {out === 0 ? (item.quantity === 1 ? "At the site: not checked out." : `All ${units(item.quantity)} are at the site.`) : item.quantity === 1 ? "Checked out." : `${out} of ${units(item.quantity)} checked out; ${free} free.`}
          </p>
        )}
        {!item && (
          <form
            role="search"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              setFilter({});
            }}
          >
            <div className="field">
              <label className="label" htmlFor="loans-search">
                Find a loan
              </label>
              <div className="search-row">
                <input id="loans-search" type="search" value={typed} onChange={(event) => { setTyped(event.target.value); if (!event.target.value && q) setFilter({ q: "" }); }} placeholder="Who has it, what it is, its tag or CO number" />
                <button type="submit" className="button">
                  <Icon name="search" /> Search
                </button>
              </div>
            </div>
          </form>
        )}
        {!item && (
          <label className="choice">
            <input type="checkbox" checked={showReturned} onChange={(event) => setShowReturned(event.target.checked)} />
            Show returned as well
          </label>
        )}
        {!item && (
          <label className="choice">
            <input type="checkbox" checked={overdue} onChange={(event) => setFilter({ overdue: event.target.checked })} />
            Only loans past their return date
          </label>
        )}
        {open?.kind === "handout" && open.requestId && data && !openRequests.some((entry) => entry.id === open.requestId) && (
          <p className="notice" role="alert">
            <Icon name="info" /> That request is already fulfilled or cancelled.
            <button type="button" className="button quiet" onClick={() => setOpen(null)}>
              Close
            </button>
          </p>
        )}
        {open?.kind === "handout" && item && data && (!open.requestId || openRequests.some((entry) => entry.id === open.requestId)) && (
          <HandoutForm key={`handout:${item.id}:${open.requestId ?? "new"}`} item={item} free={free} focus={offered.current} capacity={capacity && { ...capacity, checkedOut: out }} request={openRequests.find((entry) => entry.id === open.requestId)} onCancel={() => setOpen(null)} onStale={load} onSaved={(saved) => done(`Handed ${saved.quantity > 1 ? `${units(saved.quantity)} of ` : ""}${item.tag} to ${saved.recipient}.`)} />
        )}
        {data === null ? (
          <div className="skeleton" role="status" aria-busy="true" aria-label="Loading loans" />
        ) : searching && data.checkouts.length === 0 ? (
          <p className="muted">Searching…</p>
        ) : error && data.checkouts.length === 0 ? null : data.checkouts.length === 0 ? (
          <p className="muted">{item ? "This item has never been checked out." : q ? `${showReturned ? "No loan" : "Nothing that is out"} matches “${q}”${overdue ? " and is past its return date" : ""}.${showReturned ? "" : " Tick “Show returned as well” to look through earlier loans."}` : overdue ? "No loan is past its return date." : "Nothing is checked out."}</p>
        ) : (
          <>
          {!item && (
            <div className="list-status">
              <p className="muted" aria-live="polite" data-testid="loan-count">
                {searching ? "Searching…" : `${data.nextCursor ? `The first ${data.checkouts.length} loans` : `${data.checkouts.length} ${data.checkouts.length === 1 ? "loan" : "loans"}`}${q ? ` matching “${q}”` : ""}`}
              </p>
              {canWrite && active.length > 1 && (
                <label className="choice">
                  <input type="checkbox" disabled={searching} checked={chosen.length === Math.min(active.length, 100)} onChange={(event) => setSelected(event.target.checked ? new Set(active.slice(0, 100).map((entry) => entry.id)) : new Set())} />
                  {active.length > 100 ? "Select the first 100" : `Select all ${active.length} shown`}
                </label>
              )}
            </div>
          )}
          {!item && canWrite && chosen.length > 0 && (
            <ReturnMany loans={chosen} onClear={() => setSelected(new Set())} onStale={load} onSaved={(saved) => { setSelected(new Set()); void done(`${saved.loans} ${saved.loans === 1 ? "loan" : "loans"} returned${saved.units !== saved.loans ? `, ${units(saved.units)}` : ""}.`); }} />
          )}
          <ul className="work-list" data-testid="checkouts" aria-busy={searching}>
            {data.checkouts.map((entry) => {
              const acceptance = ACCEPTANCE[entry.acceptance];
              return (
                <li key={entry.id} className="card stack" data-ref={entry.ref}>
                  <div className="transfer-head">
                    {!item && canWrite && entry.status === "active" ? (
                      <label className="choice">
                        <input
                          type="checkbox"
                          disabled={searching}
                          checked={selected.has(entry.id)}
                          aria-label={`Select ${entry.ref}, ${entry.itemName}`}
                          onChange={(event) => {
                            const next = new Set(selected);
                            if (event.target.checked) next.add(entry.id);
                            else next.delete(entry.id);
                            setSelected(next);
                          }}
                        />
                        <span className="tag plain">{entry.ref}</span>
                      </label>
                    ) : (
                      <span className="tag plain">{entry.ref}</span>
                    )}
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
                    {entry.conditionReason ? ` Handed out in this condition because: ${entry.conditionReason}${/[.!?]$/.test(entry.conditionReason) ? "" : "."}` : ""}
                    {entry.acceptanceNote ? ` Recipient's note: ${entry.acceptanceNote}.` : ""}
                  </p>
                  {entry.dueChanges.length > 0 && (
                    <ul className="resolution-list" aria-label={`Return dates of ${entry.ref}`}>
                      {entry.dueChanges.map((change, index) => (
                        <li key={index}>
                          <strong>
                            {change.to ? `Return date changed to ${formatDate(change.to)}` : "Return date removed"}
                          </strong>{" "}
                          <span className="muted">
                            {change.from ? `It was ${formatDate(change.from)}. ` : ""}{change.by}, {formatDateTime(change.at)}. {change.note}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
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
                  ) : open?.id === entry.id && open.kind === "due" ? (
                    <DueForm entry={entry} onCancel={() => setOpen(null)} onStale={load} onSaved={(saved) => done(saved.dueDate ? `${entry.ref} is now due back ${formatDate(saved.dueDate)}.` : `${entry.ref} has no return date now.`)} />
                  ) : open?.id === entry.id && open.kind === "recover" ? (
                    <RecoverForm entry={entry} onCancel={() => setOpen(null)} onStale={load} onSaved={(saved) => done(saved.returns.at(-1)?.reason === "lost" ? `${entry.ref} closed. The missing units have been taken off the record.` : `${entry.ref} closed. The units are available again.`)} />
                  ) : (
                    entry.status === "active" &&
                    canWrite && (
                      <div className="actions">
                        <button type="button" className="button small primary" onClick={() => setOpen({ kind: "return", id: entry.id })} aria-label={`Record return of ${entry.ref}`}>
                          Record return
                        </button>
                        <button type="button" className="button small" onClick={() => setOpen({ kind: "due", id: entry.id })} aria-label={`Change return date of ${entry.ref}`}>
                          Change return date
                        </button>
                        <button type="button" className="button small quiet" onClick={() => setOpen({ kind: "recover", id: entry.id })} aria-label={`Lost or damaged: ${entry.ref}`}>
                          Lost or damaged
                        </button>
                      </div>
                    )
                  )}
                </li>
              );
            })}
          </ul>
          </>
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
        {error ? null : data && (item ? data.requests : openRequests).length === 0 ? (
          <p className="muted">{item ? "No requests for this item." : "No open requests."}</p>
        ) : (
          <ul className="work-list" data-testid="requests">
            {(item ? (data?.requests ?? []) : openRequests).map((entry) => {
              const isOpen = entry.status === "pending" || entry.status === "reserved" || entry.status === "partly_fulfilled";
              const own = entry.requesterId === shell.user.id;
              return (
                <li key={entry.id} className="card stack" data-ref={entry.ref}>
                  <div className="transfer-head">
                    <span className="tag plain">{entry.ref}</span>
                    <strong>
                      {entry.requester} asks for {units(entry.quantity)}
                    </strong>
                    <span className="status-chip" data-tone={isOpen ? "info" : entry.status === "fulfilled" ? "good" : "muted"}>
                      {{ pending: "Waiting", reserved: `Reserved ${entry.reservedFrom} to ${entry.reservedUntil}`, partly_fulfilled: `${entry.fulfilledQuantity} of ${entry.quantity} handed out`, fulfilled: "Handed out", cancelled: "Cancelled" }[entry.status]}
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
          {form.busy ? "Saving…" : "Confirm handover"}
        </button>
        <button type="button" className="button small" onClick={onDecline}>
          They do not have it, or it is wrong
        </button>
      </div>
    </form>
  );
}

function HandoutForm({ item, free, capacity, request, focus, onCancel, onSaved, onStale }: { focus?: boolean; item: Target; free: number; capacity?: Capacity; request?: CheckoutRequest; onCancel: () => void; onSaved: (checkout: Checkout) => void; onStale: () => void }) {
  const form = useForm(`custody:handout:${item.id}:${request?.id ?? "new"}`, {
    ...useFreshRecipient(),
    quantity: Math.max(1, Math.min(free, request?.outstanding ?? 1)),
    recipientName: request?.requester ?? "",
    purpose: request?.purpose ?? "",
    conditionReason: "",
  });
  const value = form.value;
  const set = (change: Partial<typeof value>) => form.set({ ...value, ...change });
  const most = Math.min(free, request?.outstanding ?? free);
  const requested = item.quantity > 1 ? value.quantity : 1;
  const verdict = capacity ? checkoutCapacity({ ...capacity, requested }) : null;
  const refused = verdict?.verdict === "refused";
  const reasonNeeded = verdict?.verdict === "reason_needed";
  return (
    <form
      className="card stack"
      noValidate
      data-testid="handout-form"
      onSubmit={(event) => {
        event.preventDefault();
        void form.save<{ checkout: Checkout }>("checkout.create", { itemId: item.id, ...value, quantity: item.quantity > 1 ? value.quantity : 1, conditionReason: reasonNeeded ? value.conditionReason : "", requestId: request?.id ?? null }, (result) => onSaved(result.checkout), onStale);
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
      <RecipientFields id="handout" value={value} set={set} focus={focus} />
      {verdict && reachesUnestablished(verdict, requested) && <p className="hint">Condition not established. Look at it before it goes out.</p>}
      {reasonNeeded && (
        <div className="field">
          <label className="label" htmlFor="handout-reason">
            Why is it going out in this condition?
          </label>
          <textarea id="handout-reason" rows={3} value={value.conditionReason} onChange={(event) => set({ conditionReason: event.target.value })} aria-describedby="handout-reason-hint" />
          <span className="hint" id="handout-reason-hint">
            {verdict.why}
          </span>
        </div>
      )}
      {refused && (
        <p className="notice" role="alert">
          <Icon name="warning" /> {verdict.why}
        </p>
      )}
      {form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy || refused}>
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

/** Another return date while it stays with the same borrower. The loan goes on; what the date was is kept with it. */
function DueForm({ entry, onCancel, onSaved, onStale }: { entry: Checkout; onCancel: () => void; onSaved: (checkout: Checkout) => void; onStale: () => void }) {
  const form = useForm(`custody:due:${entry.id}`, { dueDate: entry.dueDate ?? "", note: "" });
  const id = `due-${entry.id}`;
  return (
    <form
      className="stack inset"
      noValidate
      data-testid="due-form"
      onSubmit={(event) => {
        event.preventDefault();
        void form.save<{ checkout: Checkout }>("checkout.due", { id: entry.id, expectedVersion: entry.version, ...form.value }, (result) => onSaved(result.checkout), onStale);
      }}
    >
      <h3>Change the return date of {entry.ref}</h3>
      <div className="form-grid">
        <div className="field">
          <label className="label" htmlFor={`${id}-date`}>
            Now due back
          </label>
          <input id={`${id}-date`} type="date" value={form.value.dueDate} onChange={(event) => form.set({ ...form.value, dueDate: event.target.value })} aria-describedby={`${id}-hint`} autoFocus />
          <span className="hint" id={`${id}-hint`}>
            {entry.dueDate ? `Until now: ${formatDate(entry.dueDate)}. ` : ""}Leave it empty for no return date.
          </span>
        </div>
        <div className="field">
          <label className="label" htmlFor={`${id}-note`}>
            Note (optional)
          </label>
          <input id={`${id}-note`} type="text" value={form.value.note} onChange={(event) => form.set({ ...form.value, note: event.target.value })} autoComplete="off" />
        </div>
      </div>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy}>
          {form.busy ? "Saving…" : "Save the new date"}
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
      <p className="muted">A request records that the item is wanted. It does not set anything aside.</p>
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

/** Closes a checkout its recipient cannot return, saying which is true: the units are back, or they are lost. */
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

import {FlowHeading,Glyph} from "../ui/FlowUI";
import {Button,Card,Confirm,Field,Status} from "../ui/WorkspaceUI";
import {useWorkspaceWrite} from "../shell/WorkspaceData";

export type PersonalLoan=Pick<Checkout,"id"|"version"|"itemName"|"tag"|"ref"|"quantity"|"outstanding"|"dueDate"|
  "included"|"checkedOutBy"|"checkedOutAt"|"acceptance"|"acceptanceAt"|"acceptanceNote"|"status">;
type Refresh={reload:()=>Promise<void>};

export function ReservedHandover({request:r,reload,handed}:Refresh & {request:CheckoutRequest;handed:(loan:Checkout)=>void}){
  const {save,feedback,busy}=useWorkspaceWrite<{checkout:Checkout}>();
  const [qty,set]=useState(String(r.outstanding));
  const [reason,describe]=useState("");
  const [included,pack]=useState("");
  const [dueDate,setDue]=useState(r.reservedUntil??"");
  const quantity=Number(qty);
  if(!r.reservedFrom || !r.reservedUntil) return null;
  if(todayIn()<r.reservedFrom || todayIn()>r.reservedUntil)
    return <p>{todayIn()<r.reservedFrom?"You can hand this out from "+formatDate(r.reservedFrom)+".":
      "The reserved dates have passed. Change the dates before handing this out."}</p>;
  const known=r.handout;
  const verdict=known?checkoutCapacity({...known,requested:Number.isInteger(quantity)&&quantity>0?quantity:1}):null;
  const stopped=known?.stopped?"This item is out of service. Record its return to service in Maintenance before lending it.":
    verdict?.verdict==="refused"?verdict.why:"";
  const doubtful=!stopped&&verdict?.verdict==="reason_needed";
  return <div className="af-wizard af-handover">
    <div className="af-meter"><strong>Hand out equipment</strong><span>Step 1 of 3</span>
      <div><i data-done="true"/><i/><i/></div>
    </div>
    <div className="af-panels">
    <section className="af-panel">
      <h2>Record the handover</h2>
      <Field label="Asset tag" value={r.tag} readOnly/>
      <Field label="Borrower" value={r.requester} readOnly/>
      <Field label="Included" value={included} maxLength={500} placeholder="Equipment and accessories" onChange={e=>pack(e.target.value)}/>
      <Field label="Due date" value={dueDate} type="date" min={todayIn()} max={r.reservedUntil} onChange={e=>setDue(e.target.value)}/>
      <Field type="number" label="Units to hand out" value={qty} min={1} max={r.outstanding} onChange={e=>set(e.target.value)}/>
      {stopped?<div className="af-advice af-caution" role="alert"><Glyph name="warning"/><span><strong>This cannot go out</strong>{stopped}</span></div>:
       doubtful?<><div className="af-advice af-caution" role="status"><Glyph name="warning"/><span><strong>Condition doubtful</strong>{verdict.why} Say why it is going out.</span></div>
        <Field label="Why is it going out in this condition?" required maxLength={500} value={reason} onChange={e=>describe(e.target.value)}/></>:
       verdict&&reachesUnestablished(verdict,quantity)&&<div className="af-advice af-caution" role="status"><Glyph name="warning"/>
        <span><strong>Condition not established</strong>Look at it before it goes out. You can still hand it out.</span></div>}
      <div className="ws-row">
      <Confirm title="Hand out" disabled={busy || !!stopped || doubtful&&!reason.trim() || !dueDate || dueDate<todayIn() || dueDate>r.reservedUntil || !Number.isInteger(quantity) || quantity<1 || quantity>r.outstanding}
        accept={()=>save("checkout.create",{itemId:r.itemId,requestId:r.id,requestVersion:r.version,recipientKind:"user",
          recipientUserId:r.requesterId,quantity,dueDate,included,purpose:r.purpose,conditionReason:doubtful?reason:""},({checkout})=>{handed(checkout);void reload();})}>
        <p>Give {quantity} of {r.tag} to {r.requester}, due {formatDate(dueDate)}? {quantity===1?"It counts":"They count"} as out immediately.</p>
        {included.trim()&&<p>Included · {included}</p>}
      </Confirm>
      <a className="ws-action" href={"/checkouts?lab="+r.labId}>Cancel</a>
      </div>
      {feedback}
    </section>
    <aside className="af-panel"><Glyph name="info"/><h2>Good to know</h2>
      <p>Confirm the tag, accessories and due date with the borrower. The reservation fixes the asset and recipient. The borrower confirms receipt after handout.</p>
      <a className="af-text" href={"/checkouts?lab="+r.labId+"&reservations=1"}>Review bookings</a>
        <HelpLink/>
      </aside>
    </div>
  </div>;
}

/** After a reserved handout: what was saved, who does what next, and the way on. */
export function HandoutRecorded({loan:c,site,close,next}:{loan:Checkout;site:string;close:()=>void;next:()=>void}){
  const root=useRef<HTMLDivElement>(null);
  useEffect(()=>{root.current?.querySelector("h1")?.focus({preventScroll:true});window.scrollTo(0,0);},[]);
  const waiting=c.acceptance==="pending";
  return <div ref={root} className="af-wizard af-handover" data-testid="handed-out">
    <FlowHeading kicker={"Loans  /  "+site} title="Handout recorded" subtitle={waiting?"Waiting for the borrower to confirm":"On loan"}/>
    <div className="af-panels">
      <section className="af-panel">
        <span className="af-tile"><Glyph name="check"/></span>
        <h2>{c.itemName} handed out</h2>
        <dl>
          <div><dt>Equipment</dt><dd>{c.tag}</dd></div>
          <div><dt>Reference</dt><dd>{c.ref}</dd></div>
          <div><dt>Quantity</dt><dd>{c.quantity}</dd></div>
          <div><dt>Borrower</dt><dd>{c.recipient}</dd></div>
          <div><dt>Return by</dt><dd>{c.dueDate?formatDate(c.dueDate):"No date recorded"}</dd></div>
        </dl>
        <div className="ws-row"><Button primary onClick={close}>Back to loans</Button><Button onClick={next}>Next handout</Button></div>
      </section>
      <aside className="af-panel"><Glyph name="clipboard"/><h2>What happens next</h2>
        <p>{waiting?c.recipient+" signs in and confirms receipt under My loans. ":""}When it comes back, choose Scan a return in Loans.</p>
        <HelpLink/>
      </aside>
    </div>
  </div>;
}

function Receipt({loan:c,personal=false}:{loan:PersonalLoan;personal?:boolean}){
  return <>
    <div className="ws-entry">
      <span><strong>{c.itemName}</strong><br/>{c.ref} · {c.tag} · {c.outstanding} still out of {c.quantity}</span>
      <Status warn={c.status==="active" && c.acceptance==="declined"}>
        {c.status==="returned"?"Closed":personal && c.acceptance==="pending"?"Waiting for your confirmation":ACCEPTANCE[c.acceptance]?.label??"On loan"}
      </Status>
    </div>
    {c.included&&<p>Included · {c.included}</p>}
    <p>Handed out by {c.checkedOutBy} · {formatDateTime(c.checkedOutAt)}{c.dueDate?" · Due "+formatDate(c.dueDate):""}</p>
    {c.acceptanceAt && <p>{c.acceptance==="declined"?"Disputed":"Confirmed"} · {formatDateTime(c.acceptanceAt)} {c.acceptanceNote}</p>}
  </>;
}

/** A hosted recipient sees their own handover. Only a refreshed server record can show the signed receipt. */
export function HandoverReceipt({loan:c, user, close, reload}:Refresh & {loan:PersonalLoan;user:string;close:()=>void}){
  const {save,feedback,busy}=useWorkspaceWrite();
  const help=useContext(WorkspaceHelp);
  const [step,go]=useState<"check"|"sign"|"problem">("check");
  const [note,change]=useState("");
  const [signature,sign]=useState("");
  const [received,tick]=useState(false);
  const root=useRef<HTMLDivElement>(null);
  const signed=c.acceptance==="accepted",signing=step==="sign",issue=step==="problem";
  const valid=received&&signature.trim()===user.trim()&&!!signature.trim();
  useEffect(()=>{
    window.scrollTo(0,0);
    root.current?.querySelector("h1")?.focus({preventScroll:true});
  },[step,signed]);
  function respond(decision:"accepted"|"declined"){
    if(busy||c.status!=="active"||c.acceptance!=="pending"||(decision==="accepted"?!valid:!note.trim()))return;
    save("checkout.respond",{id:c.id,expectedVersion:c.version,decision,
      note:decision==="accepted"?"Acknowledged by "+signature.trim():note.trim()},()=>{
        if(decision==="declined")close();
        void reload();
      });
  }
  const due=c.dueDate?formatDate(c.dueDate):"No date recorded";
  return <div className="af-wizard af-handover" ref={root}>
    <FlowHeading kicker="Loans  /  My account" title={signed?"Equipment received":signing?"Sign handover":issue?"Report a problem":"Confirm receipt"}
      subtitle={signed?"Handover accepted":undefined}/>
    {!signed&&<div className="af-meter">
      <strong>Equipment handover</strong><span>Step {signing?3:2} of 3</span>
      <div><i data-done="true"/><i data-done="true"/><i data-done={signing}/></div>
    </div>}
    <div className="af-panels">
      <section className="af-panel">
        {signed?<><span className="af-tile"><Glyph name="check"/></span>
          <h2>Your receipt is ready</h2>
          <dl>
            <div><dt>Asset</dt><dd>{c.tag}</dd></div>
            <div><dt>Reference</dt><dd>{c.ref}</dd></div>
            <div><dt>Accepted by</dt><dd>{user}</dd></div>
            <div><dt>Due</dt><dd>{due}</dd></div>
          </dl>
          <div className="ws-row">
            <Button primary onClick={close}>My loans</Button>
            <Button onClick={()=>{close();requestAnimationFrame(()=>document.getElementById("handover-"+c.id)?.focus());}}>View receipt</Button>
          </div>
        </>:signing?<><h2>Acknowledge receipt</h2>
          <dl><div><dt>Borrower</dt><dd>{user}</dd></div></dl>
          <Field label="Signature name" autoComplete="off" value={signature} disabled={busy} onChange={e=>sign(e.target.value)}/>
          {signature&&signature.trim()!==user.trim()&&<p role="status">Enter your name as shown above.</p>}
          <label className="af-choice"><input type="checkbox" checked={received} disabled={busy} onChange={e=>tick(e.target.checked)}/>
            <span className="af-copy"><strong>I received this equipment</strong><small>{c.quantity} × {c.tag}{c.dueDate?" · Return by "+due:""}</small></span>
          </label>
          <div className="ws-row">
            <Button primary disabled={!valid||busy} onClick={()=>respond("accepted")}>Accept handover</Button>
            <Button disabled={busy} onClick={()=>go("check")}>Back</Button>
          </div>
        </>:issue?<><h2>What went wrong?</h2>
          <p>{c.itemName} · {c.tag}</p>
          <Field label="Receipt note" required maxLength={500} value={note} disabled={busy} onChange={e=>change(e.target.value)}/>
          <div className="ws-row">
            <Confirm title="Dispute receipt" disabled={busy||!note.trim()} accept={()=>respond("declined")}>
              <p>Tell staff about this problem? The equipment stays on loan until staff resolve it.</p>
            </Confirm>
            <Button disabled={busy} onClick={()=>go("check")}>Back</Button>
          </div>
        </>:<><h2>Check what you received</h2>
          <dl>
            <div><dt>Equipment</dt><dd>{c.itemName}</dd></div>
            <div><dt>Asset tag</dt><dd>{c.tag}</dd></div>
            {c.quantity!==1&&<div><dt>Quantity</dt><dd>{c.quantity}</dd></div>}
            {c.included&&<div><dt>Includes</dt><dd>{c.included}</dd></div>}
            <div><dt>Return by</dt><dd>{due}</dd></div>
          </dl>
          <div className="af-responsibility"><Glyph name="info"/><div><strong>Your responsibility</strong><p>Check {c.quantity===1?"the item":c.quantity===2?"both items":`all ${c.quantity} items`}{c.included?" and accessories":""} before you confirm receipt.</p></div></div>
          <div className="ws-row">
            <Button primary onClick={()=>go("sign")}>Confirm details</Button>
            <Button onClick={()=>go("problem")}>Report a problem</Button>
          </div>
        </>}
        {feedback}
      </section>
      <aside className="af-panel"><Glyph name={signed?"clipboard":"info"}/><h2>{signed?"What happens next":"Good to know"}</h2>
        <p>{signed?"Keep this reference for the return. Sign out on shared computers.":issue?
          "Staff must record the return or recovery before the equipment becomes available.":
          signing?"Your acknowledgement records your account, the name you enter and the time. Staff can see it on the receipt.":
          "If the equipment or accessories differ from this list, report the difference before accepting."}</p>
        <div className="af-receipt-links">
          <button type="button" disabled={busy} className="af-text af-wide" onClick={help}>Help centre</button>
          {!signed&&<button type="button" className="af-text" disabled={busy} onClick={close}>Back to my loans</button>}
        </div>
      </aside>
    </div>
  </div>;
}

export function SharedCustody({personal,staff,receive,review}:{review:(id:string)=>void;personal:PersonalLoan[];staff:Checkout[];receive:(id:string)=>void}){
  return <>
    {!!personal.length && <Card title="My handovers">
      <ul className="ws-stack" data-testid="personal-loans">
        {personal.map(c=><li className="ws-stack" key={c.id} id={"handover-"+c.id} tabIndex={-1}><Receipt loan={c} personal/>
            {c.acceptance==="pending"&&c.status==="active"&&<div><Button primary onClick={()=>review(c.id)}>Review handover</Button></div>}
          </li>)}
      </ul>
    </Card>}
    {!!staff.length && <Card title="Handovers and returns">
      <ul className="ws-stack" data-testid="custody">
        {staff.map(c=><li key={c.id} className="ws-stack">
          <Receipt loan={c}/>
          <p>Recipient · {c.recipient}{c.purpose?" · "+c.purpose:""}</p>
          {c.returns.map((r,i)=><p key={i}>{r.reason} · {r.quantity} · {formatDateTime(r.returnedAt)} · {r.receivedBy} · {r.note}</p>)}
          {c.status==="active"&&<Button onClick={()=>receive(c.id)}>Record return</Button>}
        </li>)}
      </ul>
    </Card>}
  </>;
}
