/**
 * Linking a computer to a team workspace from its Settings, end to end except for the wire: TeamLink with a
 * real folder on disk, speaking HTTP-shaped requests to a stand-in for the team workspace that runs the real
 * pairing and sync code against a real database.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Actor } from "@/lib/server/auth";
import { claimPairing, deviceSession, startPairing } from "@/lib/server/devices";
import { AppError } from "@/lib/server/errors";
import { listReference, type RefOption } from "@/lib/server/reference";
import { syncBootstrap, syncPull, syncPush } from "@/lib/server/sync";
import { teamAddress, TeamLink, windowsSealer, type Sealer } from "@/lib/server/team";
import { getTicket, ticketDetail, type Ticket } from "@/lib/server/tickets";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

const ADDRESS = "https://team.example.org";
let t: TestDb;
let options: RefOption[];
let alice: Actor;
const folders: string[] = [];
const folder = () => {
  const made = mkdtempSync(path.join(os.tmpdir(), "af-team-"));
  folders.push(made);
  return made;
};
/** Reversible but not plain, so a test can see the key is never written as it is. */
const testSealer: Sealer = { seal: (plain) => `sealed:${Buffer.from(plain).toString("base64").split("").reverse().join("")}`, open: (sealed) => Buffer.from(sealed.slice(7).split("").reverse().join(""), "base64").toString() };

beforeAll(async () => {
  t = await openTestDb("lr3_team");
  await addLab(t, "North Depot");
  options = await listReference(t.db, t.admin, {});
  alice = await addUser(t, "requester", "Alice Asker");
});
afterAll(async () => {
  await t.close();
  for (const made of folders) rmSync(made, { recursive: true, force: true });
});

/** The team workspace, as the network would show it to this computer. */
function teamWorkspace() {
  const net = { online: true, seen: [] as string[] };
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    if (!net.online) throw new TypeError("fetch failed");
    const url = new URL(String(input));
    net.seen.push(`${url.origin}${url.pathname}`);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const token = new Headers(init?.headers).get("authorization")?.replace(/^Bearer /, "");
    const reply = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
    try {
      if (url.origin !== ADDRESS) return reply(404, { error: "Not found" });
      if (url.pathname === "/api/devices/pair") return reply(200, await startPairing(t.db, body));
      if (url.pathname === "/api/devices/pair/claim") return reply(200, await claimPairing(t.db, body));
      const session = await deviceSession(t.db, token);
      if (!session) return reply(401, { error: "Please sign in again." });
      if (url.pathname === "/api/devices") return reply(200, { thisDevice: { id: session.deviceId, leaseUntil: session.leaseUntil } });
      if (url.pathname === "/api/sync/bootstrap") return reply(200, await syncBootstrap(t.db, session.actor, url.searchParams.get("cursor") ?? undefined));
      if (url.pathname === "/api/sync/pull") return reply(200, await syncPull(t.db, session.actor, body));
      if (url.pathname === "/api/sync/push") return reply(200, await syncPush(t.db, session.actor, body));
      return reply(404, { error: "Not found" });
    } catch (error) {
      if (error instanceof AppError) return reply(error.status, { error: error.message, code: error.code, issues: error.issues });
      throw error;
    }
  }) as typeof fetch;
  return { net, fetcher };
}

async function linked(dir = folder()) {
  const team = teamWorkspace();
  const link = new TeamLink(dir, team.fetcher, testSealer);
  const asked = await link.connect({ address: "team.example.org/some/page", name: "Store room PC" });
  expect(asked).toMatchObject({ linked: false, address: ADDRESS, pairing: { approveAt: `${ADDRESS}/devices` } });
  // Not approved yet: finishing says so and changes nothing.
  expect(await link.finish()).toMatchObject({ waiting: true, linked: false });
  await mutate(t.db, alice, "device.approve", { code: asked.pairing!.code });
  expect(await link.finish()).toMatchObject({ waiting: false, linked: true, user: { id: alice.id } });
  return { link, dir, ...team };
}
const category = () => options.find((option) => option.seedKey === "ticket_category.other")!.id;

describe("the address", () => {
  test("is reduced to its origin and must be HTTPS, except to this same computer", () => {
    expect(teamAddress("assets.example.org")).toBe("https://assets.example.org");
    expect(teamAddress(" https://assets.example.org/tickets?x=1 ")).toBe("https://assets.example.org");
    expect(teamAddress("http://localhost:3000/")).toBe("http://localhost:3000");
    for (const bad of ["http://assets.example.org", "ftp://assets.example.org", "https://user:pw@assets.example.org", "", "https://"]) {
      expect(() => teamAddress(bad), bad).toThrow(AppError);
    }
  });
});

