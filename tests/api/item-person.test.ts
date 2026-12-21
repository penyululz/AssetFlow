import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { listInventory, type ItemRow } from "@/lib/server/assets/inventory";
import { listPeople, type Person } from "@/lib/server/sites/people";
import { addLab, failure, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: ItemRow };
type Order = { transfer: { id: string; version: number; lines: { id: string }[] } };

let t: TestDb;
let lab1: string;
let lab2: string;

beforeAll(async () => {
  t = await openTestDb("lr3_item_person");
  lab1 = (await addLab(t, "Person Site One")).lab.id;
  lab2 = (await addLab(t, "Person Site Two")).lab.id;
});
afterAll(async () => t.close());

const person = async (name: string) => (await mutate<{ person: Person }>(t.db, t.admin, "person.create", { name })).person;
const deactivate = async (p: Person) =>
  (await mutate<{ person: Person }>(t.db, t.admin, "person.activate", { id: p.id, expectedVersion: p.version, active: false })).person;
const create = (extra: Record<string, unknown> = {}, labId = lab1) =>
  mutate<One>(t.db, t.admin, "item.create", { labId, kind: "equipment", name: "Projector", tracking: "individual", ...extra });
const assign = (item: ItemRow, personId: string | null, note?: string) =>
  mutate<One>(t.db, t.admin, "item.person", { id: item.id, expectedVersion: item.version, personId, ...(note ? { note } : {}) });
const history = async (itemId: string) =>
  (await t.owner.query("select detail from audit_events where action = 'item.person' and entity_id = $1 order by id", [itemId])).rows.map((row) => row.detail);
const personOf = async (itemId: string) => (await t.owner.query("select person_id from items where id = $1", [itemId])).rows[0].person_id as string | null;

