/**
 * Pairing a device, and a device working offline against a real workspace database.
 * The device here is the real sync engine with a real file store in a temporary folder; only the network is
 * replaced, by calls straight into the server's sync functions, with a switch to cut it.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Actor } from "@/lib/server/auth";
import { claimPairing, deviceSession, LEASE_DAYS, listDevices, startPairing } from "@/lib/server/devices";
import { AppError } from "@/lib/server/errors";
import { listReference, type RefOption } from "@/lib/server/reference";
import { newSyncGeneration, syncBootstrap, syncPull, syncPush } from "@/lib/server/sync";
import { getTicket, ticketDetail, type Ticket } from "@/lib/server/tickets";
import { DeviceSync, fileDeviceStore, LeaseExpired, type SyncTransport } from "@/lib/sync/device";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

let t: TestDb;
let labA: string;
let options: RefOption[];
let tech: Actor;
let alice: Actor;
const folders: string[] = [];
const opt = (key: string) => options.find((option) => option.seedKey === key)!.id;
const folder = () => {
  const made = mkdtempSync(path.join(os.tmpdir(), "af-device-"));
  folders.push(made);
  return made;
};

beforeAll(async () => {
  t = await openTestDb("lr3_device");
  labA = (await addLab(t, "North Depot")).lab.id;
  options = await listReference(t.db, t.admin, {});
  tech = await addUser(t, "technician", "Tara Tech", [labA]);
  alice = await addUser(t, "requester", "Alice Asker", [labA]);
});
afterAll(async () => {
  await t.close();
  for (const made of folders) rmSync(made, { recursive: true, force: true });
});

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected the call to be rejected");
}

/** A paired device's line to the workspace, with a switch for the network and one for losing the answer to a push. */
async function line(actor: Actor) {
  const started = await startPairing(t.db, { name: "Test laptop" });
  await mutate(t.db, actor, "device.approve", { code: started.code });
  const claimed = await claimPairing(t.db, { pairingId: started.pairingId, code: started.code });
  if (claimed.status !== "paired") throw new Error("not paired");
  const net = { online: true, loseNextPushAnswer: false, pushes: 0 };
  const who = async () => {
    if (!net.online) throw new Error("offline");
    const session = await deviceSession(t.db, claimed.token);
    if (!session) throw Object.assign(new Error("revoked"), { revoked: true });
    return session;
  };
  const transport: SyncTransport = {
    bootstrap: async (cursor) => syncBootstrap(t.db, (await who()).actor, cursor),
    pull: async (body) => syncPull(t.db, (await who()).actor, body),
    push: async (body) => {
      const answer = await syncPush(t.db, (await who()).actor, body);
      net.pushes++;
      if (net.loseNextPushAnswer) {
        net.loseNextPushAnswer = false;
        throw new Error("the connection dropped before the answer arrived");
      }
      return answer;
    },
    lease: async () => (await who().catch((error: { revoked?: boolean }) => (error.revoked ? null : Promise.reject(error))))?.leaseUntil ?? null,
  };
  return { transport, net, deviceId: claimed.deviceId, token: claimed.token };
}
const days = (n: number) => new Date(Date.now() + n * 24 * 60 * 60 * 1000);
const category = () => opt("ticket_category.hardware");

