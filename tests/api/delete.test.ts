import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { deletePlan } from "@/lib/server/delete";
import { storeFile } from "@/lib/server/files";
import { addLab, failure, mutate, openTestDb, type TestDb } from "../helpers/testdb";

// Delete for good, through the normal write path: only on archived things, from the local workspace,
// refused with a reason while something else depends on the thing, and recorded in the audit trail.

type One = { item: { id: string; version: number; tag: string } };
type Deleted = { deleted: { kind: string; id: string; label: string } };
let t: TestDb;
let lab: string;
let other: string;
const opt: Record<string, string> = {};

const make = (name: string, labId = lab, extra: Record<string, unknown> = {}) =>
  mutate<One>(t.db, t.admin, "item.create", { labId, kind: "equipment", name, tracking: "individual", ...extra });
const archived = async (name: string, labId = lab, extra: Record<string, unknown> = {}) => {
  const made = await make(name, labId, extra);
  return (await mutate<One>(t.db, t.admin, "item.archive", { id: made.item.id })).item;
};
const rowsOf = async (table: string, id: string) => Number((await t.owner.query(`select count(*)::int as n from ${table} where id = $1`, [id])).rows[0].n);
const option = async (field: string, label: string, parentId?: string) =>
  (await mutate<{ option: { id: string; version: number } }>(t.db, t.admin, "ref.create", { field, label, parentId })).option;

let filesDir: string;
beforeAll(async () => {
  filesDir = mkdtempSync(path.join(os.tmpdir(), "lr3-delete-files-"));
  process.env.LR3_FILES_DIR = filesDir;
  t = await openTestDb("lr3_delete");
  lab = (await addLab(t, "Delete Site")).lab.id;
  other = (await addLab(t, "Other Site")).lab.id;
  for (const row of (await t.owner.query("select seed_key, id from ref_options where seed_key is not null")).rows) opt[row.seed_key] = row.id;
});
afterAll(async () => {
  await t.close();
  rmSync(filesDir, { recursive: true, force: true });
});

describe("items", () => {
  test("the local workspace deletes an archived item, and one audit entry says so", async () => {
    const made = await make("Unwanted scope");
    await mutate(t.db, t.admin, "issue.create", { itemId: made.item.id, summary: "Dead", issueTypeIds: [opt["issue_types.power_issue"]], affectedQuantity: 1 });
    const item = (await mutate<One>(t.db, t.admin, "item.archive", { id: made.item.id })).item;
    const result = await mutate<Deleted>(t.db, t.admin, "item.delete", { id: item.id, expectedVersion: item.version });
    expect(result.deleted.label).toContain(item.tag);
    expect(await rowsOf("items", item.id)).toBe(0);
    const audit = (await t.owner.query("select detail from audit_events where action = 'item.delete' and entity_id = $1", [item.id])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].detail.removed).toEqual({ issues: 1 });
  });

  test("refuses an item that was restored, and keeps it", async () => {
    const item = await archived("Comes back");
    const restored = (await mutate<One>(t.db, t.admin, "item.restore", { id: item.id })).item;
    const refused = await failure(mutate(t.db, t.admin, "item.delete", { id: item.id, expectedVersion: restored.version }));
    expect(refused.code).toBe("NOT_ARCHIVED");
    expect(await rowsOf("items", item.id)).toBe(1);
  });

  test("refuses a stale page", async () => {
    const item = await archived("Stale target");
    const refused = await failure(mutate(t.db, t.admin, "item.delete", { id: item.id, expectedVersion: item.version - 1 }));
    expect(refused.code).toBe("VERSION_CONFLICT");
    expect(await rowsOf("items", item.id)).toBe(1);
  });

  test("a repeated request returns the first result", async () => {
    const item = await archived("Pressed twice");
    const requestId = randomUUID();
    const first = await mutate<Deleted>(t.db, t.admin, "item.delete", { id: item.id }, requestId);
    const again = await mutate<Deleted>(t.db, t.admin, "item.delete", { id: item.id }, requestId);
    expect(again).toEqual(first);
  });
});

