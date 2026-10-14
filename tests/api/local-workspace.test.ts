import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { currentActor, route } from "@/lib/server/http";
import { loadActor } from "@/lib/server/auth";
import { accountsRequired, localWorkspaceActor, LOCAL_WORKSPACE_ID } from "@/lib/server/local-workspace";
import { makeDb } from "@/lib/server/db";
import { needsSetup } from "@/lib/server/setup";
import { homeSummary } from "@/lib/server/home";
import { buildWeekReport, getRevision } from "@/lib/server/reports";
import { fridayOnOrAfter, todayIn } from "@/lib/domain/weeks";
import { createDatabase, dropDatabase, uniqueDatabaseName } from "../../scripts/devdb";
import { addLab, mutate, openTestDb, type TestDb } from "../helpers/testdb";

const requestCookies = vi.hoisted(() => vi.fn(async () => ({ get: () => ({ value: "expired-session" }) })));
vi.mock("next/headers", () => ({ cookies: requestCookies, headers: async () => new Headers({ host: "127.0.0.1:3100" }) }));
let t: TestDb;
let fresh: ReturnType<typeof makeDb>;
let freshName: string;
let lab: string;
beforeAll(async () => {
  t = await openTestDb("lr3_local_upgrade");
  lab = (await addLab(t, "Existing lab")).lab.id;
  await mutate(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Existing projector", tracking: "individual" });
  // Simulate a previous install whose forgotten password also requires changing.
  await t.owner.query("update users set must_change_password = true where id = $1", [t.admin.id]);
  freshName = uniqueDatabaseName("lr3_local_fresh");
  fresh = makeDb((await createDatabase(freshName)).appUrl);
});
beforeEach(() => { vi.stubEnv("AM_REQUIRE_LOGIN", "0"); requestCookies.mockClear(); });
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => { await t.close(); await fresh.pool.end(); await dropDatabase(freshName); });

test("a fresh installation opens without setup, sessions or passwords; simultaneous first requests share one workspace", async () => {
  const actors = await Promise.all(Array.from({ length: 6 }, () => currentActor(fresh.db)));
  expect(actors.every(actor => actor?.id === LOCAL_WORKSPACE_ID && actor.localWorkspace && !actor.mustChangePassword)).toBe(true);
  expect(await needsSetup(fresh.db)).toBe(false);
  const { rows } = await fresh.pool.query("select (select count(*) from organisation)::int as organisations, (select count(*) from users)::int as users, (select count(*) from sessions)::int as sessions");
  expect(rows[0]).toEqual({ organisations: 1, users: 1, sessions: 0 });
  expect(requestCookies).not.toHaveBeenCalled();
});

test("an existing installation keeps its records, organisation and forgotten account and ignores stale cookies", async () => {
  const before = (await t.owner.query("select password_hash from users where id = $1", [t.admin.id])).rows[0].password_hash;
  const actor = await currentActor(t.db);
  const home = await homeSummary(t.db, actor!);
  expect(home.user).toMatchObject({ localWorkspace: true, role: "administrator", mustChangePassword: false });
  expect(home.settings.organisationName).toBe("Test Campus");
  expect(home.labs.map(lab => lab.name)).toContain("Existing lab");
  expect(home.recentItems.map(item => item.name)).toContain("Existing projector");
  expect(home.stats.staff).toBeNull();
  expect(home.techniciansWithoutLabs).toEqual([]);
  const original = (await t.owner.query("select password_hash, must_change_password from users where id = $1", [t.admin.id])).rows[0];
  expect(original).toEqual({ password_hash: before, must_change_password: true });
  expect(requestCookies).not.toHaveBeenCalled();
  // Background workers reload exactly this same author from the database.
  expect(await loadActor(t.db, actor!.id)).toEqual(actor);
});

test("the default requires no account; explicitly configured account mode still resolves sessions", async () => {
  vi.stubEnv("AM_REQUIRE_LOGIN", "");
  expect(accountsRequired()).toBe(false);
  vi.stubEnv("AM_REQUIRE_LOGIN", "1");
  expect(accountsRequired()).toBe(true);
  expect(await currentActor(t.db)).toBeNull();
  expect(requestCookies).toHaveBeenCalledOnce();
});

test("local changes work without a cookie but requests from another website are still rejected", async () => {
  const store = globalThis as typeof globalThis & { __lr3Db?: TestDb["db"] };
  const previous = store.__lr3Db;
  store.__lr3Db = t.db;
  try {
    const allowed = await route(new Request("http://127.0.0.1:3100/api/mutate", { method: "POST", headers: { origin: "http://127.0.0.1:3100" } }), async ({ actor }) => ({ id: actor.id }));
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toEqual({ id: LOCAL_WORKSPACE_ID });
    const rejected = await route(new Request("http://127.0.0.1:3100/api/mutate", { method: "POST", headers: { origin: "https://another-site.example" } }), async () => ({ ok: true }));
    expect(rejected.status).toBe(403);
  } finally { store.__lr3Db = previous; }
});

test("one local workspace can submit and approve its weekly report and its purchase request", async () => {
  const actor = await localWorkspaceActor(fresh.db);
  const made = await mutate<{ lab: { id: string } }>(fresh.db, actor, "lab.create", { name: "Local lab" });
  const labId = made.lab.id;
  const item = await mutate<{ item: { id: string } }>(fresh.db, actor, "item.create", { labId, kind: "equipment", name: "Local projector", tracking: "individual" });
  const week = fridayOnOrAfter(todayIn());
  const opened = await mutate<{ inspection: { id: string } }>(fresh.db, actor, "inspection.open", { labId, weekEnding: week });
  const inspectionId = opened.inspection.id;
  await mutate(fresh.db, actor, "inspection.observe", { inspectionId, itemId: item.item.id, groups: [{ quantity: 1, presence: "present", condition: "working" }] });
  await mutate(fresh.db, actor, "inspection.declare", { inspectionId, noIncidents: true });
  await mutate(fresh.db, actor, "inspection.submit", { inspectionId, expectedVersion: (await buildWeekReport(fresh.db, actor, labId, week)).inspection!.version });
  await mutate(fresh.db, actor, "inspection.review", { inspectionId, expectedVersion: (await buildWeekReport(fresh.db, actor, labId, week)).inspection!.version, decision: "approved" });
  expect((await getRevision(fresh.db, actor, inspectionId)).meta.decision).toBe("approved");
  const request = await mutate<{ purchase: { id: string; version: number } }>(fresh.db, actor, "purchase.request", { labId, description: "Replacement cable", quantity: 1, unit: "unit" });
  const decision = await mutate<{ purchase: { status: string } }>(fresh.db, actor, "purchase.decide", { id: request.purchase.id, expectedVersion: request.purchase.version, decision: "approved" });
  expect(decision.purchase.status).toBe("approved");
});
