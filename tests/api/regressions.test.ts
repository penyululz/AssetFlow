/**
 * Regression tests for failures diagnosed in LabReport 2.6.0 (server side).
 * R1, R2, R5 and the browser half of R4 live in tests/e2e.
 */
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { sql } from "drizzle-orm";
import { changesSince } from "@/lib/server/changes";
import { AppError, errorResponse } from "@/lib/server/errors";
import { homeSummary } from "@/lib/server/home";
import { listUsers } from "@/lib/server/users";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

let t: TestDb;
let labId: string;

beforeAll(async () => {
  t = await openTestDb("lr3_regr");
  labId = (await addLab(t, "Electronics")).lab.id;
});
afterAll(async () => t.close());

describe("R6: the write path runs as the restricted role", () => {
  test("the application connection is the restricted role, not the owner", async () => {
    const who = await t.db.execute(sql`select current_user as u, (select rolsuper from pg_roles where rolname = current_user) as su`);
    expect(who.rows[0]).toEqual({ u: "labreport_app", su: false });
  });

  test("the application role cannot change the schema", async () => {
    await expect(t.db.execute(sql`create table sneaky (id int)`)).rejects.toThrow();
    await expect(t.db.execute(sql`alter table items add column sneaky int`)).rejects.toThrow();
    await expect(t.db.execute(sql`drop table items`)).rejects.toThrow();
  });

  test("triggers are active: saving an item records a change and audit rows cannot be altered", async () => {
    const before = Number((await t.owner.query("select count(*) n from changes where entity = 'item'")).rows[0].n);
    await mutate(t.db, t.admin, "item.create", { labId, kind: "equipment", name: "Projector", tracking: "individual" });
    const after = Number((await t.owner.query("select count(*) n from changes where entity = 'item'")).rows[0].n);
    expect(after).toBe(before + 1);
    await expect(t.db.execute(sql`update audit_events set action = 'tampered'`)).rejects.toThrow();
    await expect(t.db.execute(sql`delete from audit_events`)).rejects.toThrow();
  });
});

describe("R7: technicians without labs are visible", () => {
  test("the administrator's Home and the Users list flag the technician", async () => {
    const tech = await addUser(t, "technician", "Unassigned Una");
    const home = await homeSummary(t.db, t.admin);
    expect(home.techniciansWithoutLabs.map((u) => u.name)).toContain("Unassigned Una");
    const users = await listUsers(t.db, t.admin);
    expect(users.find((u) => u.id === tech.id)?.needsLabs).toBe(true);
  });

  test("the technician's Home says who can fix it and offers no lab", async () => {
    const tech = await addUser(t, "technician", "Lonely Lee");
    const home = await homeSummary(t.db, tech);
    expect(home.labs).toEqual([]);
    expect(home.canAddItems).toBe(false);
    expect(home.administrators).toContain("Aisyah Admin");
  });

  test("assigning a lab clears the flag", async () => {
    const tech = await addUser(t, "technician", "Fixed Farah");
    await mutate(t.db, t.admin, "assignment.set", { userId: tech.id, labIds: [labId] });
    const home = await homeSummary(t.db, t.admin);
    expect(home.techniciansWithoutLabs.map((u) => u.name)).not.toContain("Fixed Farah");
    expect((await homeSummary(t.db, tech)).canAddItems).toBe(true);
  });
});

describe("R8: unexpected server errors", () => {
  test("a database fault becomes HTTP 500 with a plain message and a logged reference ID", async () => {
    const logged: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args) => void logged.push(args.join(" ")));
    await t.owner.query("revoke insert on items from labreport_app");
    let caught: unknown;
    try {
      await mutate(t.db, t.admin, "item.create", { labId, kind: "tool", name: "Fault Probe", tracking: "individual" });
    } catch (error) {
      caught = error;
    } finally {
      await t.owner.query("grant insert on items to labreport_app");
    }
    const response = errorResponse(caught);
    spy.mockRestore();

    expect(response.status).toBe(500);
    expect(response.body.code).toBe("INTERNAL");
    expect(response.body.refId).toMatch(/^ERR-[0-9A-F]{6}$/);
    expect(response.body.error).toBe("Something went wrong on the Asset Management host. Your entries are kept. Try again.");
    const text = JSON.stringify(response.body);
    expect(text).not.toMatch(/permission denied|insert into|items|stack|\.ts/i);
    expect(logged.some((line) => line.includes(response.body.refId!) && /permission denied/i.test(line))).toBe(true);

    // and the fault left nothing half-saved
    const rows = await t.owner.query("select count(*) n from item_names where normalized = 'fault probe'");
    expect(Number(rows.rows[0].n)).toBe(0);
  });

  test("known errors keep their own status and are not logged as faults", () => {
    const response = errorResponse(new AppError(403, "FORBIDDEN", "Inventory is read-only for your role."));
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: "Inventory is read-only for your role.", code: "FORBIDDEN", refId: null, issues: [] });
  });
});

describe("R3: the change poll stays small", () => {
  test("with 2,000 items the steady-state poll is under 50 KB and 300 ms", async () => {
    const lab = (await addLab(t, "Bulk Lab")).lab;
    // Bulk rows are inserted directly; the change feed is filled by the same trigger the app relies on.
    await t.owner.query(
      `with n as (insert into item_names (name, normalized) values ('Bulk PC', 'bulk pc') returning id)
       insert into items (lab_id, name_id, kind, tracking, quantity, tag, created_by)
       select $1, n.id, 'equipment', 'individual', 1, 'BULK-' || g, $2 from n, generate_series(1, 2000) g`,
      [lab.id, t.admin.id],
    );
    const first = await changesSince(t.db, t.admin, 0);
    expect(first.changes.length).toBeLessThanOrEqual(200);
    expect(first.reload).toBe(true);

    await mutate(t.db, t.admin, "item.create", { labId: lab.id, kind: "tool", name: "One More", tracking: "individual" });
    const started = performance.now();
    const steady = await changesSince(t.db, t.admin, first.cursor);
    const elapsed = performance.now() - started;
    const idle = await changesSince(t.db, t.admin, steady.cursor);

    expect(steady.changes).toHaveLength(1);
    expect(steady.reload).toBe(false);
    expect(idle.changes).toHaveLength(0);
    expect(Buffer.byteLength(JSON.stringify(steady))).toBeLessThan(50_000);
    expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThan(50_000);
    expect(elapsed).toBeLessThan(300);
  });

  test("a technician's poll never mentions another lab", async () => {
    const other = (await addLab(t, "Private Lab")).lab;
    const tech = await addUser(t, "technician", "Scoped Sam", [labId]);
    const start = await changesSince(t.db, tech, 0);
    await mutate(t.db, t.admin, "item.create", { labId: other.id, kind: "tool", name: "Hidden", tracking: "individual" });
    const next = await changesSince(t.db, tech, start.cursor);
    expect(next.changes).toHaveLength(0);
  });
});
