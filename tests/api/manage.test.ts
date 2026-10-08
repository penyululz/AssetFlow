import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { signIn, actorFromToken } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { findDuplicates, getItemDetail, listInventory } from "@/lib/server/inventory";
import { listLabs } from "@/lib/server/labs";
import { addLab, addUser, mutate, openTestDb, TEST_PASSWORD, type TestDb } from "../helpers/testdb";

type Item = { id: string; tag: string; name: string; version: number; quantity: number; archived: boolean };
type Created = { item: Item };

let t: TestDb;
let lab1: string;
let lab2: string;

beforeAll(async () => {
  t = await openTestDb("lr3_manage");
  lab1 = (await addLab(t, "Electronics")).lab.id;
  lab2 = (await addLab(t, "Networking")).lab.id;
});
afterAll(async () => t.close());

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected the call to be rejected");
}
const make = (name: string, extra: Record<string, unknown> = {}, labId = lab1) =>
  mutate<Created>(t.db, t.admin, "item.create", { labId, kind: "equipment", name, tracking: "individual", ...extra });

describe("item.update", () => {
  test("changes details, bumps the version and records who did it", async () => {
    const { item } = await make("Desktop PC");
    const updated = await mutate<Created>(t.db, t.admin, "item.update", {
      id: item.id, expectedVersion: item.version, name: "Desktop PC", model: "OptiPlex 7010", ipAddress: "10.1.2.30", specs: { ram: "16 GB" },
    });
    expect(updated.item.version).toBe(item.version + 1);
    const detail = await getItemDetail(t.db, t.admin, item.id);
    expect(detail.model).toBe("OptiPlex 7010");
    expect(detail.ipAddress).toBe("10.1.2.30");
    expect(detail.specs).toEqual({ ram: "16 GB" });
    expect(detail.history.map((h) => h.action)).toEqual(["item.update", "item.create"]);
    expect(detail.history[0]!.actor).toBe("Aisyah Admin");
  });

  test("a stale edit is a conflict and changes nothing", async () => {
    const { item } = await make("Projector");
    await mutate(t.db, t.admin, "item.update", { id: item.id, expectedVersion: item.version, name: "Projector", location: "Room A" });
    const error = await failure(mutate(t.db, t.admin, "item.update", { id: item.id, expectedVersion: item.version, name: "Projector", location: "Room B" }));
    expect(error.status).toBe(409);
    expect(error.code).toBe("VERSION_CONFLICT");
    expect((await getItemDetail(t.db, t.admin, item.id)).location).toBe("Room A");
  });

  test("renaming reuses or creates the shared name; a taken tag is refused", async () => {
    const a = await make("Scanner", { tag: "SCN-1" });
    const b = await make("Scanner");
    const renamed = await mutate<Created>(t.db, t.admin, "item.update", { id: b.item.id, expectedVersion: b.item.version, name: "Flatbed Scanner" });
    expect(renamed.item.name).toBe("Flatbed Scanner");
    const error = await failure(mutate(t.db, t.admin, "item.update", { id: b.item.id, expectedVersion: renamed.item.version, name: "Flatbed Scanner", tag: "scn-1" }));
    expect(error.code).toBe("DUPLICATE_TAG");
    expect(a.item.tag).toBe("SCN-1");
  });

  test("a group's count can change; an individual asset stays at 1", async () => {
    const group = await mutate<Created>(t.db, t.admin, "item.create", { labId: lab1, kind: "tool", name: "Screwdriver", tracking: "group", quantity: 10 });
    const more = await mutate<Created>(t.db, t.admin, "item.update", { id: group.item.id, expectedVersion: group.item.version, name: "Screwdriver", quantity: 12 });
    expect(more.item.quantity).toBe(12);
    const single = await make("Printer");
    const same = await mutate<Created>(t.db, t.admin, "item.update", { id: single.item.id, expectedVersion: single.item.version, name: "Printer", quantity: 5 });
    expect(same.item.quantity).toBe(1);
  });

  test("a technician cannot edit, archive or open an item in another lab; an approver cannot edit", async () => {
    const { item } = await make("Switch", {}, lab2);
    const tech = await addUser(t, "technician", "Edit Tech", [lab1]);
    const approver = await addUser(t, "approver", "Edit Approver");
    expect((await failure(mutate(t.db, tech, "item.update", { id: item.id, expectedVersion: item.version, name: "Mine" }))).status).toBe(403);
    expect((await failure(mutate(t.db, tech, "item.archive", { id: item.id }))).status).toBe(403);
    expect((await failure(getItemDetail(t.db, tech, item.id))).status).toBe(403);
    expect((await failure(mutate(t.db, approver, "item.update", { id: item.id, expectedVersion: item.version, name: "Mine" }))).status).toBe(403);
    expect((await getItemDetail(t.db, approver, item.id)).name).toBe("Switch");
  });
});

