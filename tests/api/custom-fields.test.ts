import { afterAll, beforeAll, expect, test } from "vitest";
import type { Actor } from "@/lib/server/auth";
import { fieldsFor, listCustomFields, type CustomField } from "@/lib/server/custom-fields";
import { AppError } from "@/lib/server/errors";
import { getItemDetail } from "@/lib/server/inventory";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; version: number } };
type Saved = { field: CustomField };
let t: TestDb;
let lab: string;
let tech: Actor;
let group: string;
let category: string;
let projector: string;
let screen: string;

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected the call to be rejected");
}
const option = async (field: string, label: string, parentId?: string) => (await mutate<{ option: { id: string } }>(t.db, t.admin, "ref.create", { field, label, parentId })).option.id;
const define = (payload: Record<string, unknown>, actor: Actor = t.admin) => mutate<Saved>(t.db, actor, "customField.create", payload);
const add = (payload: Record<string, unknown>) => mutate<One>(t.db, tech, "item.create", { labId: lab, kind: "equipment", tracking: "individual", ...payload });

beforeAll(async () => {
  t = await openTestDb("lr3_custom");
  lab = (await addLab(t, "AV Lab")).lab.id;
  tech = await addUser(t, "technician", "Field Tech", [lab]);
  group = await option("product_group", "Test AV equipment");
  category = await option("product_category", "Test display", group);
  projector = await option("product_type", "Test projector", category);
  screen = await option("product_type", "Test screen", category);
});
afterAll(async () => t.close());

test("only an administrator defines fields; a field applies to everything classified under where it is set", async () => {
  expect((await failure(define({ scopeId: projector, label: "Lamp hours", kind: "number" }, tech))).status).toBe(403);
  const lamp = (await define({ scopeId: projector, label: "Lamp hours", kind: "number", required: true })).field;
  const mount = (await define({ scopeId: category, label: "Mounting", kind: "choice", choices: "Ceiling\nTrolley\nWall" })).field;
  const warranty = (await define({ scopeId: group, label: "Warranty ends", kind: "date" })).field;
  expect(lamp).toMatchObject({ scope: "Test AV equipment › Test display › Test projector", scopeLevel: "product_type", kind: "number", required: true });
  expect(mount.choices).toEqual(["Ceiling", "Trolley", "Wall"]);

  expect((await fieldsFor(t.db, projector)).map((field) => field.label)).toEqual(["Warranty ends", "Mounting", "Lamp hours"]);
  expect((await fieldsFor(t.db, screen)).map((field) => field.label)).toEqual(["Warranty ends", "Mounting"]);
  expect(await fieldsFor(t.db, null)).toEqual([]);

  expect((await failure(define({ scopeId: projector, label: "lamp HOURS", kind: "text" }))).issues[0]?.path).toBe("label");
  expect((await failure(define({ scopeId: projector, label: "Colour", kind: "choice", choices: "Only one" }))).issues[0]?.path).toBe("choices");
  expect((await failure(define({ scopeId: lab, label: "X", kind: "text" }))).issues[0]?.path).toBe("scopeId");
  expect((await failure(define({ scopeId: projector, label: "X", kind: "colour" }))).issues[0]?.path).toBe("kind");
  expect(warranty.kind).toBe("date");
});

