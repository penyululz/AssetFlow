/**
 * Choosing what to lend, changing a return date, finding what one person has, and several things going out or coming
 * back together. The rules of one hand-out and one return are in checkouts.test.ts; these are held to the same ones.
 */
import { afterAll, beforeAll, expect, test } from "vitest";
import { inventoryQuery } from "@/lib/server/assets/inventory-query";
import { listInventory } from "@/lib/server/assets/inventory";
import { borrowerNames, listCheckouts, type Checkout } from "@/lib/server/movements/checkouts";
import { todayIn } from "@/lib/domain/weeks";
import { addLab, failure, itemsExistSince, mutate, openTestDb, type TestDb } from "../helpers/testdb";

let t: TestDb;
let lab: string;
let opt: Record<string, string>;
type One = { item: { id: string; tag: string; version: number } };
type Out = { checkout: Checkout };

const item = async (name: string, more: Record<string, unknown> = {}, labId = lab) =>
  (await mutate<One>(t.db, t.admin, "item.create", { labId, kind: "equipment", name, tracking: "individual", ...more })).item;
const group = (name: string, quantity: number, labId = lab) => item(name, { tracking: "group", quantity }, labId);
const lend = async (itemId: string, recipientName: string, more: Record<string, unknown> = {}) =>
  (await mutate<Out>(t.db, t.admin, "checkout.create", { itemId, quantity: 1, recipientKind: "person", recipientName, ...more })).checkout;
const found = (itemId: string, groups: [string, number][]) =>
  mutate(t.db, t.admin, "assessment.create", { itemId, groups: groups.map(([key, quantity]) => ({ quantity, functionalConditionId: opt[`functional_condition.${key}`] })) });
