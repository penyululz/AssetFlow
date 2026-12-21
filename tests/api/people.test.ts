import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { deletePlan } from "@/lib/server/delete";
import { listPeople, type Person } from "@/lib/server/sites/people";
import { addLab, failure, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { person: Person; warning?: string };
type ItemOne = { item: { id: string; version: number } };
let t: TestDb;
let lab: string;

const add = (name: string, extra: Record<string, unknown> = {}) => mutate<One>(t.db, t.admin, "person.create", { name, ...extra });
const names = async (query: { inactive?: boolean; q?: string } = {}) => (await listPeople(t.db, t.admin, query)).map((person) => person.name);
const auditCount = async (action: string, id: string) =>
  Number((await t.owner.query("select count(*)::int as n from audit_events where action = $1 and entity_id = $2", [action, id])).rows[0].n);

beforeAll(async () => {
  t = await openTestDb("lr3_people");
  lab = (await addLab(t, "People Site")).lab.id;
});
afterAll(async () => t.close());

describe("people directory", () => {
  test("adds a person and lists them", async () => {
    const made = await add("Nurul Huda", { position: " Lecturer ", department: "", email: "nurul@example.com" });
    expect(made.warning).toBeUndefined();
    expect(made.person).toMatchObject({ name: "Nurul Huda", position: "Lecturer", department: null, email: "nurul@example.com", active: true, itemCount: 0 });
    const listed = (await listPeople(t.db, t.admin, {})).find((person) => person.id === made.person.id);
    expect(listed).toMatchObject({ name: "Nurul Huda", itemCount: 0, version: made.person.version });
  });

  test("warns but saves a second active person with the same name", async () => {
    const first = await add("Aisyah binti Ali");
    const second = await add("  aisyah   binti ali ");
    expect(second.warning).toContain("Aisyah binti Ali");
    expect(second.person.id).not.toBe(first.person.id);
    expect((await names()).filter((name) => name.toLowerCase().replace(/\s+/g, " ").trim() === "aisyah binti ali")).toHaveLength(2);
  });

  test("inactive people are hidden unless asked for", async () => {
    const made = await add("Zainal Gone");
    await mutate(t.db, t.admin, "person.activate", { id: made.person.id, expectedVersion: made.person.version, active: false });
    expect(await names()).not.toContain("Zainal Gone");
    expect(await names({ inactive: true })).toContain("Zainal Gone");
    expect(await names({ q: "zainal" })).toEqual([]);
    expect(await names({ q: "zainal", inactive: true })).toEqual(["Zainal Gone"]);
  });

  test("a person never in charge can be deleted", async () => {
    const made = await add("Mistaken Entry");
    const shut = (await mutate<{ person: Person }>(t.db, t.admin, "person.activate", { id: made.person.id, expectedVersion: made.person.version, active: false })).person;
    await mutate(t.db, t.admin, "person.delete", { id: shut.id, expectedVersion: shut.version });
    expect(Number((await t.owner.query("select count(*)::int as n from people where id = $1", [shut.id])).rows[0].n)).toBe(0);
    expect(await auditCount("person.delete", shut.id)).toBe(1);
  });

  test("an active person cannot be deleted, and the refusal says to make them inactive", async () => {
    const made = await add("Still Active");
    const refused = await failure(mutate(t.db, t.admin, "person.delete", { id: made.person.id, expectedVersion: made.person.version }));
    expect(refused.message).toBe("Make them inactive first. Only inactive people can be deleted.");
    expect((await deletePlan(t.db, t.admin, "person", made.person.id)).refusal).toBe(refused.message);
    expect(Number((await t.owner.query("select count(*)::int as n from people where id = $1", [made.person.id])).rows[0].n)).toBe(1);
  });

  test("a person who was ever in charge cannot be deleted", async () => {
    const holder = await add("Holder Now");
    const former = await add("Former Holder");
    const item = (await mutate<ItemOne>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Charged scope", tracking: "individual" })).item;
    // Task 4 adds item.person; until then the same two facts are written directly.
    await t.owner.query("update items set person_id = $1 where id = $2", [holder.person.id, item.id]);
    await t.owner.query(
      `insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail) values ($1, 'item.person', 'item', $2, $3, $4::jsonb)`,
      [t.admin.id, item.id, lab, JSON.stringify({ from: former.person.id, to: holder.person.id, fromName: "Former Holder", toName: "Holder Now", note: null })],
    );
    await mutate(t.db, t.admin, "item.archive", { id: item.id });
    for (const person of [holder, former]) {
      const shut = (await mutate<{ person: Person }>(t.db, t.admin, "person.activate", { id: person.person.id, expectedVersion: person.person.version, active: false })).person;
      const refused = await failure(mutate(t.db, t.admin, "person.delete", { id: shut.id, expectedVersion: shut.version }));
      expect(refused.code).toBe("DELETE_REFUSED");
      expect(refused.message).toContain("in charge of an item");
      expect(refused.message).toContain("inactive");
      expect(Number((await t.owner.query("select count(*)::int as n from people where id = $1", [shut.id])).rows[0].n)).toBe(1);
    }
  });

  test("counts only active, non-archived items", async () => {
    const person = await add("Counted Person");
    const keep = (await mutate<ItemOne>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Counted kit", tracking: "individual" })).item;
    const gone = (await mutate<ItemOne>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Archived kit", tracking: "individual" })).item;
    await t.owner.query("update items set person_id = $1 where id = any($2::uuid[])", [person.person.id, [keep.id, gone.id]]);
    await mutate(t.db, t.admin, "item.archive", { id: gone.id });
    expect((await listPeople(t.db, t.admin, {})).find((entry) => entry.id === person.person.id)!.itemCount).toBe(1);
  });

  test("each write records an audit event", async () => {
    const made = await add("Audited Person");
    expect(await auditCount("person.create", made.person.id)).toBe(1);
    const updated = await mutate<One>(t.db, t.admin, "person.update", { id: made.person.id, expectedVersion: made.person.version, name: "Audited Person Jr", phone: "0123" });
    expect(updated.person).toMatchObject({ name: "Audited Person Jr", phone: "0123" });
    expect(await auditCount("person.update", made.person.id)).toBe(1);
    await mutate(t.db, t.admin, "person.activate", { id: made.person.id, expectedVersion: updated.person.version, active: false });
    expect(await auditCount("person.activate", made.person.id)).toBe(1);
  });

  test("version conflict on update", async () => {
    const made = await add("Versioned Person");
    await mutate(t.db, t.admin, "person.update", { id: made.person.id, expectedVersion: made.person.version, name: "Versioned Person" });
    const refused = await failure(mutate(t.db, t.admin, "person.update", { id: made.person.id, expectedVersion: made.person.version, name: "Late edit" }));
    expect(refused.code).toBe("VERSION_CONFLICT");
  });

  test("refuses a blank or over-long name", async () => {
    const blank = await failure(add("   "));
    expect(blank.code).toBe("VALIDATION");
    const long = await failure(add("x".repeat(121)));
    expect(long.code).toBe("VALIDATION");
  });

  test("a person who only ever appears as the new holder in the history cannot be deleted", async () => {
    const early = await add("Early Holder");
    const later = await add("Later Holder");
    const item = (await mutate<ItemOne>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Handed on", tracking: "individual" })).item;
    await t.owner.query("update items set person_id = $1 where id = $2", [later.person.id, item.id]);
    await t.owner.query(
      `insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail) values ($1, 'item.person', 'item', $2, $3, $4::jsonb)`,
      [t.admin.id, item.id, lab, JSON.stringify({ from: null, to: early.person.id, fromName: null, toName: "Early Holder", note: null })],
    );
    const shut = (await mutate<{ person: Person }>(t.db, t.admin, "person.activate", { id: early.person.id, expectedVersion: early.person.version, active: false })).person;
    const refused = await failure(mutate(t.db, t.admin, "person.delete", { id: shut.id, expectedVersion: shut.version }));
    expect(refused.code).toBe("DELETE_REFUSED");
  });
});

describe("lr_delete_person, called directly as the app role", () => {
  const call = (id: string) => t.db.execute(sql`select lr_delete_person(${id}::uuid)`);
  const inactive = async (name: string) => {
    const made = await add(name);
    return (await mutate<{ person: Person }>(t.db, t.admin, "person.activate", { id: made.person.id, expectedVersion: made.person.version, active: false })).person;
  };
  const exists = async (id: string) => Number((await t.owner.query("select count(*)::int as n from people where id = $1", [id])).rows[0].n);

  test("deletes an inactive person nobody used", async () => {
    const person = await inactive("Fn Unused");
    await call(person.id);
    expect(await exists(person.id)).toBe(0);
  });

  test("refuses an active person", async () => {
    const person = await add("Fn Active");
    await expect(call(person.person.id)).rejects.toThrow();
    expect(await exists(person.person.id)).toBe(1);
  });

  test("refuses a person an item points at", async () => {
    const person = await inactive("Fn Holder");
    const item = (await mutate<ItemOne>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Fn held", tracking: "individual" })).item;
    await t.owner.query("update items set person_id = $1 where id = $2", [person.id, item.id]);
    await expect(call(person.id)).rejects.toThrow();
    expect(await exists(person.id)).toBe(1);
  });

  test("refuses a person named only in the history", async () => {
    const person = await inactive("Fn Named");
    const item = (await mutate<ItemOne>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Fn logged", tracking: "individual" })).item;
    await t.owner.query(
      `insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail) values ($1, 'item.person', 'item', $2, $3, $4::jsonb)`,
      [t.admin.id, item.id, lab, JSON.stringify({ from: person.id, to: null, fromName: "Fn Named", toName: null, note: null })],
    );
    await expect(call(person.id)).rejects.toThrow();
    expect(await exists(person.id)).toBe(1);
  });
});
