import { afterAll, beforeAll, expect, test } from "vitest";
import { getItemRow } from "@/lib/server/assets/inventory";
import type { Place } from "@/lib/server/sites/places";
import { addLab, failure, mutate, openTestDb, type TestDb } from "../helpers/testdb";

// Add item, Edit item and Add multiple save the item's place in the same write as the rest of the item.

let t: TestDb;
let labA: string;
let labB: string;
let roomA: Place;
let benchA: Place;
let roomB: Place;

const place = async (labId: string, name: string) => (await mutate<{ place: Place }>(t.db, t.admin, "place.create", { labId, name })).place;
const create = (payload: Record<string, unknown>) =>
  mutate<{ item: { id: string; version: number } }>(t.db, t.admin, "item.create", { labId: labA, kind: "equipment", tracking: "individual", name: "Oscilloscope", ...payload });
const read = async (id: string) => (await t.db.transaction((tx) => getItemRow(tx, id)))!;
const placeAudits = async (id: string) =>
  (await t.owner.query("select detail from audit_events where action = 'item.place' and entity_id = $1 order by id", [id])).rows.map((row) => row.detail);

beforeAll(async () => {
  t = await openTestDb("lr3_item_place");
  labA = (await addLab(t, "Electronics")).lab.id;
  labB = (await addLab(t, "Mechanics")).lab.id;
  roomA = await place(labA, "Room 1");
  benchA = await place(labA, "Bench room");
  roomB = await place(labB, "Room 9");
});
afterAll(async () => t.close());

test("create saves the place and the item shows it", async () => {
  const item = (await create({ placeId: roomA.id })).item;
  expect((await read(item.id)).place).toMatchObject({ id: roomA.id, path: "Room 1" });
  expect(await placeAudits(item.id)).toEqual([{ from: null, to: roomA.id }]);
});

test("create refuses a place of another site", async () => {
  expect((await failure(create({ placeId: roomB.id }))).issues[0]?.path).toBe("placeId");
});

test("create refuses an archived place", async () => {
  const old = await place(labA, "Old store");
  await mutate(t.db, t.admin, "place.archive", { id: old.id, expectedVersion: old.version });
  expect((await failure(create({ placeId: old.id }))).issues[0]?.path).toBe("placeId");
});

test("create without a place records none", async () => {
  const item = (await create({})).item;
  expect((await read(item.id)).place).toBeNull();
  expect(await placeAudits(item.id)).toEqual([]);
});

test("edit sets, keeps and clears the place", async () => {
  const item = (await create({})).item;
  const edit = async (payload: Record<string, unknown>) =>
    mutate(t.db, t.admin, "item.update", { id: item.id, expectedVersion: (await read(item.id)).version, name: "Oscilloscope", ...payload });

  await edit({ placeId: benchA.id });
  expect((await read(item.id)).place?.id).toBe(benchA.id);
  await edit({ model: "DS1054Z" }); // placeId left out: unchanged
  expect((await read(item.id)).place?.id).toBe(benchA.id);
  await edit({ placeId: "" });
  expect((await read(item.id)).place).toBeNull();
  expect(await placeAudits(item.id)).toEqual([
    { from: null, to: benchA.id },
    { from: benchA.id, to: null },
  ]);
  expect((await failure(edit({ placeId: roomB.id }))).issues[0]?.path).toBe("placeId");
});

test("Add multiple puts every unit in the place", async () => {
  const result = await mutate<{ items: { id: string }[] }>(t.db, t.admin, "item.batchCreate", {
    labId: labA,
    kind: "equipment",
    name: "Multimeter",
    placeId: roomA.id,
    rows: [{ serial: "MM-1" }, { serial: "MM-2" }],
  });
  for (const item of result.items) expect((await read(item.id)).place?.id).toBe(roomA.id);
});

// "Anywhere in the site": an item that has no fixed place is recorded as such, unlike one whose place was never given.

test("create with 'anywhere in the site' records that, not an unknown place", async () => {
  const item = (await create({ placeId: "site" })).item;
  const row = await read(item.id);
  expect(row.place).toBeNull();
  expect(row.wholeSite).toBe(true);
  expect(await placeAudits(item.id)).toEqual([{ from: null, to: "site" }]);
  const never = (await create({})).item;
  expect((await read(never.id)).wholeSite).toBe(false);
});

test("edit moves between a place and 'anywhere in the site', and keeps it when the place is not sent", async () => {
  const item = (await create({ placeId: "site" })).item;
  const edit = async (payload: Record<string, unknown>) =>
    mutate(t.db, t.admin, "item.update", { id: item.id, expectedVersion: (await read(item.id)).version, name: "Oscilloscope", ...payload });

  await edit({ placeId: roomA.id });
  expect(await read(item.id)).toMatchObject({ place: { id: roomA.id }, wholeSite: false });
  await edit({ placeId: "site" });
  expect(await read(item.id)).toMatchObject({ place: null, wholeSite: true });
  await edit({ model: "TBS1052C" }); // placeId left out: unchanged
  expect(await read(item.id)).toMatchObject({ place: null, wholeSite: true });
  await edit({ placeId: "" });
  expect(await read(item.id)).toMatchObject({ place: null, wholeSite: false });
  expect(await placeAudits(item.id)).toEqual([{ from: null, to: "site" }, { from: "site", to: roomA.id }, { from: roomA.id, to: "site" }, { from: "site", to: null }]);
});

test("the item page's place picker and Add multiple accept 'anywhere in the site'", async () => {
  const item = (await create({ placeId: roomA.id })).item;
  await mutate(t.db, t.admin, "item.place", { id: item.id, expectedVersion: item.version, placeId: "site" });
  expect(await read(item.id)).toMatchObject({ place: null, wholeSite: true });
  const batch = await mutate<{ items: { id: string }[] }>(t.db, t.admin, "item.batchCreate", {
    labId: labA, kind: "equipment", name: "Probe set", placeId: "site", rows: [{ serial: "P-1" }, { serial: "P-2" }],
  });
  for (const unit of batch.items) expect((await read(unit.id)).wholeSite).toBe(true);
});

test("anything else that is not a place is refused", async () => {
  expect((await failure(create({ placeId: "everywhere" }))).issues[0]?.path).toBe("placeId");
});