describe("places", () => {
  test("refuses while an archived item is recorded there, then deletes once it is gone", async () => {
    type P = { place: { id: string; version: number } };
    const place = (await mutate<P>(t.db, t.admin, "place.create", { labId: lab, name: "Old store" })).place;
    const item = await archived("Stored kit", lab, { placeId: place.id });
    const shut = (await mutate<P>(t.db, t.admin, "place.archive", { id: place.id, expectedVersion: place.version })).place;
    const refused = await failure(mutate(t.db, t.admin, "place.delete", { id: shut.id, expectedVersion: shut.version }));
    expect(refused.code).toBe("DELETE_REFUSED");
    expect(refused.message).toBe("1 item is recorded as kept here, archived ones included. Move or delete it first.");
    await mutate(t.db, t.admin, "item.delete", { id: item.id });
    await mutate(t.db, t.admin, "place.delete", { id: shut.id });
    expect(await rowsOf("places", shut.id)).toBe(0);
  });
});

describe("places named in an audit", () => {
  test("the plan gives the reason and the delete is refused", async () => {
    type P = { place: { id: string; version: number } };
    const place = (await mutate<P>(t.db, t.admin, "place.create", { labId: lab, name: "Audited store" })).place;
    const shut = (await mutate<P>(t.db, t.admin, "place.archive", { id: place.id, expectedVersion: place.version })).place;
    const audit = (await t.owner.query("insert into audits (lab_id, status, started_by) values ($1, 'finished', $2) returning number", [lab, t.admin.id])).rows[0];
    const first = (await t.owner.query("select id from audits where lab_id = $1 and number = $2", [lab, audit.number])).rows[0].id;
    await t.owner.query("insert into audit_places (audit_id, place_id, done_by) values ($1, $2, $3)", [first, shut.id, t.admin.id]);
    // A later audit naming it too: the lowest number is the one quoted.
    const later = (await t.owner.query("insert into audits (lab_id, status, started_by) values ($1, 'cancelled', $2) returning id", [lab, t.admin.id])).rows[0].id;
    await t.owner.query("insert into audit_lines (audit_id, place_id, scanned_text, result, recorded_by) values ($1, $2, 'X-1', 'unexpected', $3)", [later, shut.id, t.admin.id]);
    const text = `This place is named in audit AU-${String(audit.number).padStart(5, "0")}, so it is kept. It can stay archived.`;
    expect((await deletePlan(t.db, t.admin, "place", shut.id)).refusal).toBe(text);
    const refused = await failure(mutate(t.db, t.admin, "place.delete", { id: shut.id, expectedVersion: shut.version }));
    expect(refused.code).toBe("DELETE_REFUSED");
    expect(refused.message).toBe(text);
    expect(await rowsOf("places", shut.id)).toBe(1);
  });
});

describe("sites", () => {
  test("refuses a site that still has items", async () => {
    const site = (await addLab(t, "Busy Site")).lab.id;
    await archived("Last kit", site);
    await mutate(t.db, t.admin, "lab.archive", { id: site });
    const refused = await failure(mutate(t.db, t.admin, "lab.delete", { id: site }));
    expect(refused.message).toBe("This site still has 1 item, archived ones included. Delete it first.");
  });

  test("refuses a site whose places an audit names, naming the audit, so it does not send the user to delete them", async () => {
    type P = { place: { id: string; version: number } };
    const site = (await addLab(t, "Audited Site")).lab.id;
    const place = (await mutate<P>(t.db, t.admin, "place.create", { labId: site, name: "Audited room" })).place;
    await mutate(t.db, t.admin, "place.archive", { id: place.id, expectedVersion: place.version });
    const audit = (await t.owner.query("insert into audits (lab_id, status, started_by) values ($1, 'finished', $2) returning id, number", [site, t.admin.id])).rows[0];
    await t.owner.query("insert into audit_places (audit_id, place_id, done_by) values ($1, $2, $3)", [audit.id, place.id, t.admin.id]);
    await mutate(t.db, t.admin, "lab.archive", { id: site });
    const text = `This site still has 1 place, archived ones included. A place named in audit AU-${String(audit.number).padStart(5, "0")} is kept, so this site is kept too. It can stay archived.`;
    expect((await deletePlan(t.db, t.admin, "lab", site)).refusal).toBe(text);
    expect((await failure(mutate(t.db, t.admin, "lab.delete", { id: site }))).message).toBe(text);
  });

  test("refuses a site with history of items now elsewhere", async () => {
    const site = (await addLab(t, "Sending Site")).lab.id;
    const moved = await make("Moved kit", site);
    await mutate(t.db, t.admin, "item.transfer", { id: moved.item.id, expectedVersion: moved.item.version, toLabId: other });
    await mutate(t.db, t.admin, "lab.archive", { id: site });
    const refused = await failure(mutate(t.db, t.admin, "lab.delete", { id: site }));
    expect(refused.code).toBe("DELETE_REFUSED");
    expect(refused.message).toMatch(/items that moved to other sites/);
  });

  test("deletes an empty archived site with its weekly inspection", async () => {
    const site = (await addLab(t, "Empty Site")).lab.id;
    await mutate(t.db, t.admin, "inspection.open", { labId: site, weekEnding: "2026-12-11" });
    await mutate(t.db, t.admin, "lab.archive", { id: site });
    const plan = await deletePlan(t.db, t.admin, "lab", site);
    expect(plan).toMatchObject({ refusal: null, removes: [{ what: "weekly inspections", count: 1 }] });
    await mutate(t.db, t.admin, "lab.delete", { id: site });
    expect(await rowsOf("labs", site)).toBe(0);
    expect(Number((await t.owner.query("select count(*)::int as n from inspections where lab_id = $1", [site])).rows[0].n)).toBe(0);
  });
});