describe("archive and restore", () => {
  test("an archived item leaves the active list, keeps its tag reserved, and can be restored", async () => {
    const { item } = await make("Old Monitor", { tag: "MON-7" });
    await mutate(t.db, t.admin, "item.archive", { id: item.id });
    const active = await listInventory(t.db, t.admin, { q: "MON-7" });
    expect(active.items).toHaveLength(0);
    const withArchived = await listInventory(t.db, t.admin, { q: "MON-7", archived: true });
    expect(withArchived.items[0]?.archived).toBe(true);
    expect((await failure(make("New Monitor", { tag: "mon-7" }))).code).toBe("DUPLICATE_TAG");
    await mutate(t.db, t.admin, "item.restore", { id: item.id });
    expect((await listInventory(t.db, t.admin, { q: "MON-7" })).items).toHaveLength(1);
  });

  test("archiving twice is harmless", async () => {
    const { item } = await make("Twice");
    await mutate(t.db, t.admin, "item.archive", { id: item.id });
    await mutate(t.db, t.admin, "item.archive", { id: item.id });
    const events = await t.owner.query("select count(*) n from audit_events where entity_id = $1 and action = 'item.archive'", [item.id]);
    expect(Number(events.rows[0].n)).toBe(1);
  });
});

describe("list options", () => {
  test("sorts by tag and by name, filters by kind, and pages without repeats", async () => {
    const lab = (await addLab(t, "Sorting Lab")).lab.id;
    for (const name of ["Charlie", "Alpha", "Bravo"]) await make(name, {}, lab);
    await mutate(t.db, t.admin, "item.create", { labId: lab, kind: "supply", name: "Paper", quantity: 3, stockUnit: "reams" });
    const byName = await listInventory(t.db, t.admin, { labId: lab, sort: "name" });
    expect(byName.items.map((i) => i.name)).toEqual(["Alpha", "Bravo", "Charlie", "Paper"]);
    const byTag = await listInventory(t.db, t.admin, { labId: lab, sort: "tag" });
    expect(byTag.items.map((i) => i.tag)).toEqual([...byTag.items.map((i) => i.tag)].sort());
    const supplies = await listInventory(t.db, t.admin, { labId: lab, kind: "supply" });
    expect(supplies.items.map((i) => i.name)).toEqual(["Paper"]);
    expect(supplies.total).toBe(1);
    const first = await listInventory(t.db, t.admin, { labId: lab, sort: "name", limit: 2 });
    const second = await listInventory(t.db, t.admin, { labId: lab, sort: "name", limit: 2, cursor: first.nextCursor! });
    expect([...first.items, ...second.items].map((i) => i.name)).toEqual(["Alpha", "Bravo", "Charlie", "Paper"]);
    expect(first.total).toBe(4);
  });
});

describe("duplicate hints", () => {
  test("finds an existing serial, IP address or AnyDesk ID, ignoring case and spaces", async () => {
    const { item } = await make("Lab PC 1", { serial: "SN-ABC-1", ipAddress: "10.9.9.9", anydeskId: "123 456 789" });
    const hits = await findDuplicates(t.db, t.admin, { serial: "sn-abc-1", ipAddress: "10.9.9.9", anydeskId: "123456789" });
    expect(hits.map((h) => h.field).sort()).toEqual(["anydeskId", "ipAddress", "serial"]);
    expect(hits[0]).toMatchObject({ tag: item.tag, name: "Lab PC 1", labName: "Electronics" });
    expect(await findDuplicates(t.db, t.admin, { serial: "sn-abc-1", excludeId: item.id })).toEqual([]);
    expect(await findDuplicates(t.db, t.admin, { serial: "nothing-like-it" })).toEqual([]);
  });
});