test("an item's answers are checked, stored, shown, and never lost when they stop applying", async () => {
  const fields = Object.fromEntries((await fieldsFor(t.db, projector)).map((field) => [field.label, field]));
  const lamp = fields["Lamp hours"]!.id;
  const mount = fields["Mounting"]!.id;
  const warranty = fields["Warranty ends"]!.id;

  // a required field must be answered; each kind of answer is checked
  expect((await failure(add({ name: "Epson EB", productTypeId: projector }))).issues[0]).toEqual({ path: `custom.${lamp}`, message: "Enter Lamp hours." });
  const bad = await failure(add({ name: "Epson EB", productTypeId: projector, custom: { [lamp]: "many", [mount]: "Floor", [warranty]: "next year" } }));
  expect(bad.issues.map((issue) => issue.path).sort()).toEqual([`custom.${lamp}`, `custom.${mount}`, `custom.${warranty}`].sort());

  const made = await add({ name: "Epson EB", productTypeId: projector, custom: { [lamp]: "1200", [mount]: "Ceiling", unknown: "ignored" } });
  const detail = async () => getItemDetail(t.db, tech, made.item.id);
  expect((await detail()).custom).toEqual({ [lamp]: "1200", [mount]: "Ceiling" });
  expect((await detail()).customValues.map((entry) => [entry.label, entry.value])).toEqual([["Mounting", "Ceiling"], ["Lamp hours", "1200"]]);
  // an item with no product type has no custom fields and none are demanded
  await add({ name: "Unclassified thing" });

  // an edit that does not send the answers leaves them alone; one that does replaces them
  const version = async () => (await detail()).version;
  await mutate(t.db, tech, "item.update", { id: made.item.id, expectedVersion: await version(), name: "Epson EB-X" });
  expect((await detail()).custom).toEqual({ [lamp]: "1200", [mount]: "Ceiling" });
  await mutate(t.db, tech, "item.update", { id: made.item.id, expectedVersion: await version(), name: "Epson EB-X", custom: { [lamp]: "1350", [mount]: "", [warranty]: "2027-06-30" } });
  expect((await detail()).custom).toEqual({ [lamp]: "1350", [warranty]: "2027-06-30" });
  expect((await failure(mutate(t.db, tech, "item.update", { id: made.item.id, expectedVersion: await version(), name: "Epson EB-X", custom: {} }))).issues[0]?.path).toBe(`custom.${lamp}`);

  // reclassified as a screen: lamp hours no longer applies. It is not shown, and it is not thrown away.
  await mutate(t.db, tech, "item.update", { id: made.item.id, expectedVersion: await version(), name: "Epson EB-X", productTypeId: screen, custom: { [warranty]: "2027-06-30" } });
  expect((await detail()).customValues.map((entry) => entry.label)).toEqual(["Warranty ends"]);
  expect((await detail()).custom).toMatchObject({ [lamp]: "1350" });
  await mutate(t.db, tech, "item.update", { id: made.item.id, expectedVersion: await version(), name: "Epson EB-X", productTypeId: projector });
  expect((await detail()).customValues.map((entry) => [entry.label, entry.value])).toEqual([["Warranty ends", "2027-06-30"], ["Lamp hours", "1350"]]);
});

test("a field can be renamed and archived; its kind is fixed, and an answer in use cannot be taken off its list", async () => {
  const all = await listCustomFields(t.db);
  const mount = all.find((field) => field.label === "Mounting")!;
  const pc = await add({ name: "Wall screen", productTypeId: screen, custom: { [mount.id]: "Wall" } });
  const change = (payload: Record<string, unknown>, from: CustomField = mount) => mutate<Saved>(t.db, t.admin, "customField.update", { id: from.id, expectedVersion: from.version, label: from.label, choices: from.choices, required: from.required, ...payload });
  expect((await failure(change({ choices: ["Ceiling", "Trolley"] }))).issues[0]?.message).toContain("Wall is recorded on items");
  const renamed = (await change({ label: "How it is mounted", choices: ["Ceiling", "Wall", "Floor stand"], kind: "text" })).field;
  expect(renamed).toMatchObject({ label: "How it is mounted", kind: "choice", choices: ["Ceiling", "Wall", "Floor stand"] });
  expect((await failure(change({ label: "Stale" }))).code).toBe("VERSION_CONFLICT");
  expect((await failure(mutate(t.db, tech, "customField.archive", { id: renamed.id, expectedVersion: renamed.version }))).status).toBe(403);

  const archived = (await mutate<Saved>(t.db, t.admin, "customField.archive", { id: renamed.id, expectedVersion: renamed.version })).field;
  expect(archived.archived).toBe(true);
  expect((await fieldsFor(t.db, screen)).map((field) => field.label)).toEqual(["Warranty ends"]);
  expect((await getItemDetail(t.db, tech, pc.item.id)).customValues).toEqual([]);
  expect((await getItemDetail(t.db, tech, pc.item.id)).custom).toEqual({ [mount.id]: "Wall" }); // kept
  const restored = (await mutate<Saved>(t.db, t.admin, "customField.archive", { id: archived.id, expectedVersion: archived.version })).field;
  expect(restored.archived).toBe(false);
  expect((await getItemDetail(t.db, tech, pc.item.id)).customValues.map((entry) => entry.value)).toEqual(["Wall"]);
});
