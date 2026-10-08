import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { seedReferenceData } from "@/lib/db/seed/reference";
import { AppError } from "@/lib/server/errors";
import { getItemDetail, listInventory } from "@/lib/server/inventory";
import { listReference, type RefOption } from "@/lib/server/reference";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; version: number; tag: string } };
type Ref = { option: RefOption };

let t: TestDb;
let lab: string;
let options: RefOption[];
const byKey = (key: string) => options.find((option) => option.seedKey === key)!;

beforeAll(async () => {
  t = await openTestDb("lr3_ref");
  lab = (await addLab(t, "Electronics")).lab.id;
  options = await listReference(t.db, t.admin, {});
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
const count = (field: string) => options.filter((option) => option.field === field).length;
const reseed = () => seedReferenceData(t.owner);

describe("check 1: the required seed is complete and exact", () => {
  test("4 groups, 20 categories, 171 product types, 6 kinds, 4 tracking modes, 11 location types", () => {
    expect([count("product_group"), count("product_category"), count("product_type")]).toEqual([4, 20, 171]);
    expect([count("inventory_kind"), count("tracking_mode"), count("location_type")]).toEqual([6, 4, 11]);
    expect(options.filter((o) => o.field === "product_group").map((o) => o.label)).toEqual(["IT assets", "Non-IT assets", "Parts and supplies", "Software and services"]);
  });

  test("10 licence facets and 70 assessment and work options, with the supplied labels and definitions", () => {
    const facets = ["entitlement_type", "allocation_basis", "commercial_model", "term_type", "billing_frequency", "plan_scope", "acquisition_channel", "program_tags", "license_family", "lifecycle_status"];
    expect(facets.map((facet) => count(`license.${facet}`))).toEqual([7, 12, 6, 4, 8, 7, 8, 7, 6, 6]);
    const fields = ["functional_condition", "required_actions", "physical_condition", "issue_types", "priority", "work_status", "availability", "recommendation"];
    expect(fields.map(count)).toEqual([6, 12, 8, 14, 4, 8, 8, 10]);
    expect(fields.map(count).reduce((a, b) => a + b, 0)).toBe(70);
    expect(byKey("functional_condition.untested")).toMatchObject({ label: "Untested", description: "No functional test has been performed for this assessment." });
    expect(byKey("allocation_basis.concurrent_user_floating").label).toBe("Concurrent user / floating");
    expect(byKey("recommendation.dispose_e_waste").label).toBe("Dispose / E-Waste");
  });

  test("seeding again creates nothing new and keeps an administrator's rename", async () => {
    const laptop = byKey("product_type.computing.laptop");
    const renamed = await mutate<Ref>(t.db, t.admin, "ref.update", { id: laptop.id, expectedVersion: laptop.version, label: "Notebook computer" });
    await reseed();
    await reseed();
    const after = await listReference(t.db, t.admin, {});
    expect(after).toHaveLength(options.length);
    expect(after.find((o) => o.id === laptop.id)).toMatchObject({ label: "Notebook computer", seedKey: "product_type.computing.laptop" });
    await mutate(t.db, t.admin, "ref.update", { id: laptop.id, expectedVersion: renamed.option.version, label: "Laptop" });
  });
});

describe("check 2: the hierarchy means what it says", () => {
  test("Laptop is under IT assets, Computing; IP phone under Communications; scanners under Printing and scanning", () => {
    const parentOf = (key: string) => options.find((o) => o.id === byKey(key).parentId)!;
    expect(parentOf("product_type.computing.laptop").label).toBe("Computing");
    expect(options.find((o) => o.id === parentOf("product_type.computing.laptop").parentId)!.label).toBe("IT assets");
    expect(parentOf("product_type.communications.ip_phone").label).toBe("Communications");
    expect(parentOf("product_type.printing_scanning.document_scanner").label).toBe("Printing and scanning");
    expect(parentOf("product_type.printing_scanning.barcode_scanner").label).toBe("Printing and scanning");
  });

  test("Data center is a location type, and network services are services, not devices", () => {
    expect(byKey("location_type.data_center").field).toBe("location_type");
    expect(options.some((o) => o.field === "product_type" && /data cent/i.test(o.label))).toBe(false);
    const network = byKey("product_category.network_services");
    expect(options.find((o) => o.id === network.parentId)!.label).toBe("Software and services");
    expect(byKey("inventory_kind.service").label).toBe("Service");
  });

  test("an item is classified by its product type, and lists filter by group, category or type", async () => {
    const laptop = byKey("product_type.computing.laptop");
    const phone = byKey("product_type.communications.ip_phone");
    const a = await mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Class Laptop", tracking: "individual", productTypeId: laptop.id });
    await mutate(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Class Phone", tracking: "individual", productTypeId: phone.id });
    await mutate(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Class Unknown", tracking: "individual" });
    expect(await getItemDetail(t.db, t.admin, a.item.id)).toMatchObject({ productTypeId: laptop.id, productType: "Laptop", productCategory: "Computing", productGroup: "IT assets" });
    const names = async (filter: Record<string, string[]>) => (await listInventory(t.db, t.admin, { labId: lab, sort: "name", ...filter })).items.map((row) => row.name);
    expect(await names({ productTypes: [laptop.id] })).toEqual(["Class Laptop"]);
    expect(await names({ productCategories: [byKey("product_category.communications").id] })).toEqual(["Class Phone"]);
    expect(await names({ productGroups: [byKey("product_group.it").id] })).toEqual(["Class Laptop", "Class Phone"]);
    // OR inside one filter, AND between filters
    expect(await names({ productTypes: [laptop.id, phone.id] })).toEqual(["Class Laptop", "Class Phone"]);
    expect(await names({ productTypes: [laptop.id], productCategories: [byKey("product_category.communications").id] })).toEqual([]);
    expect(await names({ productTypes: ["none"] })).toEqual(["Class Unknown"]); // Not recorded
  });
});

describe("check 3: incompatible values are refused", () => {
  test("an item cannot take a category, a licence option or an unknown ID as its product type", async () => {
    const make = (productTypeId: string) => failure(mutate(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Bad Class", tracking: "individual", productTypeId }));
    expect((await make(byKey("product_category.computing").id)).issues[0]?.path).toBe("productTypeId");
    expect((await make(byKey("term_type.subscription").id)).issues[0]?.path).toBe("productTypeId");
    expect((await make("00000000-0000-4000-8000-000000000000")).issues[0]?.path).toBe("productTypeId");
  });

  test("a new option must sit under the right kind of parent", async () => {
    const group = byKey("product_group.it");
    const category = byKey("product_category.computing");
    const type = byKey("product_type.computing.laptop");
    const create = (payload: Record<string, unknown>) => failure(mutate(t.db, t.admin, "ref.create", payload));
    expect((await create({ field: "product_type", label: "Orphan", parentId: group.id })).issues[0]?.path).toBe("parentId");
    expect((await create({ field: "product_category", label: "Nested", parentId: category.id })).issues[0]?.path).toBe("parentId");
    expect((await create({ field: "product_type", label: "No parent" })).issues[0]?.path).toBe("parentId");
    expect((await create({ field: "product_group", label: "Wrong", parentId: type.id })).issues[0]?.path).toBe("parentId");
    expect((await create({ field: "made_up", label: "X" })).issues[0]?.path).toBe("field");
    expect((await create({ field: "product_type", label: " laptop ", parentId: category.id })).code).toBe("DUPLICATE_OPTION");
  });
});

describe("check 15: options can be added, renamed, moved and archived without breaking references", () => {
  test("an administrator adds a product type; a technician cannot", async () => {
    const category = byKey("product_category.lab_test");
    const tech = await addUser(t, "technician", "Ref Tech", [lab]);
    expect((await failure(mutate(t.db, tech, "ref.create", { field: "product_type", label: "Logic analyser", parentId: category.id }))).status).toBe(403);
    const made = await mutate<Ref>(t.db, t.admin, "ref.create", { field: "product_type", label: "Logic analyser", parentId: category.id, description: "Digital signal capture" });
    expect(made.option).toMatchObject({ field: "product_type", seedKey: null, parentId: category.id, archived: false });
    expect((await listReference(t.db, tech, { field: "product_type" })).some((o) => o.id === made.option.id)).toBe(true);
  });

  test("renaming keeps the identity; archiving keeps existing items readable but blocks new selection", async () => {
    const category = byKey("product_category.audiovisual");
    const made = await mutate<Ref>(t.db, t.admin, "ref.create", { field: "product_type", label: "Smart board", parentId: category.id });
    const item = await mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Room 3 Board", tracking: "individual", productTypeId: made.option.id });
    const renamed = await mutate<Ref>(t.db, t.admin, "ref.update", { id: made.option.id, expectedVersion: made.option.version, label: "Interactive whiteboard" });
    expect(renamed.option.id).toBe(made.option.id);
    expect((await getItemDetail(t.db, t.admin, item.item.id)).productType).toBe("Interactive whiteboard");

    const archived = await mutate<Ref>(t.db, t.admin, "ref.archive", { id: made.option.id });
    expect(archived.option.archived).toBe(true);
    expect((await getItemDetail(t.db, t.admin, item.item.id)).productType).toBe("Interactive whiteboard");
    // an unrelated edit of the item is not blocked by its archived classification
    const edited = await mutate<One>(t.db, t.admin, "item.update", { id: item.item.id, expectedVersion: item.item.version, name: "Room 3 Board", location: "Front wall", productTypeId: made.option.id });
    expect((await getItemDetail(t.db, t.admin, edited.item.id)).location).toBe("Front wall");
    // but a new item cannot pick it
    const refused = await failure(mutate(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "New Board", tracking: "individual", productTypeId: made.option.id }));
    expect(refused.issues[0]).toMatchObject({ path: "productTypeId", message: "Interactive whiteboard is archived and cannot be chosen for new records." });
    const usage = (await listReference(t.db, t.admin, { field: "product_type", includeArchived: true })).find((o) => o.id === made.option.id)!;
    expect(usage.usage).toBe(1);
    await mutate(t.db, t.admin, "ref.restore", { id: made.option.id });
  });

  test("a category can be moved to another group; a stale edit is refused", async () => {
    const power = byKey("product_category.power_facilities");
    const it = byKey("product_group.it");
    const moved = await mutate<Ref>(t.db, t.admin, "ref.update", { id: power.id, expectedVersion: power.version, label: power.label, parentId: it.id });
    expect(moved.option.parentId).toBe(it.id);
    expect((await failure(mutate(t.db, t.admin, "ref.update", { id: power.id, expectedVersion: power.version, label: "Stale" }))).code).toBe("VERSION_CONFLICT");
    await mutate(t.db, t.admin, "ref.update", { id: power.id, expectedVersion: moved.option.version, label: power.label, parentId: power.parentId });
  });
});