describe("person in charge of an item", () => {
  test("sets, changes and clears the person in charge, each with an audit row", async () => {
    const [ali, siti] = [await person("Ali Set"), await person("Siti Set")];
    const { item } = await create();
    expect(item.person).toBeNull();

    const set = await assign(item, ali.id, "Handed over at the start of term");
    expect(set.item.person).toEqual({ id: ali.id, name: "Ali Set", active: true });
    const changed = await assign(set.item, siti.id);
    expect(changed.item.person).toMatchObject({ id: siti.id, name: "Siti Set" });
    const cleared = await assign(changed.item, null);
    expect(cleared.item.person).toBeNull();

    expect(await history(item.id)).toEqual([
      { from: null, to: ali.id, fromName: null, toName: "Ali Set", note: "Handed over at the start of term" },
      { from: ali.id, to: siti.id, fromName: "Ali Set", toName: "Siti Set", note: null },
      { from: siti.id, to: null, fromName: "Siti Set", toName: null, note: null },
    ]);
  });

  test("setting the same person again changes nothing and writes no audit row", async () => {
    const ali = await person("Ali Same");
    const { item } = await create();
    const set = await assign(item, ali.id);
    const again = await assign(set.item, ali.id);
    expect(again.item.version).toBe(set.item.version);
    expect(await history(item.id)).toHaveLength(1);
  });

  test("create and update take a person, and update writes the audit row", async () => {
    const [ali, siti] = [await person("Ali Edit"), await person("Siti Edit")];
    const made = await create({ personId: ali.id });
    expect(made.item.person).toMatchObject({ id: ali.id });
    expect(await history(made.item.id)).toEqual([{ from: null, to: ali.id, fromName: null, toName: "Ali Edit", note: null }]);
    const moved = await mutate<One>(t.db, t.admin, "item.update", { id: made.item.id, expectedVersion: made.item.version, name: "Projector", personId: siti.id });
    expect(moved.item.person).toMatchObject({ id: siti.id });
    expect((await history(made.item.id))[1]).toEqual({ from: ali.id, to: siti.id, fromName: "Ali Edit", toName: "Siti Edit", note: null });
  });

  test("an inactive person cannot be chosen", async () => {
    const gone = await deactivate(await person("Gone Person"));
    const { item } = await create();
    const other = await create({ name: "Other" });
    const onPath = (error: { issues: { path: string }[] }) => expect(error.issues).toContainEqual(expect.objectContaining({ path: "personId" }));

    onPath(await failure(assign(item, gone.id)));
    onPath(await failure(mutate(t.db, t.admin, "item.person.bulk", { items: [{ id: item.id, expectedVersion: item.version }], personId: gone.id })));
    onPath(await failure(create({ personId: gone.id })));
    onPath(await failure(mutate(t.db, t.admin, "item.update", { id: other.item.id, expectedVersion: other.item.version, name: "Other", personId: gone.id })));
    expect(await personOf(item.id)).toBeNull();
    expect(await personOf(other.item.id)).toBeNull();
  });

  test("an item keeps an inactive person and shows them as inactive", async () => {
    const leaver = await person("Leaver");
    const { item } = await create({ personId: leaver.id });
    await deactivate(leaver);
    const listed = (await listInventory(t.db, t.admin, { labId: lab1, q: item.tag })).items[0]!;
    expect(listed.person).toEqual({ id: leaver.id, name: "Leaver", active: false });
    // Saving the item's other details with its own inactive person keeps them; so does leaving the key out.
    const kept = await mutate<One>(t.db, t.admin, "item.update", { id: item.id, expectedVersion: listed.version, name: "Projector", personId: leaver.id, notes: "Lamp replaced" });
    expect(kept.item.person).toMatchObject({ id: leaver.id, active: false });
    const omitted = await mutate<One>(t.db, t.admin, "item.update", { id: item.id, expectedVersion: kept.item.version, name: "Projector" });
    expect(omitted.item.person).toMatchObject({ id: leaver.id });
    expect(await history(item.id)).toHaveLength(1);
  });

  test("an update that leaves out brand, asset number and person keeps them; null or blank clears", async () => {
    const ali = await person("Ali Keep");
    const { item } = await create({ brand: "Epson", assetNumber: "KEEP-1", personId: ali.id });
    const kept = await mutate<One>(t.db, t.admin, "item.update", { id: item.id, expectedVersion: item.version, name: "Projector", notes: "Cleaned" });
    expect(kept.item).toMatchObject({ brand: "Epson", assetNumber: "KEEP-1", person: { id: ali.id } });
    const blank = await mutate<One>(t.db, t.admin, "item.update", { id: item.id, expectedVersion: kept.item.version, name: "Projector", brand: "  ", assetNumber: null, personId: null });
    expect(blank.item).toMatchObject({ brand: null, assetNumber: null, person: null });
    expect(await history(item.id)).toHaveLength(2);
    const set = await mutate<One>(t.db, t.admin, "item.update", { id: item.id, expectedVersion: blank.item.version, name: "Projector", brand: "BenQ", assetNumber: "KEEP-2", personId: ali.id });
    expect(set.item).toMatchObject({ brand: "BenQ", assetNumber: "KEEP-2", person: { id: ali.id } });
  });

  test("bulk sets every item and writes one audit row per item", async () => {
    const ali = await person("Ali Bulk");
    const items = [(await create({ name: "Bulk A" })).item, (await create({ name: "Bulk B" })).item, (await create({ name: "Bulk C" })).item];
    const result = await mutate<{ changed: number }>(t.db, t.admin, "item.person.bulk", {
      items: items.map((item) => ({ id: item.id, expectedVersion: item.version })), personId: ali.id, note: "Lab audit",
    });
    expect(result.changed).toBe(3);
    for (const item of items) {
      expect(await personOf(item.id)).toBe(ali.id);
      expect(await history(item.id)).toEqual([{ from: null, to: ali.id, fromName: null, toName: "Ali Bulk", note: "Lab audit" }]);
    }
    const total = Number((await t.owner.query("select count(*)::int n from audit_events where action = 'item.person' and detail->>'to' = $1", [ali.id])).rows[0].n);
    expect(total).toBe(3);
  });

  test("bulk with one stale version changes nothing", async () => {
    const [old, next] = [await person("Old Bulk"), await person("New Bulk")];
    const items = [(await create({ name: "Stale A", personId: old.id })).item, (await create({ name: "Stale B", personId: old.id })).item, (await create({ name: "Stale C", personId: old.id })).item];
    // Someone edits the middle item after the selection was made.
    await mutate(t.db, t.admin, "item.update", { id: items[1]!.id, expectedVersion: items[1]!.version, name: "Stale B", notes: "Moved shelf" });
    const refused = await failure(
      mutate(t.db, t.admin, "item.person.bulk", { items: items.map((item) => ({ id: item.id, expectedVersion: item.version })), personId: next.id }),
    );
    expect(refused.code).toBe("VERSION_CONFLICT");
    for (const item of items) expect(await personOf(item.id)).toBe(old.id);
    for (const item of items) expect(await history(item.id)).toHaveLength(1);
  });

  test("bulk refuses archived, stock and in-transit items, naming them", async () => {
    const ali = await person("Ali Refuse");
    const archived = (await create({ name: "Refuse Archived" })).item;
    const archivedNow = (await mutate<One>(t.db, t.admin, "item.archive", { id: archived.id })).item;
    const stock = (await mutate<One>(t.db, t.admin, "item.create", { labId: lab1, kind: "supply", name: "Refuse Stock", quantity: 5, stockUnit: "boxes" })).item;
    const travelling = (await create({ name: "Refuse Travelling" })).item;
    await mutate(t.db, t.admin, "transfer.dispatch", { fromLabId: lab1, toLabId: lab2, lines: [{ itemId: travelling.id }] });
    const travellingNow = (await listInventory(t.db, t.admin, { labId: lab1, q: travelling.tag })).items[0]!;
    const fine = (await create({ name: "Refuse Fine" })).item;

    const refused = await failure(
      mutate(t.db, t.admin, "item.person.bulk", {
        items: [archivedNow, stock, travellingNow, fine].map((item) => ({ id: item.id, expectedVersion: item.version })), personId: ali.id,
      }),
    );
    expect(refused.code).toBe("VALIDATION");
    const message = refused.issues.map((issue) => issue.message).join(" ");
    for (const item of [archivedNow, stock, travellingNow]) expect(message).toContain(item.tag);
    expect(message).not.toContain(fine.tag);
    expect(await personOf(fine.id)).toBeNull();
  });

  test("item.update refuses a change of person for the same items as item.person, and still saves their other details", async () => {
    const ali = await person("Ali Same Rules");
    const update = (item: ItemRow, extra: Record<string, unknown>) => mutate<One>(t.db, t.admin, "item.update", { id: item.id, expectedVersion: item.version, name: item.name, ...extra });
    const onPerson = (error: { issues: { path: string; message: string }[] }, tag: string) =>
      expect(error.issues).toContainEqual(expect.objectContaining({ path: "personId", message: expect.stringContaining(tag) }));

    const stock = (await mutate<One>(t.db, t.admin, "item.create", { labId: lab1, kind: "supply", name: "Same Rules Stock", quantity: 5, stockUnit: "boxes" })).item;
    onPerson(await failure(update(stock, { personId: ali.id })), stock.tag);
    expect((await update(stock, { notes: "Counted" })).item.person).toBeNull();

    const travelling = (await create({ name: "Same Rules Travelling" })).item;
    await mutate(t.db, t.admin, "transfer.dispatch", { fromLabId: lab1, toLabId: lab2, lines: [{ itemId: travelling.id }] });
    const travellingNow = (await listInventory(t.db, t.admin, { labId: lab1, q: travelling.tag })).items[0]!;
    onPerson(await failure(update(travellingNow, { personId: ali.id })), travelling.tag);

    const archived = (await create({ name: "Same Rules Archived" })).item;
    const archivedNow = (await mutate<One>(t.db, t.admin, "item.archive", { id: archived.id })).item;
    onPerson(await failure(update(archivedNow, { personId: ali.id })), archived.tag);
    expect(await personOf(archived.id)).toBeNull();

    // A retired item may change its person on both paths.
    const retired = (await create({ name: "Same Rules Retired", personId: ali.id })).item;
    const retiredNow = (await mutate<One>(t.db, t.admin, "item.retire", { id: retired.id, lifecycle: "retired", reason: "Beyond repair" })).item;
    const siti = await person("Siti Same Rules");
    const viaUpdate = await update(retiredNow, { personId: siti.id });
    expect(viaUpdate.item.person).toMatchObject({ id: siti.id });
    expect((await assign(viaUpdate.item, ali.id)).item.person).toMatchObject({ id: ali.id });
  });

  test("inventory filters by person and by no one, and search finds the name", async () => {
    const zed = await person("Zedekiah Finder");
    const held = (await create({ name: "Filter Held", personId: zed.id })).item;
    const free = (await create({ name: "Filter Free" })).item;
    const ids = async (query: Parameters<typeof listInventory>[2]) => (await listInventory(t.db, t.admin, { labId: lab1, ...query })).items.map((row) => row.id);

    expect(await ids({ personId: zed.id })).toEqual([held.id]);
    const none = await ids({ personId: "none" });
    expect(none).toContain(free.id);
    expect(none).not.toContain(held.id);
    expect(await ids({ personId: "not-a-uuid" })).toEqual([]);
    expect(await ids({ q: "zedekiah" })).toEqual([held.id]);
    expect(await ids({ q: "ze" })).toContain(held.id);
  });

  test("a split record keeps the person in charge", async () => {
    const ali = await person("Ali Split");
    const group = (await create({ name: "Split chairs", tracking: "group", quantity: 4, personId: ali.id })).item;
    const sent = await mutate<Order>(t.db, t.admin, "transfer.dispatch", { fromLabId: lab1, toLabId: lab2, lines: [{ itemId: group.id, quantity: 2 }] });
    await mutate(t.db, t.admin, "transfer.receive", { id: sent.transfer.id, expectedVersion: sent.transfer.version, lines: [{ lineId: sent.transfer.lines[0]!.id, quantity: 2 }] });
    const split = (await t.owner.query("select person_id from items where split_from_item_id = $1", [group.id])).rows;
    expect(split).toEqual([{ person_id: ali.id }]);
  });

  test("a person's itemCount counts active, non-archived items", async () => {
    const ali = await person("Ali Count");
    const [a, b, c, d] = [await create({ name: "Count A", personId: ali.id }), await create({ name: "Count B", personId: ali.id }), await create({ name: "Count C", personId: ali.id }), await create({ name: "Count D", personId: ali.id })];
    const count = async () => (await listPeople(t.db, t.admin, {})).find((p) => p.id === ali.id)!.itemCount;
    expect(await count()).toBe(4);
    await mutate(t.db, t.admin, "item.archive", { id: b.item.id });
    await mutate(t.db, t.admin, "item.retire", { id: c.item.id, lifecycle: "retired", reason: "Beyond repair" });
    expect(await count()).toBe(2);
    expect([a, d]).toHaveLength(2);
  });

  test("a person who was in charge of an item cannot be deleted", async () => {
    const ali = await person("Ali Delete");
    const { item } = await create();
    await assign(item, ali.id);
    await assign((await listInventory(t.db, t.admin, { labId: lab1, q: item.tag })).items[0]!, null);
    const shut = await deactivate(ali);
    const refused = await failure(mutate(t.db, t.admin, "person.delete", { id: shut.id, expectedVersion: shut.version }));
    expect(refused.code).toBe("DELETE_REFUSED");
    expect(Number((await t.owner.query("select count(*)::int n from people where id = $1", [shut.id])).rows[0].n)).toBe(1);
  });
});