describe("labs", () => {
  test("an administrator edits a lab's name, code, location and capacity", async () => {
    const lab = (await addLab(t, "Draft Lab")).lab;
    const labs = await listLabs(t.db, t.admin);
    const row = labs.find((l) => l.id === lab.id)!;
    const updated = await mutate<{ lab: { code: string; capacity: number; version: number } }>(t.db, t.admin, "lab.update", {
      id: lab.id, expectedVersion: row.version, name: "Physics Lab", code: "PHY", location: "Block C", capacity: 30,
    });
    expect(updated.lab).toMatchObject({ code: "PHY", capacity: 30 });
    const next = await make("Voltmeter", {}, lab.id);
    expect(next.item.tag).toBe("PHY-E-001");
    const stale = await failure(mutate(t.db, t.admin, "lab.update", { id: lab.id, expectedVersion: row.version, name: "X", code: "PHY" }));
    expect(stale.code).toBe("VERSION_CONFLICT");
  });

  test("an archived lab disappears from choices but keeps its items and can be restored", async () => {
    const lab = (await addLab(t, "Closing Lab")).lab;
    const { item } = await make("Kept Item", {}, lab.id);
    await mutate(t.db, t.admin, "lab.archive", { id: lab.id });
    expect((await listLabs(t.db, t.admin)).find((l) => l.id === lab.id)?.archived).toBe(true);
    expect((await failure(make("Late Item", {}, lab.id))).status).toBe(400);
    expect(Number((await t.owner.query("select count(*) n from items where id = $1", [item.id])).rows[0].n)).toBe(1);
    await mutate(t.db, t.admin, "lab.restore", { id: lab.id });
    expect((await make("Late Item", {}, lab.id)).item.tag).toMatch(/-E-002$/);
  });

  test("lab counts show items and assigned technicians", async () => {
    const lab = (await addLab(t, "Counted Lab")).lab;
    await make("One", {}, lab.id);
    await make("Two", {}, lab.id);
    await addUser(t, "technician", "Counted Tech", [lab.id]);
    const row = (await listLabs(t.db, t.admin)).find((l) => l.id === lab.id)!;
    expect(row).toMatchObject({ itemCount: 2, technicians: ["Counted Tech"] });
  });
});

describe("staff accounts", () => {
  test("deactivating ends the person's sessions; reactivating lets them back in", async () => {
    const tech = await addUser(t, "technician", "Going Away");
    const { token } = await signIn(t.db, { login: tech.login, password: TEST_PASSWORD, ip: "10.0.1.1" });
    const row = (await t.owner.query("select version from users where id = $1", [tech.id])).rows[0];
    const off = await mutate<{ user: { version: number } }>(t.db, t.admin, "user.update", { id: tech.id, expectedVersion: row.version, name: tech.name, role: "technician", active: false });
    expect(await actorFromToken(t.db, token)).toBeNull();
    await mutate(t.db, t.admin, "user.update", { id: tech.id, expectedVersion: off.user.version, name: tech.name, role: "technician", active: true });
    expect((await signIn(t.db, { login: tech.login, password: TEST_PASSWORD, ip: "10.0.1.1" })).user.id).toBe(tech.id);
  });

  test("the last active administrator cannot be deactivated or demoted", async () => {
    const row = (await t.owner.query("select version from users where id = $1", [t.admin.id])).rows[0];
    const off = await failure(mutate(t.db, t.admin, "user.update", { id: t.admin.id, expectedVersion: row.version, name: t.admin.name, role: "administrator", active: false }));
    const demote = await failure(mutate(t.db, t.admin, "user.update", { id: t.admin.id, expectedVersion: row.version, name: t.admin.name, role: "technician", active: true }));
    expect(off.code).toBe("LAST_ADMINISTRATOR");
    expect(demote.code).toBe("LAST_ADMINISTRATOR");
  });

  test("a password reset sets a temporary password, forces a change and ends existing sessions", async () => {
    const tech = await addUser(t, "technician", "Forgot Password");
    const { token } = await signIn(t.db, { login: tech.login, password: TEST_PASSWORD, ip: "10.0.1.2" });
    await mutate(t.db, t.admin, "user.resetPassword", { id: tech.id, temporaryPassword: "a new temporary one" });
    expect(await actorFromToken(t.db, token)).toBeNull();
    const again = await signIn(t.db, { login: tech.login, password: "a new temporary one", ip: "10.0.1.2" });
    expect(again.user.mustChangePassword).toBe(true);
    const stored = await t.owner.query("select detail from audit_events where action = 'user.resetPassword' and entity_id = $1", [tech.id]);
    expect(JSON.stringify(stored.rows)).not.toContain("a new temporary one");
  });

  test("only administrators manage accounts", async () => {
    const tech = await addUser(t, "technician", "Not Admin", [lab1]);
    expect((await failure(mutate(t.db, tech, "user.resetPassword", { id: t.admin.id, temporaryPassword: "let me in please" }))).status).toBe(403);
    expect((await failure(mutate(t.db, tech, "lab.archive", { id: lab1 }))).status).toBe(403);
  });
});
