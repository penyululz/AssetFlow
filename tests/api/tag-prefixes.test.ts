import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AppError } from "@/lib/server/errors";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; tag: string; version: number } };
type Option = { option: { id: string; version: number; tagPrefix: string | null } };
type Order = { transfer: { id: string; version: number; lines: { id: string }[] } };

let t: TestDb;
const type: Record<string, string> = {};

beforeAll(async () => {
  t = await openTestDb("lr3_tagprefix");
  for (const row of (await t.owner.query("select seed_key, id from ref_options where field = 'product_type'")).rows) type[row.seed_key] = row.id;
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
const make = (labId: string, name: string, productTypeId?: string, extra: Record<string, unknown> = {}) =>
  mutate<One>(t.db, t.admin, "item.create", { labId, kind: "equipment", name, tracking: "individual", productTypeId, ...extra });
const optionOf = async (id: string) => (await t.owner.query("select id, version, tag_prefix as \"tagPrefix\" from ref_options where id = $1", [id])).rows[0] as Option["option"];

describe("tags follow the product type's prefix", () => {
  test("the program starts with prefixes for common types, and none for parts, cables, supplies or software", async () => {
    const prefixes = Object.fromEntries((await t.owner.query("select seed_key, tag_prefix from ref_options where field = 'product_type'")).rows.map((row) => [row.seed_key, row.tag_prefix]));
    expect(prefixes["product_type.computing.desktop_computer"]).toBe("PC");
    expect(prefixes["product_type.computing.laptop"]).toBe("LP");
    expect(prefixes["product_type.peripherals.monitor"]).toBe("MN");
    expect(prefixes["product_type.computer_parts.ssd"]).toBeNull();
    expect(prefixes["product_type.consumable_supplies.toner_cartridge"]).toBeNull();
  });

  test("a desktop is L-PC-001 and a laptop L-LP-001, each counting on by itself; no type keeps the kind letter", async () => {
    const { lab } = await addLab(t, "Prefix Lab");
    expect((await make(lab.id, "Desk PC", type["product_type.computing.desktop_computer"])).item.tag).toBe(`${lab.code}-PC-001`);
    expect((await make(lab.id, "Laptop", type["product_type.computing.laptop"])).item.tag).toBe(`${lab.code}-LP-001`);
    expect((await make(lab.id, "Desk PC 2", type["product_type.computing.desktop_computer"])).item.tag).toBe(`${lab.code}-PC-002`);
    expect((await make(lab.id, "Unknown thing")).item.tag).toBe(`${lab.code}-E-001`);
    // a type without a prefix also keeps the kind letter, in the same sequence
    expect((await make(lab.id, "Spare SSD", type["product_type.computer_parts.ssd"])).item.tag).toBe(`${lab.code}-E-002`);
    // each site counts on its own
    const { lab: other } = await addLab(t, "Second Prefix Lab");
    expect((await make(other.id, "Other PC", type["product_type.computing.desktop_computer"])).item.tag).toBe(`${other.code}-PC-001`);
  });

  test("types that share a prefix share its numbers, and a typed tag is still taken as typed", async () => {
    const { lab } = await addLab(t, "Printer Lab");
    expect((await make(lab.id, "Laser", type["product_type.printing_scanning.laser_printer"])).item.tag).toBe(`${lab.code}-PR-001`);
    expect((await make(lab.id, "Inkjet", type["product_type.printing_scanning.inkjet_printer"])).item.tag).toBe(`${lab.code}-PR-002`);
    expect((await make(lab.id, "Own tag", type["product_type.printing_scanning.laser_printer"], { tag: "OFFICE-PRINTER" })).item.tag).toBe("OFFICE-PRINTER");
    // a number already taken by hand is skipped, never given twice
    await make(lab.id, "Taken by hand", undefined, { tag: `${lab.code}-PR-003` });
    expect((await make(lab.id, "Laser 2", type["product_type.printing_scanning.laser_printer"])).item.tag).toBe(`${lab.code}-PR-004`);
  });

  test("changing a prefix changes only tags given from then on; clearing it goes back to the kind letter", async () => {
    const { lab } = await addLab(t, "Rename Prefix Lab");
    const tabletType = type["product_type.computing.tablet"]!;
    const first = await make(lab.id, "Tablet", tabletType);
    expect(first.item.tag).toBe(`${lab.code}-TAB-001`);
    const before = await optionOf(tabletType);
    const changed = await mutate<Option>(t.db, t.admin, "ref.update", { id: tabletType, expectedVersion: before.version, label: "Tablet", tagPrefix: "tb" });
    expect(changed.option.tagPrefix).toBe("TB");
    expect((await make(lab.id, "Tablet 2", tabletType)).item.tag).toBe(`${lab.code}-TB-001`);
    expect((await t.owner.query("select tag from items where id = $1", [first.item.id])).rows[0].tag).toBe(`${lab.code}-TAB-001`);
    // an update that does not send the prefix keeps it
    const renamed = await mutate<Option>(t.db, t.admin, "ref.update", { id: tabletType, expectedVersion: changed.option.version, label: "Tablet computer" });
    expect(renamed.option.tagPrefix).toBe("TB");
    const cleared = await mutate<Option>(t.db, t.admin, "ref.update", { id: tabletType, expectedVersion: renamed.option.version, label: "Tablet", tagPrefix: "" });
    expect(cleared.option.tagPrefix).toBeNull();
    expect((await make(lab.id, "Tablet 3", tabletType)).item.tag).toMatch(new RegExp(`^${lab.code}-E-\\d{3}$`));
    const audit = await t.owner.query("select detail from audit_events where action = 'ref.update' and entity_id = $1 order by id", [tabletType]);
    expect(audit.rows[0].detail.tagPrefix).toEqual({ from: "TAB", to: "TB" });
  });

  test("an administrator can give a new product type its own prefix", async () => {
    const category = (await t.owner.query("select id from ref_options where seed_key = 'product_category.computing'")).rows[0].id;
    const made = await mutate<Option>(t.db, t.admin, "ref.create", { field: "product_type", label: "Chromebook", parentId: category, tagPrefix: "CB" });
    const { lab } = await addLab(t, "Chromebook Lab");
    expect((await make(lab.id, "Chromebook", made.option.id)).item.tag).toBe(`${lab.code}-CB-001`);
  });

  test("a prefix that is too short, too long, not letters and digits, or on another list is refused; so is a non-administrator", async () => {
    const pcType = type["product_type.computing.desktop_computer"]!;
    const current = await optionOf(pcType);
    for (const bad of ["P", "1PC", "TOOLONG", "P-C", "P C"]) {
      const refused = await failure(mutate(t.db, t.admin, "ref.update", { id: pcType, expectedVersion: current.version, label: "Desktop computer", tagPrefix: bad }));
      expect(refused.issues[0]?.path).toBe("tagPrefix");
    }
    const group = (await t.owner.query("select id from ref_options where field = 'product_group' limit 1")).rows[0].id;
    expect((await failure(mutate(t.db, t.admin, "ref.create", { field: "product_group", label: "Prefixed group", tagPrefix: "GR" }))).issues[0]?.path).toBe("tagPrefix");
    const groupOption = await optionOf(group);
    expect((await failure(mutate(t.db, t.admin, "ref.update", { id: group, expectedVersion: groupOption.version, label: "Renamed", tagPrefix: "GR" }))).issues[0]?.path).toBe("tagPrefix");
    const tech = await addUser(t, "technician", "Prefix Tech");
    expect((await failure(mutate(t.db, tech, "ref.update", { id: pcType, expectedVersion: current.version, label: "Desktop computer", tagPrefix: "DT" }))).status).toBe(403);
    expect((await optionOf(pcType)).tagPrefix).toBe("PC");
    // the database refuses a bad prefix too, whatever writes it
    await expect(t.owner.query("update ref_options set tag_prefix = 'x' where id = $1", [pcType])).rejects.toThrow(/ref_options_tag_prefix_ck/);
  });

  test("units split off by a transfer get a tag with the type's prefix in the receiving site", async () => {
    const { lab: from } = await addLab(t, "Sending Lab");
    const { lab: to } = await addLab(t, "Receiving Lab");
    const monitors = await mutate<One>(t.db, t.admin, "item.create", { labId: from.id, kind: "equipment", name: "Monitors", tracking: "group", quantity: 6, productTypeId: type["product_type.peripherals.monitor"] });
    expect(monitors.item.tag).toBe(`${from.code}-MN-001`);
    const sent = await mutate<Order>(t.db, t.admin, "transfer.dispatch", { fromLabId: from.id, toLabId: to.id, lines: [{ itemId: monitors.item.id, quantity: 2 }] });
    await mutate(t.db, t.admin, "transfer.receive", { id: sent.transfer.id, expectedVersion: sent.transfer.version, lines: [{ lineId: sent.transfer.lines[0]!.id, quantity: 2 }] });
    const received = (await t.owner.query("select tag from items where lab_id = $1 and split_from_item_id = $2", [to.id, monitors.item.id])).rows;
    expect(received.map((row) => row.tag)).toEqual([`${to.code}-MN-001`]);
  });
});

describe("upgrading an existing installation", () => {
  test("the migration fills in the starting prefixes only where a type has none, and keeps an administrator's own", async () => {
    const file = readFileSync(path.join(process.cwd(), "drizzle", "0028_tag_prefixes_and_carry_over.sql"), "utf8");
    const update = file.slice(file.indexOf('UPDATE "ref_options"'));
    await t.owner.query("update ref_options set tag_prefix = null where seed_key = 'product_type.computing.laptop'");
    await t.owner.query("update ref_options set tag_prefix = 'NB' where seed_key = 'product_type.computing.workstation'");
    await t.owner.query(update);
    const after = Object.fromEntries((await t.owner.query("select seed_key, tag_prefix from ref_options where seed_key in ('product_type.computing.laptop', 'product_type.computing.workstation')")).rows.map((row) => [row.seed_key, row.tag_prefix]));
    expect(after).toEqual({ "product_type.computing.laptop": "LP", "product_type.computing.workstation": "NB" });
  });
});