describe("pairing a device", () => {
  test("a code is approved by a signed-in person and collected once; the device then acts as that person and no one else", async () => {
    const started = await startPairing(t.db, { name: "  Front   desk PC " });
    expect(started.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(await claimPairing(t.db, { pairingId: started.pairingId, code: started.code })).toEqual({ status: "waiting" });
    // Typed in lower case and without the dash, as people do.
    await mutate(t.db, alice, "device.approve", { code: started.code.toLowerCase().replace("-", "") });
    const claimed = await claimPairing(t.db, { pairingId: started.pairingId, code: started.code });
    expect(claimed).toMatchObject({ status: "paired", user: { id: alice.id, role: "requester" } });
    if (claimed.status !== "paired") throw new Error("not paired");
    expect((await deviceSession(t.db, claimed.token))?.actor.id).toBe(alice.id);
    const lease = new Date(claimed.leaseUntil).getTime() - Date.now();
    expect(Math.round(lease / 86_400_000)).toBe(LEASE_DAYS);
    // The token is handed over once, and the name was tidied.
    expect((await failure(claimPairing(t.db, { pairingId: started.pairingId, code: started.code }))).status).toBe(404);
    expect((await listDevices(t.db, alice)).map((device) => device.name)).toContain("Front desk PC");
    // The token itself is not stored.
    expect(JSON.stringify((await t.owner.query("select * from devices")).rows)).not.toContain(claimed.token);
  });

  test("a wrong, expired or used code is refused in the same words, and a wrong token is nobody", async () => {
    const started = await startPairing(t.db, { name: "Laptop" });
    const wrong = await failure(mutate(t.db, alice, "device.approve", { code: "ZZZZ-9999" }));
    await t.owner.query("update device_pairings set expires_at = now() - interval '1 minute' where id = $1", [started.pairingId]);
    const expired = await failure(mutate(t.db, alice, "device.approve", { code: started.code }));
    expect(expired.issues[0]?.message).toBe(wrong.issues[0]?.message);
    expect((await failure(claimPairing(t.db, { pairingId: started.pairingId, code: started.code }))).status).toBe(404);
    expect((await failure(mutate(t.db, alice, "device.approve", { code: "short" }))).issues[0]?.path).toBe("code");
    expect(await deviceSession(t.db, "not-a-real-token-not-a-real-token")).toBeNull();
    expect(await deviceSession(t.db, undefined)).toBeNull();
  });

  test("a revoked device is refused on its next call; only its owner or an administrator can revoke it; the account is untouched", async () => {
    const mine = await line(alice);
    expect((await failure(mutate(t.db, tech, "device.revoke", { id: mine.deviceId }))).status).toBe(404);
    expect(await deviceSession(t.db, mine.token)).not.toBeNull();
    await mutate(t.db, t.admin, "device.revoke", { id: mine.deviceId });
    expect(await deviceSession(t.db, mine.token)).toBeNull();
    // Alice herself can still sign in and raise tickets in the browser.
    await mutate(t.db, alice, "ticket.create", { subject: "Still me", description: "From the browser.", categoryId: category() });
    // Another person's devices are not listed to her.
    await line(tech);
    expect((await listDevices(t.db, alice)).every((device) => device.ownerId === alice.id)).toBe(true);
  });
});

describe("a device working offline", () => {
  test("the first copy holds what the person may open; a ticket and replies written offline survive a restart and arrive once", async () => {
    const existing = (await mutate<{ ticket: Ticket }>(t.db, alice, "ticket.create", { subject: "Before pairing", description: "Already there.", categoryId: category(), labId: labA })).ticket;
    const { transport, net } = await line(alice);
    const store = fileDeviceStore(folder());
    let device = await DeviceSync.open(store, transport);
    expect(device.status().copied).toBe(false);
    expect(await device.sync()).toMatchObject({ reachable: true, restarted: false });
    expect(device.tickets().map((entry) => entry.id)).toContain(existing.id);
    expect(device.options()?.categories.length).toBeGreaterThan(0);

    net.online = false;
    const temp = await device.createTicket({ subject: "Written in the store room", description: "No signal down here.", categoryId: category(), labId: labA });
    await device.addComment(temp, "The label printer too.");
    await device.addComment(existing.id, "Any news on this one?");
    expect(device.status()).toMatchObject({ pending: 3, canWorkOffline: true });
    expect(device.tickets().find((entry) => entry.id === temp)).toMatchObject({ pending: true, subject: "Written in the store room" });
    expect(device.pendingReplies(existing.id)).toHaveLength(1);
    expect(await device.sync()).toMatchObject({ reachable: false, sent: 0 });
    expect(device.status().pending).toBe(3);

    // The program is closed and opened again while still offline: nothing pending is lost.
    device = await DeviceSync.open(store, transport);
    expect(device.pending().map((change) => change.summary)).toEqual(["New ticket: Written in the store room", "Reply", "Reply"]);

    // Back online, but the answer to the push is lost on the way. Everything stays pending and is sent again.
    net.online = true;
    net.loseNextPushAnswer = true;
    expect(await device.sync()).toMatchObject({ reachable: false });
    expect(device.status().pending).toBe(3);
    const report = await device.sync();
    expect(report).toMatchObject({ reachable: true, sent: 3, refused: 0 });
    expect(device.status()).toMatchObject({ pending: 0, review: 0 });

    // Applied exactly once on the server, although it was pushed twice.
    expect(net.pushes).toBe(2);
    const made = device.tickets().find((entry) => entry.subject === "Written in the store room")!;
    expect(made.pending).toBe(false);
    expect(made.snapshot?.ticket.ref).toMatch(/^TKT-\d{6}$/);
    expect(made.snapshot?.conversation.comments.map((entry) => entry.body)).toEqual(["The label printer too."]);
    expect((await ticketDetail(t.db, alice, existing.id)).conversation.comments.map((entry) => entry.body)).toEqual(["Any news on this one?"]);
    const count = await t.db.execute(sql`select count(*)::int as n from tickets where subject = 'Written in the store room'`);
    expect(Number(count.rows[0]?.n)).toBe(1);
  });

  test("a change the workspace refuses is kept for review with its reason, never dropped; the person corrects it or discards it", async () => {
    const closed = (await mutate<{ ticket: Ticket }>(t.db, alice, "ticket.create", { subject: "Closed while away", description: "x", categoryId: category(), labId: labA })).ticket;
    const { transport, net } = await line(alice);
    const device = await DeviceSync.open(fileDeviceStore(folder()), transport);
    await device.sync();
    net.online = false;
    await device.addComment(closed.id, "Written before I knew it was closed.");
    const bad = await device.createTicket({ subject: "   ", description: "No subject.", categoryId: category() });
    await device.addComment(bad, "A reply to the ticket that will be refused.");
    const seen = await getTicket(t.db, t.admin, closed.id);
    await mutate(t.db, t.admin, "ticket.close", { id: seen.id, expectedVersion: seen.version, reason: "Withdrawn." });

    net.online = true;
    expect(await device.sync()).toMatchObject({ reachable: true, sent: 0, refused: 3 });
    expect(device.status()).toMatchObject({ pending: 0, review: 3 });
    expect(device.reviewList().map((item) => [item.status, item.code])).toEqual([["conflict", "TICKET_CLOSED"], ["rejected", "VALIDATION"], ["rejected", "DEPENDENCY"]]);
    expect(device.reviewList().every((item) => item.message.length > 0)).toBe(true);
    // The person's own words are all still there.
    expect(JSON.stringify(device.reviewList())).toContain("Written before I knew it was closed.");

    // Corrected and sent again; the other two are read and discarded.
    const refused = device.reviewList()[1]!;
    await device.retryReviewed(1, { ...(refused.change.payload as object), subject: "Now with a subject" });
    expect(await device.sync()).toMatchObject({ sent: 1 });
    await device.discardReviewed(1);
    await device.discardReviewed(0);
    expect(device.status()).toMatchObject({ pending: 0, review: 0 });
    expect(device.tickets().some((entry) => entry.subject === "Now with a subject" && !entry.pending)).toBe(true);
  });

  test("after seven days offline no more changes are taken, what is pending is kept, and reconnecting renews the lease", async () => {
    const { transport, net } = await line(alice);
    const device = await DeviceSync.open(fileDeviceStore(folder()), transport);
    await device.sync();
    net.online = false;
    await device.createTicket({ subject: "Day six", description: "Still inside the lease.", categoryId: category() }, days(6));
    await expect(device.createTicket({ subject: "Day eight", description: "Too late.", categoryId: category() }, days(8))).rejects.toBeInstanceOf(LeaseExpired);
    expect(device.status(days(8))).toMatchObject({ pending: 1, canWorkOffline: false });
    net.online = true;
    expect(await device.sync()).toMatchObject({ reachable: true, sent: 1 });
    expect(device.status().canWorkOffline).toBe(true);
    await device.createTicket({ subject: "After reconnecting", description: "Accepted again.", categoryId: category() });
    expect(device.status().pending).toBe(1);
  });

  test("when the workspace is restored the device starts its copy again and keeps what was pending", async () => {
    const { transport, net } = await line(alice);
    const device = await DeviceSync.open(fileDeviceStore(folder()), transport);
    await device.sync();
    const before = device.tickets().length;
    net.online = false;
    await device.createTicket({ subject: "Pending across a restore", description: "Kept.", categoryId: category() });
    await newSyncGeneration(t.db);
    net.online = true;
    const report = await device.sync();
    expect(report).toMatchObject({ reachable: true, restarted: true, sent: 1 });
    expect(device.tickets().length).toBe(before + 1);
    expect(device.tickets().some((entry) => entry.subject === "Pending across a restore" && !entry.pending)).toBe(true);
  });

  test("a ticket the person may no longer open is dropped from the device; a revoked device keeps its pending work and stops", async () => {
    const general = (await mutate<{ ticket: Ticket }>(t.db, alice, "ticket.create", { subject: "Given, then taken back", description: "x", categoryId: category() })).ticket;
    const seen = await getTicket(t.db, t.admin, general.id);
    await mutate(t.db, t.admin, "ticket.assign", { id: seen.id, expectedVersion: seen.version, assigneeId: tech.id });
    const { transport, net, deviceId } = await line(tech);
    const device = await DeviceSync.open(fileDeviceStore(folder()), transport);
    await device.sync();
    expect(device.tickets().some((entry) => entry.id === general.id)).toBe(true);
    const now = await getTicket(t.db, t.admin, general.id);
    await mutate(t.db, t.admin, "ticket.assign", { id: now.id, expectedVersion: now.version, assigneeId: null });
    expect(await device.sync()).toMatchObject({ removed: 1 });
    expect(device.tickets().some((entry) => entry.id === general.id)).toBe(false);

    net.online = false;
    await device.createTicket({ subject: "Written before being removed", description: "Kept.", categoryId: category(), labId: labA });
    await mutate(t.db, t.admin, "device.revoke", { id: deviceId });
    net.online = true;
    expect(await device.sync()).toMatchObject({ revoked: true, sent: 0 });
    expect(device.status()).toMatchObject({ pending: 1, canWorkOffline: false });
    await expect(device.addComment(randomUUID(), "No more.")).rejects.toBeInstanceOf(LeaseExpired);
  });

  test("a requester's device never holds an internal note", async () => {
    const mine = (await mutate<{ ticket: Ticket }>(t.db, alice, "ticket.create", { subject: "With a staff note", description: "x", categoryId: category(), labId: labA })).ticket;
    await mutate(t.db, tech, "ticket.comment", { ticketId: mine.id, body: "Staff only: do not tell.", internal: true });
    const { transport } = await line(alice);
    const dir = folder();
    const device = await DeviceSync.open(fileDeviceStore(dir), transport);
    await device.sync();
    await mutate(t.db, tech, "ticket.comment", { ticketId: mine.id, body: "Another staff-only line.", internal: true });
    await device.sync();
    const { readFileSync } = await import("node:fs");
    const onDisk = readFileSync(path.join(dir, "team-cache.json"), "utf8");
    expect(onDisk).toContain("With a staff note");
    expect(onDisk).not.toContain("Staff only");
    expect(onDisk).not.toContain("staff-only");
  });

  test("losing support access removes cached internal notes even when the ticket itself did not change", async () => {
    const formerSupport = await addUser(t, "technician", "Former Support", [labA]);
    const mine = (await mutate<{ ticket: Ticket }>(t.db, formerSupport, "ticket.create", { subject: "My own support ticket", description: "x", categoryId: category(), labId: labA })).ticket;
    await mutate(t.db, t.admin, "ticket.comment", { ticketId: mine.id, body: "Confidential support note", internal: true });
    const { transport } = await line(formerSupport);
    const store = fileDeviceStore(folder());
    const device = await DeviceSync.open(store, transport);
    await device.sync();
    expect(JSON.stringify(await store.load())).toContain("Confidential support note");
    await mutate(t.db, t.admin, "assignment.set", { userId: formerSupport.id, labIds: [] });
    expect((await getTicket(t.db, formerSupport, mine.id)).canSupport).toBe(false);
    expect(await device.sync()).toMatchObject({ reachable: true, restarted: true });
    expect(device.tickets().some((entry) => entry.id === mine.id)).toBe(true);
    expect(JSON.stringify(await store.load())).not.toContain("Confidential support note");
    // A role change also refreshes the cached forms and support-only content.
    const current = (await t.owner.query("select version from users where id = $1", [formerSupport.id])).rows[0];
    await mutate(t.db, t.admin, "user.update", { id: formerSupport.id, expectedVersion: current.version, name: formerSupport.name, active: true, role: "requester" });
    expect(await device.sync()).toMatchObject({ reachable: true, restarted: true });
    expect(device.options()?.support).toBe(false);
  });
});