describe("linking from Settings", () => {
  test("simultaneous first requests share one engine and preserve both pending entries", async () => {
    const { dir, fetcher } = await linked();
    const cold = new TeamLink(dir, fetcher, testSealer);
    const [one, two] = await Promise.all([cold.requireEngine(), cold.requireEngine()]);
    expect(one).toBe(two);
    await Promise.all([
      one.createTicket({ subject: "First simultaneous entry", description: "x", categoryId: category() }),
      two.createTicket({ subject: "Second simultaneous entry", description: "x", categoryId: category() }),
    ]);
    expect((await new TeamLink(dir, fetcher, testSealer).status()).pending).toBe(2);
  });

  test("an unreadable link is reported instead of treated as an unlinked workspace", async () => {
    const dir = folder();
    mkdirSync(path.join(dir, "link.json"));
    await expect(new TeamLink(dir, teamWorkspace().fetcher, testSealer).status()).rejects.toMatchObject({ code: "EISDIR" });
  });

  test("pairs with a code, keeps the key sealed, makes the first copy and talks only to the address typed", async () => {
    const mine = (await mutate<{ ticket: Ticket }>(t.db, alice, "ticket.create", { subject: "Before linking", description: "x", categoryId: category() })).ticket;
    const { link, dir, net } = await linked();
    const engine = await link.requireEngine();
    expect(engine.tickets().map((entry) => entry.id)).toContain(mine.id);
    const onDisk = readFileSync(path.join(dir, "link.json"), "utf8");
    expect(onDisk).toContain("sealed:");
    expect(net.seen.every((url) => url.startsWith(ADDRESS))).toBe(true);
    await expect(link.connect({ address: ADDRESS, name: "again" })).rejects.toMatchObject({ code: "TEAM_LINKED" });
  });

  test("an address with nothing there, or one that does not answer, is reported plainly and nothing is stored", async () => {
    const team = teamWorkspace();
    const link = new TeamLink(folder(), team.fetcher, testSealer);
    await expect(link.connect({ address: "https://elsewhere.example.org", name: "" })).rejects.toMatchObject({ code: "TEAM_NOT_FOUND" });
    team.net.online = false;
    await expect(link.connect({ address: ADDRESS, name: "" })).rejects.toMatchObject({ code: "TEAM_UNREACHABLE" });
    expect(await link.status()).toMatchObject({ linked: false, pairing: null });
    await expect(link.finish()).rejects.toMatchObject({ code: "TEAM_NO_PAIRING" });
  });

  test("tickets written offline are kept through a restart and an unlink, and sent once the same workspace is linked again", async () => {
    const { link, dir, net } = await linked();
    net.online = false;
    const engine = await link.requireEngine();
    const temp = await engine.createTicket({ subject: "Written with no signal", description: "From the store room.", categoryId: category() }, new Date(), "4f1c2b9e-7a1d-4c3e-9b2a-1e5f6a7b8c9d");
    // The same entry sent twice by the screen is queued once.
    await engine.createTicket({ subject: "Written with no signal", description: "From the store room.", categoryId: category() }, new Date(), "4f1c2b9e-7a1d-4c3e-9b2a-1e5f6a7b8c9d");
    await engine.addComment(temp, "Photo to follow.");
    expect((await link.status()).pending).toBe(2);
    expect(await link.sync()).toMatchObject({ reachable: false });

    // Unlinked while offline: the key is forgotten, the work is not.
    const unlinked = await link.unlink();
    expect(unlinked).toMatchObject({ linked: false, pending: 0 });
    expect(readFileSync(path.join(dir, "link.json"), "utf8")).not.toContain("sealed:");
    expect(readFileSync(path.join(dir, "team-cache.json"), "utf8")).toContain("Written with no signal");
    // Another workspace is refused while that work is waiting.
    const other = new TeamLink(dir, net.online ? undefined : teamWorkspace().fetcher, testSealer);
    await expect(other.connect({ address: "https://other.example.org", name: "" })).rejects.toMatchObject({ code: "TEAM_PENDING" });

    // A new program start, back online, linked again to the same workspace: the work goes, once.
    const team = teamWorkspace();
    const again = new TeamLink(dir, team.fetcher, testSealer);
    const asked = await again.connect({ address: ADDRESS, name: "Store room PC" });
    await mutate(t.db, alice, "device.approve", { code: asked.pairing!.code });
    expect(await again.finish()).toMatchObject({ linked: true, pending: 0, review: 0 });
    const sent = (await again.requireEngine()).tickets().find((entry) => entry.subject === "Written with no signal")!;
    expect(sent.pending).toBe(false);
    const detail = await ticketDetail(t.db, alice, sent.id);
    expect(detail.conversation.comments.map((entry) => entry.body)).toEqual(["Photo to follow."]);
    expect((await getTicket(t.db, alice, sent.id)).requesterId).toBe(alice.id);
  });

  test("approving a relink as another person cannot discard or send the previous person's pending work", async () => {
    const { link, dir } = await linked();
    const engine = await link.requireEngine();
    await engine.createTicket({ subject: "Keep Alice's offline work", description: "Not Bob's entry.", categoryId: category() });
    await link.unlink();
    const bob = await addUser(t, "requester", "Bob Asker");
    const team = teamWorkspace();
    const again = new TeamLink(dir, team.fetcher, testSealer);
    const asked = await again.connect({ address: ADDRESS, name: "Shared computer" });
    await mutate(t.db, bob, "device.approve", { code: asked.pairing!.code });
    await expect(again.finish()).rejects.toMatchObject({ code: "TEAM_PENDING" });
    const cache = JSON.parse(readFileSync(path.join(dir, "team-cache.json"), "utf8"));
    expect(cache.outbox).toHaveLength(1);
    expect(cache.outbox[0].payload.subject).toBe("Keep Alice's offline work");
    expect(await again.status()).toMatchObject({ linked: false, pairing: null }); // the used code is not offered again
    // The original person can still link and send the preserved work.
    const retried = await again.connect({ address: ADDRESS, name: "Shared computer" });
    await mutate(t.db, alice, "device.approve", { code: retried.pairing!.code });
    expect(await again.finish()).toMatchObject({ linked: true, pending: 0, user: { id: alice.id } });
    expect((await again.requireEngine()).tickets().some((ticket) => ticket.subject === "Keep Alice's offline work")).toBe(true);
  });
});

describe("the key on this computer", () => {
  test.runIf(process.platform === "win32")("is sealed with Windows data protection and opens again for the same account", () => {
    const sealed = windowsSealer.seal("a-device-key-0123456789");
    expect(sealed).not.toContain("a-device-key");
    expect(windowsSealer.open(sealed)).toBe("a-device-key-0123456789");
  });
});