const loan = async (id: string) => (await listCheckouts(t.db, t.admin, { ids: [id] }))[0]!;
const day = (offset: number) => new Date(Date.parse(`${todayIn()}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
const count = async (sql: string, values: unknown[] = []) => Number((await t.owner.query(sql, values)).rows[0].n);

beforeAll(async () => {
  t = await openTestDb("lr3_loans");
  await itemsExistSince(t, "2026-01-01");
  opt = Object.fromEntries((await t.owner.query("select id, seed_key from ref_options where seed_key is not null")).rows.map((row: { id: string; seed_key: string }) => [row.seed_key, row.id]));
  lab = (await addLab(t, "Studio")).lab.id;
});
afterAll(async () => t.close());

test("what is offered to lend is exactly what can be handed out, checked or not", async () => {
  const site = (await addLab(t, "Lending")).lab.id;
  const make = (name: string, more: Record<string, unknown> = {}) => item(name, more, site);
  await make("Never checked");
  await found((await make("Working")).id, [["working", 1]]);
  await found((await make("Partly working")).id, [["partially_working", 1]]);
  await found((await make("Broken")).id, [["not_working", 1]]);
  await lend((await make("Out already")).id, "Somebody");
  const kits = await group("Some kits free", 3, site);
  await lend(kits.id, "Somebody", { quantity: 2 });
  const chairs = await group("The free ones are broken", 3, site);
  await found(chairs.id, [["working", 1], ["not_working", 2]]);
  await lend(chairs.id, "Somebody");
  const lamps = await group("Counted again since", 2, site);
  await found(lamps.id, [["not_working", 2]]);
  await t.owner.query("update items set quantity = 5 where id = $1", [lamps.id]);
  await make("Paper", { kind: "supply", tracking: undefined, quantity: 5, stockUnit: "reams" });
  const retired = await make("Retired");
  await mutate(t.db, t.admin, "item.retire", { id: retired.id, expectedVersion: retired.version, lifecycle: "retired", reason: "Old" });
  await mutate(t.db, t.admin, "item.archive", { id: (await make("Archived")).id });
  const pc = await make("Computer");
  const part = await make("Fitted part");
  await t.owner.query("update items set parent_id = $1 where id = $2", [pc.id, part.id]);
  const repair = await make("Being repaired");
  await mutate(t.db, t.admin, "workorder.create", { itemId: repair.id, title: "Fix it", priorityId: opt["priority.high"] });
  await t.owner.query("update work_orders set status_id = $1 where item_id = $2", [opt["work_status.in_progress"], repair.id]);

  const offered = (await listInventory(t.db, t.admin, { ...inventoryQuery(new URLSearchParams(`lab=${site}&bucket=lend&sort=name`)), limit: 100 })).items.map((one) => one.name);
  expect(offered).toEqual(["Computer", "Counted again since", "Never checked", "Partly working", "Some kits free", "Working"]);

  // The hand-out itself is the rule: every one offered goes out, and every other one is refused.
  const all = (await t.owner.query("select i.id, n.name from items i join item_names n on n.id = i.name_id where i.lab_id = $1 order by n.name", [site])).rows as { id: string; name: string }[];
  const taken: string[] = [];
  for (const one of all) await lend(one.id, "Checker", { conditionReason: "Known" }).then(() => taken.push(one.name), () => undefined);
  expect(taken).toEqual(offered);
});

test("the return date of a loan is changed without returning it, and what it was is kept", async () => {
  const camera = await item("Camera");
  const out = await lend(camera.id, "Aisha Rahman", { dueDate: day(2) });
  const later = (await mutate<Out>(t.db, t.admin, "checkout.due", { id: out.id, expectedVersion: out.version, dueDate: day(9), note: "Needs it for the fair" })).checkout;
  expect(later).toMatchObject({ dueDate: day(9), status: "active", outstanding: 1, recipient: "Aisha Rahman" });
  expect(later.dueChanges).toMatchObject([{ from: day(2), to: day(9), note: "Needs it for the fair", by: expect.any(String) }]);
  expect(later.version).toBeGreaterThan(out.version);

  // A late loan is no longer late once a new date is agreed, and a date can be taken away.
  await t.owner.query("update checkouts set due_date = current_date - 3 where id = $1", [out.id]);
  const late = await loan(out.id);
  expect(late.overdue).toBe(true);
  const agreed = (await mutate<Out>(t.db, t.admin, "checkout.due", { id: out.id, expectedVersion: late.version, dueDate: day(1) })).checkout;
  expect(agreed.overdue).toBe(false);
  const open = (await mutate<Out>(t.db, t.admin, "checkout.due", { id: out.id, expectedVersion: agreed.version, dueDate: "" })).checkout;
  expect(open.dueDate).toBeNull();
  expect(open.dueChanges.map((change) => change.to)).toEqual([day(9), day(1), null]);
});

test("a return date that cannot be is refused, and nothing changes", async () => {
  const out = await lend((await item("Tripod")).id, "Ben Ong", { dueDate: day(3) });
  const change = (more: Record<string, unknown>) => failure(mutate(t.db, t.admin, "checkout.due", { id: out.id, expectedVersion: out.version, ...more }));
  expect(await change({ dueDate: day(-1) })).toMatchObject({ code: "VALIDATION", issues: [{ path: "dueDate", message: "The return date cannot be in the past." }] });
  expect(await change({ dueDate: day(3) })).toMatchObject({ code: "VALIDATION", issues: [{ path: "dueDate", message: "That is the return date it already has." }] });
  expect(await change({ dueDate: "soon" })).toMatchObject({ code: "VALIDATION", issues: [{ path: "dueDate" }] });
  expect(await change({ dueDate: day(5), expectedVersion: out.version + 1 })).toMatchObject({ code: "VERSION_CONFLICT" });
  expect(await loan(out.id)).toMatchObject({ dueDate: day(3), version: out.version, dueChanges: [] });
  const back = (await mutate<Out>(t.db, t.admin, "checkout.return", { id: out.id, expectedVersion: out.version })).checkout;
  expect(await failure(mutate(t.db, t.admin, "checkout.due", { id: out.id, expectedVersion: back.version, dueDate: day(5) }))).toMatchObject({ code: "ALREADY_RETURNED" });
});

test("a loan is not extended over days set aside for somebody else", async () => {
  const beamer = await item("Beamer");
  const out = await lend(beamer.id, "Ben Ong", { dueDate: day(2) });
  const { request } = await mutate<{ request: { id: string } }>(t.db, t.admin, "request.create", { itemId: beamer.id, quantity: 1, purpose: "Open day" });
  await t.owner.query("update checkout_requests set status = 'reserved', reserved_from = $2, reserved_until = $3 where id = $1", [request.id, day(5), day(6)]);
  const change = (dueDate: string) => mutate<Out>(t.db, t.admin, "checkout.due", { id: out.id, expectedVersion: out.version, dueDate });
  expect(await failure(change(day(5)))).toMatchObject({ code: "NOT_AVAILABLE", message: expect.stringContaining("set aside for another request") });
  expect(await failure(change(""))).toMatchObject({ code: "NOT_AVAILABLE" });
  expect((await change(day(4))).checkout.dueDate).toBe(day(4));
});

test("loans are found by who has them, what they are, their tag or their reference", async () => {
  const site = (await addLab(t, "Finding")).lab.id;
  const drill = await item("Cordless 100% drill", { tag: "FD-1" }, site);
  const saw = await item("Mitre saw", { tag: "FD-2" }, site);
  const old = await item("Old saw", { tag: "FD-3" }, site);
  const first = await lend(drill.id, "Carla Diaz", { purpose: "Roof work" });
  await lend(saw.id, "carla diaz (evening class)");
  const done = await lend(old.id, "Carla Diaz");
  await mutate(t.db, t.admin, "checkout.return", { id: done.id, expectedVersion: done.version });
  const names = async (q: string, more = {}) => (await listCheckouts(t.db, t.admin, { labId: site, status: "active", q, ...more })).map((one) => one.itemName).sort();
  expect(await names("carla")).toEqual(["Cordless 100% drill", "Mitre saw"]);
  expect(await names("  CARLA   diaz ")).toEqual(["Cordless 100% drill", "Mitre saw"]);
  expect(await names("mitre")).toEqual(["Mitre saw"]);
  expect(await names("fd-1")).toEqual(["Cordless 100% drill"]);
  expect(await names("roof")).toEqual(["Cordless 100% drill"]);
  expect(await names(first.ref)).toEqual(["Cordless 100% drill"]);
  // % and _ are letters like any other, not wildcards.
  expect(await names("100%")).toEqual(["Cordless 100% drill"]);
  expect(await names("_")).toEqual([]);
  expect(await names("nobody")).toEqual([]);
  expect(await names("")).toHaveLength(2);
  expect(await names("carla", { status: undefined })).toHaveLength(3);
});

test("somebody's name is offered once, as it was last written", async () => {
  const site = (await addLab(t, "Names")).lab.id;
  await lend((await item("One", {}, site)).id, "dina yusof");
  await lend((await item("Two", {}, site)).id, "Dina Yusof");
  await lend((await item("Three", {}, site)).id, "Room 12", { recipientKind: "location" });
  await mutate(t.db, t.admin, "person.create", { name: "Emil Novak" });
  const names = await borrowerNames(t.db);
  expect(names.filter((name) => /dina/i.test(name))).toEqual(["Dina Yusof"]);
  expect(names).toContain("Emil Novak");
  expect(names).not.toContain("Room 12");
});

test("several assets go to one person in one step, or none does", async () => {
  const [laptop, dock, screen] = [await item("Laptop"), await item("Dock"), await item("Screen")];
  const to = { recipientKind: "person", recipientName: "New Starter", dueDate: day(30), purpose: "First day" };
  const done = await mutate<{ checkouts: Checkout[] }>(t.db, t.admin, "checkout.createMany", { itemIds: [laptop.id, dock.id], ...to });
  expect(done.checkouts).toHaveLength(2);
  expect(done.checkouts).toEqual(expect.arrayContaining([expect.objectContaining({ itemName: "Laptop", recipient: "New Starter", dueDate: day(30), purpose: "First day", quantity: 1 })]));

  // One that cannot go stops all of them, and is named.
  const before = await count("select count(*)::int as n from checkouts");
  const refused = await failure(mutate(t.db, t.admin, "checkout.createMany", { itemIds: [screen.id, laptop.id], ...to }));
  expect(refused).toMatchObject({ code: "NOT_AVAILABLE", message: expect.stringContaining(laptop.tag) });
  expect(await count("select count(*)::int as n from checkouts")).toBe(before);

  const many = (itemIds: unknown, more: Record<string, unknown> = {}) => failure(mutate(t.db, t.admin, "checkout.createMany", { itemIds, ...to, ...more }));
  expect(await many([])).toMatchObject({ code: "VALIDATION", issues: [{ path: "itemIds" }] });
  expect(await many([screen.id, screen.id])).toMatchObject({ code: "VALIDATION", issues: [{ path: "itemIds" }] });
  expect(await many([screen.id], { recipientName: " " })).toMatchObject({ code: "VALIDATION", issues: [{ path: "recipientName", message: "Enter the person's name." }] });
  // Whatever stops one asset, the refusal says which: a dozen can be ticked, and only one of them is to be unticked.
  const stops = async (name: string, spoil: (id: string) => Promise<unknown>) => {
    const one = await item(name);
    await spoil(one.id);
    const { code, message } = (await many([screen.id, one.id])) as { code: string; message: string };
    expect(message, name).toContain(one.tag);
    return code;
  };
  expect(await stops("Fitted", (id) => t.owner.query("update items set parent_id = $1 where id = $2", [dock.id, id]))).toBe("ATTACHED");
  expect(await stops("Down", async (id) => {
    await mutate(t.db, t.admin, "workorder.create", { itemId: id, title: "Fix it", priorityId: opt["priority.high"] });
    await t.owner.query("update work_orders set downtime_since = now() where item_id = $1", [id]);
  })).toBe("NOT_USABLE");
  expect(await stops("Half working", (id) => found(id, [["partially_working", 1]]))).toBe("NOT_USABLE");
  // How many of a group go is a choice, so a group is lent on its own page.
  expect(await many([screen.id, (await group("Cables", 5)).id])).toMatchObject({ code: "VALIDATION", message: expect.any(String), issues: [{ path: "itemIds", message: expect.stringContaining("is a group") }] });
  expect(await count("select count(*)::int as n from checkouts")).toBe(before);
});

test("several loans come back in one step, or none does", async () => {
  const [a, b, c] = [await lend((await item("Mic")).id, "Crew"), await lend((await group("Stands", 6)).id, "Crew", { quantity: 4 }), await lend((await item("Mixer")).id, "Crew")];
  const partly = (await mutate<Out>(t.db, t.admin, "checkout.return", { id: b.id, expectedVersion: b.version, quantity: 1 })).checkout;
  const line = (one: Checkout) => ({ id: one.id, expectedVersion: one.version });

  // A loan that changed meanwhile stops all of them: b was partly returned after this list was read.
  expect(await failure(mutate(t.db, t.admin, "checkout.returnMany", { loans: [line(a), line(b)] }))).toMatchObject({ code: "VERSION_CONFLICT" });
  expect((await loan(a.id)).status).toBe("active");

  const done = await mutate<{ loans: number; units: number }>(t.db, t.admin, "checkout.returnMany", { loans: [line(a), line(partly)], note: "After the show" });
  expect(done).toEqual({ loans: 2, units: 4 });
  expect(await loan(a.id)).toMatchObject({ status: "returned", returns: [{ quantity: 1, reason: "return", note: "After the show" }] });
  expect(await loan(b.id)).toMatchObject({ status: "returned", outstanding: 0, returns: [{ quantity: 1 }, { quantity: 3, note: "After the show" }] });
  expect((await loan(c.id)).status).toBe("active");

  const gone = await loan(a.id);
  expect(await failure(mutate(t.db, t.admin, "checkout.returnMany", { loans: [line(c), line(gone)] }))).toMatchObject({ code: "ALREADY_RETURNED", message: expect.stringContaining(gone.ref) });
  expect((await loan(c.id)).status).toBe("active");
  for (const loans of [[], [line(c), line(c)], [{ id: "x", expectedVersion: 1 }], Array.from({ length: 101 }, () => line(c))])
    expect(await failure(mutate(t.db, t.admin, "checkout.returnMany", { loans }))).toMatchObject({ code: "VALIDATION" });
});

test("two people returning overlapping lists at once record each loan once", async () => {
  const loans = [await lend((await item("Key 1")).id, "Guard"), await lend((await item("Key 2")).id, "Guard"), await lend((await item("Key 3")).id, "Guard")];
  const lines = loans.map((one) => ({ id: one.id, expectedVersion: one.version }));
  const results = await Promise.allSettled([mutate(t.db, t.admin, "checkout.returnMany", { loans: lines }), mutate(t.db, t.admin, "checkout.returnMany", { loans: [...lines].reverse() })]);
  expect(results.map((one) => one.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(await count("select count(*)::int as n from checkout_returns where checkout_id = any($1)", [loans.map((one) => one.id)])).toBe(3);
});
