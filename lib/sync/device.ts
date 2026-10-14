/**
 * The device side of a shared workspace: its offline copy, its outbox, and what it does when it reconnects.
 *
 * Kept deliberately apart from the local workspace. This copy lives in its own store (its own folder on disk)
 * and nothing here reads or writes the local workspace's records, so working in one never changes the other.
 *
 * Rules it holds to:
 *  - a change made offline is written to the outbox, durably, before the person is told it is pending;
 *  - what the server sent (snapshots) and what is still pending are kept apart, and a pull never overwrites
 *    a pending change;
 *  - nothing pending is ever dropped: applied changes leave the outbox, refused ones move to a review list
 *    with the server's reason, and everything else stays to be sent again;
 *  - offline changes are only accepted inside the lease. After it runs out the device keeps what is pending
 *    and asks to reconnect before taking more.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Bootstrap, Pull, PushAck, PushOperation, TicketSnapshot } from "@/lib/server/sync";

export const DEVICE_STATE_VERSION = 1;
const PUSH_BATCH = 50;
const HELD_BATCH = 500;

export type PendingChange = PushOperation & { queuedAt: string; /** Shown in "Pending sync". */ summary: string };
export type ReviewItem = { change: PendingChange; status: "rejected" | "conflict"; code: string; message: string; issues: { path: string; message: string }[]; at: string };

export type DeviceState = {
  version: number;
  /** Null until the first copy has been completed. */
  generation: string | null;
  cursor: number;
  leaseUntil: string | null;
  lastSyncAt: string | null;
  options: Bootstrap["options"];
  /** What the server last said, by ticket ID. Never edited locally. */
  tickets: Record<string, TicketSnapshot>;
  /** Changes made here and not yet acknowledged, oldest first. */
  outbox: PendingChange[];
  /** Temporary IDs that have been given their real ones. */
  resolved: Record<string, string>;
  /** Changes the workspace refused, kept for the person to read, correct or discard. */
  review: ReviewItem[];
};

export const emptyState = (): DeviceState => ({ version: DEVICE_STATE_VERSION, generation: null, cursor: 0, leaseUntil: null, lastSyncAt: null, options: null, tickets: {}, outbox: [], resolved: {}, review: [] });

/** Where the device's copy is kept. `save` must be durable: once it resolves, a restart finds what was saved. */
export type DeviceStore = { load: () => Promise<DeviceState | null>; save: (state: DeviceState) => Promise<void> };

/**
 * The copy as one file in the team workspace's own folder. Written beside its place and renamed over it, so an
 * interrupted write leaves the previous copy intact.
 */
export function fileDeviceStore(directory: string): DeviceStore {
  const file = path.join(directory, "team-cache.json");
  return {
    async load() {
      const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (text === null) return null;
      const state = JSON.parse(text) as DeviceState;
      return state.version === DEVICE_STATE_VERSION ? state : null;
    },
    async save(state) {
      await mkdir(directory, { recursive: true });
      const partial = `${file}.${randomUUID()}.part`;
      await writeFile(partial, JSON.stringify(state), { flag: "wx" });
      await rename(partial, file);
    },
  };
}

/** How the device reaches the workspace. Each call throws when the workspace cannot be reached. */
export type SyncTransport = {
  bootstrap: (cursor?: string) => Promise<Bootstrap>;
  pull: (body: { since: number; generation: string; held?: string[] }) => Promise<Pull>;
  push: (body: { operations: PushOperation[]; resolved: Record<string, string> }) => Promise<{ acks: PushAck[]; resolved: Record<string, string> }>;
  /** The lease as the workspace has it now, or null if the device is no longer accepted. */
  lease: () => Promise<string | null>;
};

