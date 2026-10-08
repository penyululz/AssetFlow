import { afterAll, beforeAll, expect, test } from "vitest";
import { deriveAvailability } from "@/lib/domain/availability";
import type { Actor } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { listInventory } from "@/lib/server/inventory";
import { listPlaces, type Place } from "@/lib/server/places";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

let t: TestDb;
let labA: string;
let labB: string;
let tech: Actor;
const opt: Record<string, string> = {};
async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected the call to be rejected");
}
const add = (payload: Record<string, unknown>, actor: Actor = tech) => mutate<{ place: Place }>(t.db, actor, "place.create", { labId: labA, ...payload });

beforeAll(async () => {
  t = await openTestDb("lr3_places");
  labA = (await addLab(t, "Electronics")).lab.id;
  labB = (await addLab(t, "Mechanics")).lab.id;
  tech = await addUser(t, "technician", "Place Tech", [labA]);
  for (const row of (await t.owner.query("select seed_key, id from ref_options where seed_key is not null")).rows) opt[row.seed_key] = row.id;
});
afterAll(async () => t.close());

test("places nest inside a lab, names are unique where they sit, and loops and other labs are refused", async () => {
  const store = (await add({ name: "Store room", typeId: opt["location_type.store_room"] })).place;
  const cabinet = (await add({ name: "Cabinet 2", parentId: store.id })).place;
  const room = (await add({ name: "Room 101", typeId: opt["location_type.classroom"] })).place;
  expect(cabinet).toMatchObject({ path: "Store room › Cabinet 2", storage: true, itemCount: 0 });
  expect(room).toMatchObject({ path: "Room 101", storage: false, type: "Classroom" });
  expect((await listPlaces(t.db, tech)).map((place) => place.path)).toEqual(["Room 101", "Store room", "Store room › Cabinet 2"]);

  expect((await failure(add({ name: "store ROOM" }))).issues[0]?.path).toBe("name"); // same name at the same level
  await add({ name: "Cabinet 2", parentId: room.id }); // the same name somewhere else is fine
  expect((await failure(add({ name: "" }))).issues[0]?.path).toBe("name");
  expect((await failure(add({ name: "X", typeId: opt["priority.high"] }))).issues[0]?.path).toBe("typeId");
  const outsider = await addUser(t, "technician", "Place Outsider", [labB]);
  expect((await failure(add({ name: "Nope" }, outsider))).status).toBe(403);
  expect(await listPlaces(t.db, outsider, { labId: labA })).toEqual([]);
  // a place cannot be moved inside something that is inside it
  const loop = await failure(mutate(t.db, tech, "place.update", { id: store.id, expectedVersion: store.version, name: "Store room", typeId: store.typeId, parentId: cabinet.id }));
  expect(loop.issues[0]?.message).toContain("round in a circle");
  const elsewhere = (await mutate<{ place: Place }>(t.db, t.admin, "place.create", { labId: labB, name: "Other lab store" })).place;
  expect((await failure(add({ name: "Wrong parent", parentId: elsewhere.id }))).issues[0]?.path).toBe("parentId");
});

test("an item is recorded as kept in a place; a store room makes it In Storage; moving labs clears the place", async () => {
  const places = await listPlaces(t.db, tech);
  const cabinet = places.find((place) => place.path === "Store room › Cabinet 2")!;
  const room = places.find((place) => place.path === "Room 101")!;
  const item = (await mutate<{ item: { id: string; version: number } }>(t.db, t.admin, "item.create", { labId: labA, kind: "equipment", name: "Spare projector", tracking: "individual" })).item;
  const row = async () => (await listInventory(t.db, tech, { labId: labA })).items.find((entry) => entry.id === item.id)!;
  const version = async () => (await row()).version;
  expect((await row()).place).toBeNull();

  await mutate(t.db, tech, "item.place", { id: item.id, expectedVersion: await version(), placeId: cabinet.id });
  const kept = await row();
  expect(kept.place).toEqual({ id: cabinet.id, path: "Store room › Cabinet 2", storage: true });
  expect(deriveAvailability({ lifecycle: "active", inTransit: false, quantity: 1, activeWork: 0, checkedOut: 0, inStorage: kept.place!.storage, groups: null })).toMatchObject({ key: "in_storage" });
  expect((await listInventory(t.db, tech, { labId: labA, placeId: cabinet.id })).items.map((entry) => entry.id)).toEqual([item.id]);
  expect((await listPlaces(t.db, tech)).find((place) => place.id === cabinet.id)!.itemCount).toBe(1);

  // a place with things in it, or with places inside it, cannot be archived
  const fresh = (await listPlaces(t.db, tech)).find((place) => place.id === cabinet.id)!;
  expect((await failure(mutate(t.db, tech, "place.archive", { id: fresh.id, expectedVersion: fresh.version }))).code).toBe("PLACE_IN_USE");
  const store = (await listPlaces(t.db, tech)).find((place) => place.path === "Store room")!;
  expect((await failure(mutate(t.db, tech, "place.archive", { id: store.id, expectedVersion: store.version }))).code).toBe("PLACE_IN_USE");

  // a place of another lab is refused; a stale screen is refused
  const other = (await listPlaces(t.db, t.admin, { labId: labB }))[0]!;
  expect((await failure(mutate(t.db, tech, "item.place", { id: item.id, expectedVersion: await version(), placeId: other.id }))).issues[0]?.path).toBe("placeId");
  expect((await failure(mutate(t.db, tech, "item.place", { id: item.id, expectedVersion: 1, placeId: room.id }))).code).toBe("VERSION_CONFLICT");

  await mutate(t.db, tech, "item.place", { id: item.id, expectedVersion: await version(), placeId: room.id });
  expect((await row()).place).toMatchObject({ path: "Room 101", storage: false });
  // moved to another lab: it is no longer in a room of the lab it left
  await mutate(t.db, t.admin, "item.transfer", { id: item.id, expectedVersion: await version(), toLabId: labB });
  expect((await t.owner.query("select place_id from items where id = $1", [item.id])).rows[0].place_id).toBeNull();
  // and now the empty cabinet can be archived
  const empty = (await listPlaces(t.db, tech)).find((place) => place.id === cabinet.id)!;
  expect((await mutate<{ place: Place }>(t.db, tech, "place.archive", { id: empty.id, expectedVersion: empty.version })).place.archived).toBe(true);
});