describe("reference values", () => {
  test("refuses a built-in value", async () => {
    const id = opt["priority.low"]!;
    const version = Number((await t.owner.query("select version from ref_options where id = $1", [id])).rows[0].version);
    await mutate(t.db, t.admin, "ref.archive", { id, expectedVersion: version });
    const refused = await failure(mutate(t.db, t.admin, "ref.delete", { id }));
    expect(refused.message).toBe("This is one of AssetFlow's built-in values. It can be archived but not deleted.");
  });

  test("refuses a value an item uses, and deletes one nothing uses", async () => {
    const type = await option("product_type", "Delete type", (await option("product_category", "Delete cat", (await option("product_group", "Delete group")).id)).id);
    await make("Typed kit", lab, { productTypeId: type.id });
    await mutate(t.db, t.admin, "ref.archive", { id: type.id });
    const refused = await failure(mutate(t.db, t.admin, "ref.delete", { id: type.id }));
    expect(refused.message).toBe("Used by 1 item. Change it first.");

    const spare = await option("location_type", "Spare kind");
    await mutate(t.db, t.admin, "ref.archive", { id: spare.id });
    await mutate(t.db, t.admin, "ref.delete", { id: spare.id });
    expect(await rowsOf("ref_options", spare.id)).toBe(0);
  });
});

describe("licences and custom fields", () => {
  test("delete once archived, and not before", async () => {
    type L = { licence: { id: string; version: number } };
    const licence = (await mutate<L>(t.db, t.admin, "licence.create", { labId: lab, name: "Old CAD", seats: 2, facets: { lifecycle_status: opt["license.lifecycle_status.active"] ?? opt["lifecycle_status.active"] } })).licence;
    expect((await failure(mutate(t.db, t.admin, "licence.delete", { id: licence.id }))).code).toBe("NOT_ARCHIVED");
    await mutate(t.db, t.admin, "licence.archive", { id: licence.id, expectedVersion: licence.version });
    await mutate(t.db, t.admin, "licence.delete", { id: licence.id });
    expect(await rowsOf("licences", licence.id)).toBe(0);

    type F = { field: { id: string; version: number } };
    const scope = await option("product_type", "Field type", (await option("product_category", "Field cat", (await option("product_group", "Field group")).id)).id);
    const field = (await mutate<F>(t.db, t.admin, "customField.create", { scopeId: scope.id, label: "Old sticker", kind: "text" })).field;
    await mutate(t.db, t.admin, "customField.archive", { id: field.id, expectedVersion: field.version });
    await mutate(t.db, t.admin, "customField.delete", { id: field.id });
    expect(await rowsOf("custom_fields", field.id)).toBe(0);
  });
});

test("the plan lists what goes and changes nothing", async () => {
  const made = await make("Planned scope");
  await mutate(t.db, t.admin, "issue.create", { itemId: made.item.id, summary: "Flicker", issueTypeIds: [opt["issue_types.power_issue"]], affectedQuantity: 1 });
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 3)]);
  const file = await storeFile(t.db, t.admin, { name: "front.png", bytes: png, purpose: "item" });
  await mutate(t.db, t.admin, "item.attachment.add", { itemId: made.item.id, fileId: file.id, kind: "photo" });
  const live = await deletePlan(t.db, t.admin, "item", made.item.id);
  expect(live).toMatchObject({ refusal: "Archive it first. Only archived things can be deleted.", removes: [{ what: "issues", count: 1 }, { what: "photos and documents", count: 1 }] });
  expect(await rowsOf("items", made.item.id)).toBe(1);
});