/** The workspace over HTTPS, signed in with the device's own token. */
export function httpTransport(baseUrl: string, token: string, fetcher: typeof fetch = fetch): SyncTransport {
  const call = async <T>(pathname: string, body?: unknown): Promise<T> => {
    const response = await fetcher(`${baseUrl.replace(/\/+$/, "")}${pathname}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      // A connection that never answers must not keep a sync, and everything it holds, waiting for ever.
      signal: AbortSignal.timeout(60_000),
    });
    if (response.status === 401) throw new DeviceRevoked();
    if (!response.ok) throw new Error(`The workspace answered ${response.status}.`);
    return (await response.json()) as T;
  };
  return {
    bootstrap: (cursor) => call<Bootstrap>(`/api/sync/bootstrap${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`),
    pull: (body) => call<Pull>("/api/sync/pull", body),
    push: (body) => call<{ acks: PushAck[]; resolved: Record<string, string> }>("/api/sync/push", body),
    lease: async () => (await call<{ thisDevice: { leaseUntil: string } | null }>("/api/devices")).thisDevice?.leaseUntil ?? null,
  };
}

/** The workspace no longer accepts this device (it was removed, or the person's account was switched off). */
export class DeviceRevoked extends Error {
  constructor() {
    super("This computer is no longer paired with the team workspace. What is pending is kept. Pair it again to send it.");
  }
}
/** A change was attempted offline after the lease ran out. */
export class LeaseExpired extends Error {
  constructor() {
    super("This computer has been offline for more than seven days. Connect to the team workspace before making more changes. What is pending is kept.");
  }
}

export type SyncReport = { reachable: boolean; revoked: boolean; sent: number; refused: number; received: number; removed: number; restarted: boolean };

export class DeviceSync {
  private state: DeviceState = emptyState();
  private operations: Promise<unknown> = Promise.resolve();
  private constructor(private readonly store: DeviceStore, private readonly transport: SyncTransport) {}

  /** One state transition at a time, including its durable save and any sync acknowledgements. */
  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    const pending = this.operations.then(run);
    this.operations = pending.catch(() => undefined);
    return pending;
  }

  /** Publish a new state in memory only after it has been saved successfully. */
  private async save(next: DeviceState): Promise<void> {
    await this.store.save(next);
    this.state = next;
  }

  /** Opens the device's copy as it was left, pending changes included. */
  static async open(store: DeviceStore, transport: SyncTransport): Promise<DeviceSync> {
    const device = new DeviceSync(store, transport);
    device.state = (await store.load()) ?? emptyState();
    return device;
  }

  // ---- what the screens read ----

  /** Tickets as the person should see them now: the server's copies, then the ones created here and not yet sent. */
  tickets(): { id: string; subject: string; pending: boolean; snapshot: TicketSnapshot | null }[] {
    const sent = Object.values(this.state.tickets).map((snapshot) => ({ id: snapshot.ticket.id, subject: snapshot.ticket.subject, pending: false, snapshot }));
    const waiting = this.state.outbox
      .filter((change) => change.action === "ticket.create" && change.tempId)
      .map((change) => ({ id: change.tempId!, subject: String((change.payload as { subject?: unknown }).subject ?? ""), pending: true, snapshot: null }));
    return [...waiting, ...sent];
  }
  /** Replies written here to a ticket and not yet sent, to draw under its conversation marked as pending. */
  pendingReplies(ticketId: string): PendingChange[] {
    const ids = new Set([ticketId, ...Object.entries(this.state.resolved).filter(([, real]) => real === ticketId).map(([temp]) => temp)]);
    return this.state.outbox.filter((change) => change.action === "ticket.comment" && ids.has(String((change.payload as { ticketId?: unknown }).ticketId)));
  }
  status(now = new Date()) {
    return {
      pending: this.state.outbox.length,
      review: this.state.review.length,
      lastSyncAt: this.state.lastSyncAt,
      leaseUntil: this.state.leaseUntil,
      canWorkOffline: this.withinLease(now),
      copied: this.state.generation !== null,
    };
  }
  pending(): PendingChange[] {
    return [...this.state.outbox];
  }
  reviewList(): ReviewItem[] {
    return [...this.state.review];
  }
  options() {
    return this.state.options;
  }

  private withinLease(now: Date) {
    return this.state.leaseUntil !== null && new Date(this.state.leaseUntil).getTime() > now.getTime();
  }

  // ---- changes made on the device ----

  /** `requestId` is the identity the screen gave this entry: the same entry sent twice (a double press, a retry) is queued once. */
  private async queue(change: Omit<PendingChange, "requestId" | "queuedAt">, now: Date, requestId: string = randomUUID(), reviewIndex?: number): Promise<PendingChange> {
    if (!this.withinLease(now)) throw new LeaseExpired();
    const already = this.state.outbox.find((entry) => entry.requestId === requestId);
    if (already) return already;
    const queued: PendingChange = { ...change, requestId, queuedAt: now.toISOString() };
    // Saved before returning: the person is only told "pending" once it would survive a restart.
    await this.save({ ...this.state, outbox: [...this.state.outbox, queued], review: this.state.review.filter((_, index) => index !== reviewIndex) });
    return queued;
  }

  /** A ticket written here. It gets a temporary ID now and its real reference when the workspace accepts it. */
  async createTicket(input: { subject: string; description: string; categoryId: string; priorityId?: string | null; labId?: string | null; itemId?: string | null }, now = new Date(), requestId?: string): Promise<string> {
    const tempId = `temp-${randomUUID()}`;
    return this.exclusive(async () => (await this.queue({ action: "ticket.create", tempId, payload: { ...input, fileIds: [] }, summary: `New ticket: ${input.subject}` }, now, requestId)).tempId!);
  }
  /** A reply, or for support an internal note, on a ticket the device holds or one it created and has not sent yet. */
  async addComment(ticketId: string, body: string, internal = false, now = new Date(), requestId?: string): Promise<void> {
    await this.exclusive(async () => { await this.queue({ action: "ticket.comment", payload: { ticketId, body, internal, fileIds: [] }, summary: internal ? "Internal note" : "Reply" }, now, requestId); });
  }

  /** Puts a refused change back in the outbox, with what the person corrected, as a new change. */
  async retryReviewed(index: number, payload: unknown, now = new Date()): Promise<void> {
    await this.exclusive(async () => {
      if (!Number.isInteger(index) || index < 0) return;
      const item = this.state.review[index];
      if (!item) return;
      await this.queue({ action: item.change.action, tempId: item.change.tempId, payload, summary: item.change.summary }, now, randomUUID(), index);
    });
  }
  /** The person has read a refused change and does not want it any more. This is the only way one is dropped. */
  async discardReviewed(index: number): Promise<void> {
    await this.exclusive(async () => {
      if (!Number.isInteger(index) || index < 0 || index >= this.state.review.length) return;
      await this.save({ ...this.state, review: this.state.review.filter((_, at) => at !== index) });
    });
  }

  // ---- reconnecting ----

  /**
   * Sends what is pending, then brings the copy up to date. Safe to call at any time and to interrupt at any
   * point: each step is saved as it completes, and a step that did not complete is simply done again.
   */
  async sync(now = new Date()): Promise<SyncReport> {
    return this.exclusive(() => this.reconnect(now));
  }

  private async reconnect(now: Date): Promise<SyncReport> {
    const report: SyncReport = { reachable: true, revoked: false, sent: 0, refused: 0, received: 0, removed: 0, restarted: false };
    try {
      const lease = await this.transport.lease();
      if (lease === null) throw new DeviceRevoked();
      await this.save({ ...this.state, leaseUntil: lease });
      if (this.state.generation === null) await this.firstCopy(report);
      await this.sendPending(report, now);
      await this.catchUp(report);
      await this.save({ ...this.state, lastSyncAt: now.toISOString() });
    } catch (error) {
      if (error instanceof DeviceRevoked) {
        // No longer accepted: the lease ends now, and the pending work stays for when it is paired again.
        await this.save({ ...this.state, leaseUntil: null });
        return { ...report, revoked: true };
      }
      return { ...report, reachable: false };
    }
    return report;
  }

  private async firstCopy(report: SyncReport) {
    // Read into a fresh set and swapped in whole, so a copy that stops half-way is never mistaken for a full one.
    const tickets: Record<string, TicketSnapshot> = {};
    let page = await this.transport.bootstrap();
    const first = page;
    for (;;) {
      for (const snapshot of page.tickets) tickets[snapshot.ticket.id] = snapshot;
      if (!page.next) break;
      page = await this.transport.bootstrap(page.next);
      if (page.generation !== first.generation) throw new Error("The workspace or its access changed while it was being copied. Sync again.");
    }
    await this.save({ ...this.state, tickets, options: first.options, cursor: first.changeCursor, generation: first.generation });
    report.received += Object.keys(tickets).length;
  }

  private async sendPending(report: SyncReport, now: Date) {
    while (this.state.outbox.length > 0) {
      const batch = this.state.outbox.slice(0, PUSH_BATCH);
      const answer = await this.transport.push({ operations: batch.map(({ requestId, action, payload, tempId }) => ({ requestId, action, payload, tempId })), resolved: this.state.resolved });
      const review = [...this.state.review];
      let acknowledged = 0;
      let stalled = false;
      for (const change of batch) {
        const ack = answer.acks.find((entry) => entry.requestId === change.requestId);
        if (!ack || ack.status === "retry") {
          stalled = true;
          break; // this one and everything after it stay, in order
        }
        acknowledged++;
        if (ack.status === "applied") report.sent++;
        else {
          review.push({ change, status: ack.status, code: ack.code, message: ack.message, issues: ack.issues, at: now.toISOString() });
          report.refused++;
        }
      }
      await this.save({ ...this.state, resolved: { ...this.state.resolved, ...answer.resolved }, outbox: this.state.outbox.slice(acknowledged), review });
      if (stalled) throw new Error("The workspace could not take everything just now.");
    }
  }

  private async catchUp(report: SyncReport) {
    const held = Object.keys(this.state.tickets);
    for (let round = 0; ; round++) {
      const pulled = await this.transport.pull({ since: this.state.cursor, generation: this.state.generation!, held: held.slice(round * HELD_BATCH, (round + 1) * HELD_BATCH) });
      if (pulled.reset) {
        // The workspace was restored, or this copy is too far behind. Start the copy again; pending changes are untouched.
        // A reset can also mean access was reduced: old notes must disappear even if copying the replacement fails.
        await this.save({ ...this.state, generation: null, cursor: 0, tickets: {}, options: null });
        report.restarted = true;
        await this.firstCopy(report);
        return;
      }
      const tickets = { ...this.state.tickets };
      for (const snapshot of pulled.tickets) tickets[snapshot.ticket.id] = snapshot;
      for (const id of pulled.removed) delete tickets[id];
      report.received += pulled.tickets.length;
      report.removed += pulled.removed.length;
      await this.save({ ...this.state, tickets, cursor: pulled.cursor });
      if (!pulled.more && (round + 1) * HELD_BATCH >= held.length) return;
    }
  }
}
