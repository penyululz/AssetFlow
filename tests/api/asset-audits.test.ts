import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { GET } from "@/app/api/audits/route";
import { activityWhat } from "@/components/home/HomeScreen";
import { historyLine } from "@/components/assets/ItemDetailScreen";
import {
  finishPreview, getAudit, getAuditRoom, getAuditSummary, listAudits,
  type AuditDetail, type AuditLine, type AuditRoom, type AuditSummaryView,
} from "@/lib/server/inspections/asset-audits";
import { homeSummary } from "@/lib/server/home";
import { getItemDetail } from "@/lib/server/assets/inventory";
import { isRetryable } from "@/lib/server/mutations";
import type { Place } from "@/lib/server/sites/places";
import { addLab, failure, mutate, openTestDb, type TestDb } from "../helpers/testdb";

vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "localhost:3000" }) }));

// Room-by-room audits: starting one, the rooms and what is expected in them, recording scans,
// and finishing or cancelling (missing lines, last verified, the summary).

type One = { item: { id: string; tag: string; version: number } };
type Recorded = { line?: AuditLine; already?: { placeName: string; placeId: string }; formerTag?: string | null };

let t: TestDb;
let lab: string;
let labName: string;
let otherLab: string;
let lab3: string;
let lab4: string;
let audit: AuditDetail;
let lab101: Place;
let store: Place;
let cabinet2: Place;
let shelf: Place;

const place = async (labId: string, name: string, parentId: string | null = null) =>
  (await mutate<{ place: Place }>(t.db, t.admin, "place.create", { labId, name, parentId })).place;
const make = (labId: string, name: string, extra: Record<string, unknown> = {}) =>
  mutate<One>(t.db, t.admin, "item.create", { labId, kind: "equipment", name, tracking: "individual", ...extra });
const record = (placeId: string, code: string, auditId = audit.id) => mutate<Recorded>(t.db, t.admin, "audit.record", { auditId, placeId, code });
const room = (placeId: string, auditId = audit.id): Promise<AuditRoom> => t.db.transaction((tx) => getAuditRoom(tx, t.admin, auditId, placeId));
const detail = (auditId = audit.id): Promise<AuditDetail> => t.db.transaction((tx) => getAudit(tx, t.admin, auditId));
const linesFor = async (itemId: string) => (await t.owner.query("select place_id, result from audit_lines where item_id = $1", [itemId])).rows;
const version = async (itemId: string) => Number((await t.owner.query("select version from items where id = $1", [itemId])).rows[0].version);

beforeAll(async () => {
  t = await openTestDb("lr3_asset_audits");
  const created = (await addLab(t, "Electronics")).lab;
  lab = created.id;
  labName = created.name;
  otherLab = (await addLab(t, "Mechanics")).lab.id;
  lab3 = (await addLab(t, "Chemistry")).lab.id;
  lab4 = (await addLab(t, "Biology")).lab.id;
  lab101 = await place(lab, "Lab 101");
  store = await place(lab, "Store room");
  cabinet2 = await place(lab, "Cabinet 2", store.id);
  shelf = await place(lab, "Shelf A", cabinet2.id);
  audit = (await mutate<{ audit: AuditDetail }>(t.db, t.admin, "audit.start", { labId: lab, note: "Year-end check" })).audit;
  (globalThis as { __lr3Db?: unknown }).__lr3Db = t.db;
});
afterAll(async () => {
  delete (globalThis as { __lr3Db?: unknown }).__lr3Db;
  await t.close();
});

describe("starting an audit", () => {
  test("start gives an AU- ref, and a second open audit for the site is refused", async () => {
    expect(audit.ref).toMatch(/^AU-\d{5}$/);
    expect(audit).toMatchObject({ status: "open", labId: lab, note: "Year-end check" });
    const refused = await failure(mutate(t.db, t.admin, "audit.start", { labId: lab }));
    expect(refused.message).toBe(`${labName} already has an open audit, ${audit.ref}.`);
    const events = (await t.owner.query("select action from audit_events where entity = 'audit' and entity_id = $1", [audit.id])).rows;
    expect(events.map((row) => row.action)).toContain("audit.start");
    expect((await listAudits(t.db, t.admin, { labId: lab })).map((entry) => entry.ref)).toEqual([audit.ref]);
  });

  test("a note over 500 characters is refused under the field, not cut", async () => {
    const site = (await addLab(t, "Drawing")).lab.id;
    const refused = await failure(mutate(t.db, t.admin, "audit.start", { labId: site, note: "x".repeat(501) }));
    expect(refused.issues).toEqual([{ path: "note", message: "Use 500 characters or fewer." }]);
    expect(await listAudits(t.db, t.admin, { labId: site })).toEqual([]);
    // 500 is kept whole.
    const kept = await mutate<{ audit: AuditDetail }>(t.db, t.admin, "audit.start", { labId: site, note: "y".repeat(500) });
    expect(kept.audit.note).toHaveLength(500);
  });
});

describe("rooms", () => {
  test("the rooms are the top-level places, and a cabinet's items appear in its room under the cabinet path", async () => {
    const meter = await make(lab, "Multimeter", { placeId: cabinet2.id });
    const probe = await make(lab, "Probe set", { placeId: shelf.id });
    const scope = await make(lab, "Oscilloscope", { placeId: store.id });
    const view = await detail();
    expect(view.rooms.map((entry) => entry.name)).toEqual(["Lab 101", "Store room"]);
    const storeRoom = view.rooms.find((entry) => entry.placeId === store.id)!;
    expect(storeRoom).toMatchObject({ done: false, missing: null, recorded: 0 });
    expect(storeRoom.expected).toBeGreaterThanOrEqual(3);

    const inside = await room(store.id);
    expect(inside.groups.map((group) => group.path)).toEqual(["Store room", "Store room › Cabinet 2", "Store room › Cabinet 2 › Shelf A"]);
    expect(inside.groups[0]!.items.map((item) => item.itemId)).toContain(scope.item.id);
    expect(inside.groups[1]!.items.map((item) => item.itemId)).toEqual([meter.item.id]);
    expect(inside.groups[2]!.items[0]).toMatchObject({ itemId: probe.item.id, state: "not_found", note: null });
  });
});

describe("recording", () => {
  test("scanning an expected item gives found", async () => {
    const pc = await make(lab, "Desktop", { placeId: lab101.id });
    const out = await record(lab101.id, `${pc.item.tag.toLowerCase()}\r\n`);
    expect(out.line).toMatchObject({ result: "found", itemId: pc.item.id, tag: pc.item.tag, note: null });
    expect((await room(lab101.id)).groups[0]!.items.find((item) => item.itemId === pc.item.id)?.state).toBe("found");
    const events = (await t.owner.query("select detail from audit_events where action = 'audit.record' and entity_id = $1", [audit.id])).rows;
    expect(events.at(-1)!.detail).toMatchObject({ itemId: pc.item.id, result: "found" });
  });

  test("an item from another room is in the wrong place, and Move it here moves it", async () => {
    const printer = await make(lab, "Printer", { placeId: store.id });
    const out = await record(lab101.id, printer.item.tag);
    expect(out.line).toMatchObject({ result: "wrong_place", itemPlace: "Store room" });
    expect((await room(store.id)).groups[0]!.items.find((item) => item.itemId === printer.item.id)).toMatchObject({ state: "elsewhere", note: "Lab 101" });

    const moved = await mutate<{ line: AuditLine }>(t.db, t.admin, "audit.move", { auditId: audit.id, lineId: out.line!.id, version: await version(printer.item.id) });
    expect(moved.line).toMatchObject({ result: "moved" });
    expect((await t.owner.query("select place_id from items where id = $1", [printer.item.id])).rows[0].place_id).toBe(lab101.id);
    const history = (await t.owner.query("select detail from audit_events where action = 'item.place' and entity_id = $1 order by id", [printer.item.id])).rows;
    expect(history.at(-1)!.detail).toEqual({ from: store.id, to: lab101.id });
    expect((await room(store.id)).groups[0]!.items.map((item) => item.itemId)).not.toContain(printer.item.id);
    expect((await room(lab101.id)).groups[0]!.items.find((item) => item.itemId === printer.item.id)?.state).toBe("found");
    // A move is only for a line in the wrong place.
    expect((await failure(mutate(t.db, t.admin, "audit.move", { auditId: audit.id, lineId: out.line!.id, version: await version(printer.item.id) }))).code).toBe("NOT_WRONG_PLACE");
  });

  test("an item in Cabinet 2 scanned elsewhere in its own room is found", async () => {
    const drill = await make(lab, "Drill", { placeId: cabinet2.id });
    expect((await record(store.id, drill.item.tag)).line?.result).toBe("found");
  });

  test("another site's item gives other_site", async () => {
    const far = await make(otherLab, "Lathe");
    expect((await record(lab101.id, far.item.tag)).line).toMatchObject({ result: "other_site", itemLab: "Mechanics" });
  });

  test("an unknown code is unexpected, and the same text in another case is already recorded", async () => {
    const out = await record(lab101.id, " Unknown-XYZ\t");
    expect(out.line).toMatchObject({ result: "unexpected", itemId: null, scannedText: "Unknown-XYZ" });
    const again = await record(store.id, "unknown-xyz");
    expect(again.already).toMatchObject({ placeName: "Lab 101" });
    expect((await t.owner.query("select count(*)::int as n from audit_lines where audit_id = $1 and lower(scanned_text) = 'unknown-xyz'", [audit.id])).rows[0].n).toBe(1);
  });

  test("a former tag records the current item, not unexpected", async () => {
    const old = await make(lab, "Projector", { tag: "OLD-PRJ-1", placeId: lab101.id });
    await mutate(t.db, t.admin, "item.update", { id: old.item.id, expectedVersion: old.item.version, name: "Projector", tag: "NEW-PRJ-1" });
    const out = await record(lab101.id, "old-prj-1");
    expect(out.line).toMatchObject({ result: "found", itemId: old.item.id, tag: "NEW-PRJ-1", scannedText: "old-prj-1" });
    expect(out.formerTag).toBe("old-prj-1");
  });

  test("a second scan in another room says already recorded, naming the first room, and writes nothing", async () => {
    const lamp = await make(lab, "Lamp", { placeId: lab101.id });
    await record(lab101.id, lamp.item.tag);
    const auditVersion = async () => Number((await t.owner.query("select version from audits where id = $1", [audit.id])).rows[0].version);
    const before = await auditVersion();
    const again = await record(store.id, lamp.item.tag);
    expect(again.already).toMatchObject({ placeName: "Lab 101", placeId: lab101.id });
    expect(again.line).toBeUndefined();
    expect(await linesFor(lamp.item.id)).toEqual([{ place_id: lab101.id, result: "found" }]);
    expect(await auditVersion()).toBe(before);
  });

  test("two scans of one item at once write one line, and both calls resolve", async () => {
    const fan = await make(lab, "Fan", { placeId: lab101.id });
    const both = await Promise.all([record(lab101.id, fan.item.tag), record(lab101.id, fan.item.tag)]);
    expect(both.filter((out) => out.line).length).toBe(1);
    expect(both.filter((out) => out.already).length).toBe(1);
    expect((await linesFor(fan.item.id)).length).toBe(1);
  });

  test("a clash on either audit line index is run again", () => {
    expect(isRetryable({ code: "23505", constraint: "audit_lines_item_uq" }, 0)).toBe(true);
    expect(isRetryable({ code: "23505", constraint: "audit_lines_unexpected_uq" }, 0)).toBe(true);
    expect(isRetryable({ code: "23505", constraint: "audit_lines_item_uq" }, 5)).toBe(false);
  });

  test("a lost item scanned is found, with its status named", async () => {
    const gone = await make(lab, "Tablet", { placeId: store.id });
    await t.owner.query("update items set lifecycle = 'lost' where id = $1", [gone.item.id]);
    expect((await record(lab101.id, gone.item.tag)).line).toMatchObject({ result: "found", note: "Found — recorded as lost" });
  });

  test("a fitted part scanned is found, fitted in its parent", async () => {
    const pc = await make(lab, "Workstation", { placeId: store.id });
    const card = await make(lab, "Graphics card");
    await mutate(t.db, t.admin, "item.attach", { id: card.item.id, expectedVersion: card.item.version, parentId: pc.item.id });
    expect((await record(lab101.id, card.item.tag)).line).toMatchObject({ result: "found", note: `fitted in ${pc.item.tag}` });
    // A fitted part is not listed in its parent's room on its own.
    expect((await room(store.id)).groups.flatMap((group) => group.items).map((item) => item.itemId)).not.toContain(card.item.id);
  });

  test("a checked-out item shows as checked out", async () => {
    const camera = await make(lab, "Camera", { placeId: store.id });
    await mutate(t.db, t.admin, "checkout.create", { itemId: camera.item.id, quantity: 1, recipientKind: "person", recipientName: "Ms Tan" });
    expect((await room(store.id)).groups[0]!.items.find((item) => item.itemId === camera.item.id)).toMatchObject({ state: "checked_out", note: "Checked out to Ms Tan" });
  });

  test("a group of 5 is counted: 3 is kept, 6 is refused", async () => {
    const chairs = await make(lab, "Chair", { tracking: "group", quantity: 5, placeId: lab101.id });
    const out = await record(lab101.id, chairs.item.tag);
    expect(out.line).toMatchObject({ result: "found", quantity: 5, expectedQuantity: 5, note: "found 5 of 5" });
    const counted = await mutate<{ line: AuditLine }>(t.db, t.admin, "audit.count", { auditId: audit.id, lineId: out.line!.id, quantity: 3 });
    expect(counted.line).toMatchObject({ quantity: 3, note: "found 3 of 5" });
    expect((await failure(mutate(t.db, t.admin, "audit.count", { auditId: audit.id, lineId: out.line!.id, quantity: 6 }))).issues[0]?.path).toBe("quantity");
    expect((await t.owner.query("select quantity from audit_lines where id = $1", [out.line!.id])).rows[0].quantity).toBe(3);
  });

  test("a group counted 0 is missing in the room view, on its expected row and on its line", async () => {
    const boxes = await make(lab, "Storage box", { tracking: "group", quantity: 4, placeId: lab101.id });
    const out = await record(lab101.id, boxes.item.tag);
    const counted = await mutate<{ line: AuditLine }>(t.db, t.admin, "audit.count", { auditId: audit.id, lineId: out.line!.id, quantity: 0 });
    expect(counted.line).toMatchObject({ result: "found", quantity: 0, expectedQuantity: 4, note: "Missing 4 of 4" });
    const view = await room(lab101.id);
    expect(view.groups.flatMap((group) => group.items).find((item) => item.itemId === boxes.item.id)).toMatchObject({ state: "missing", note: "Missing 4 of 4" });
    expect(view.lines.find((line) => line.id === out.line!.id)).toMatchObject({ quantity: 0, note: "Missing 4 of 4" });
    // Counted again above 0, it is found again.
    await mutate(t.db, t.admin, "audit.count", { auditId: audit.id, lineId: out.line!.id, quantity: 2 });
    expect((await room(lab101.id)).groups.flatMap((group) => group.items).find((item) => item.itemId === boxes.item.id)).toMatchObject({ state: "found", note: "found 2 of 4" });
  });
});

describe("rooms done and reopened", () => {
  test("a done room lists unrecorded items as missing, and reopening clears it", async () => {
    const empty = await place(lab3, "Prep room");
    const kit = await make(lab3, "Burette", { placeId: empty.id });
    const started = (await mutate<{ audit: AuditDetail }>(t.db, t.admin, "audit.start", { labId: lab3 })).audit;
    const done = await mutate<{ room: AuditRoom }>(t.db, t.admin, "audit.room.done", { auditId: started.id, placeId: empty.id });
    expect(done.room.done).toBe(true);
    expect(done.room.groups[0]!.items[0]).toMatchObject({ itemId: kit.item.id, state: "missing" });
    expect((await detail(started.id)).rooms[0]).toMatchObject({ done: true, expected: 1, missing: 1 });

    const reopened = await mutate<{ room: AuditRoom }>(t.db, t.admin, "audit.room.reopen", { auditId: started.id, placeId: empty.id });
    expect(reopened.room.done).toBe(false);
    expect(reopened.room.groups[0]!.items[0]).toMatchObject({ state: "not_found" });
    expect((await detail(started.id)).rooms[0]).toMatchObject({ done: false, missing: null });
    // Done again after reopening: the same row is used, no delete is needed.
    await mutate(t.db, t.admin, "audit.room.done", { auditId: started.id, placeId: empty.id });
    expect((await detail(started.id)).rooms[0]).toMatchObject({ done: true });
    const actions = (await t.owner.query("select action from audit_events where entity = 'audit' and entity_id = $1 order by id", [started.id])).rows.map((row) => row.action);
    expect(actions).toEqual(["audit.start", "audit.room.done", "audit.room.reopen", "audit.room.done"]);
  });

  test("a nested place is not a room", async () => {
    expect((await failure(record(cabinet2.id, "anything"))).issues[0]?.path).toBe("placeId");
    expect((await failure(mutate(t.db, t.admin, "audit.room.done", { auditId: audit.id, placeId: cabinet2.id }))).issues[0]?.path).toBe("placeId");
  });
});

describe("a closed audit", () => {
  test("actions on a cancelled audit are refused", async () => {
    const hall = await place(lab4, "Hall");
    const thing = await make(lab4, "Bench", { placeId: hall.id });
    const started = (await mutate<{ audit: AuditDetail }>(t.db, t.admin, "audit.start", { labId: lab4 })).audit;
    const line = (await record(hall.id, thing.item.tag, started.id)).line!;
    await t.owner.query("update audits set status = 'cancelled', cancel_reason = 'Wrong week' where id = $1", [started.id]);
    const cancelled = "This audit was cancelled.";
    expect((await failure(record(hall.id, thing.item.tag, started.id))).message).toBe(cancelled);
    expect((await failure(mutate(t.db, t.admin, "audit.count", { auditId: started.id, lineId: line.id, quantity: 0 }))).message).toBe(cancelled);
    expect((await failure(mutate(t.db, t.admin, "audit.room.done", { auditId: started.id, placeId: hall.id }))).message).toBe(cancelled);
    expect((await failure(mutate(t.db, t.admin, "audit.room.reopen", { auditId: started.id, placeId: hall.id }))).message).toBe(cancelled);
    expect((await failure(mutate(t.db, t.admin, "audit.move", { auditId: started.id, lineId: line.id, version: 1 }))).message).toBe(cancelled);
    await t.owner.query("update audits set status = 'finished', cancel_reason = null where id = $1", [started.id]);
    expect((await failure(record(hall.id, thing.item.tag, started.id))).message).toBe("This audit is finished.");
    // With the audit closed, the site can start a new one.
    expect((await mutate<{ audit: AuditDetail }>(t.db, t.admin, "audit.start", { labId: lab4 })).audit.status).toBe("open");
  });
});

const summaryOf = (auditId: string): Promise<AuditSummaryView> => t.db.transaction((tx) => getAuditSummary(tx, t.admin, auditId));
const auditVersionOf = async (auditId: string) => Number((await t.owner.query("select version from audits where id = $1", [auditId])).rows[0].version);
const verifiedBy = async (itemId: string) => (await t.owner.query("select last_verified_audit_id as id from items where id = $1", [itemId])).rows[0].id as string | null;
const tagsOf = (entries: { tag: string | null }[]) => entries.map((entry) => entry.tag);

describe("finishing an audit", () => {
  let site: string;
  let roomA: Place;
  let roomB: Place;
  let roomC: Place;
  let started: AuditDetail;
  const items: Record<string, One["item"]> = {};

  beforeAll(async () => {
    site = (await addLab(t, "Physics")).lab.id;
    roomA = await place(site, "Lab A");
    roomB = await place(site, "Lab B");
    roomC = await place(site, "Lab C");
    const cupboard = await place(site, "Cupboard", roomA.id);
    for (const [key, name, extra] of [
      ["found", "Bench meter", { placeId: roomA.id }],
      ["unfound", "Signal generator", { placeId: cupboard.id }],
      ["notChecked", "Power supply", { placeId: roomB.id }],
      ["wrongPlace", "Soldering station", { placeId: roomB.id }],
      ["elsewhere", "Scope probe kit", { placeId: roomA.id }],
      ["group", "Stool", { placeId: roomA.id, tracking: "group", quantity: 5 }],
      ["none", "Clamp", { placeId: roomA.id, tracking: "group", quantity: 2 }],
      ["lost", "Laptop", { placeId: roomA.id }],
      ["out", "Camera", { placeId: roomA.id }],
      ["part", "Network card", {}],
    ] as const) items[key] = (await make(site, name, extra)).item;
    items.far = (await make(otherLab, "Bandsaw")).item;
    await mutate(t.db, t.admin, "item.attach", { id: items.part!.id, expectedVersion: items.part!.version, parentId: items.found!.id });
    await mutate(t.db, t.admin, "checkout.create", { itemId: items.out!.id, quantity: 1, recipientKind: "person", recipientName: "Mr Lim" });
    await t.owner.query("update items set lifecycle = 'lost' where id = $1", [items.lost!.id]);

    started = (await mutate<{ audit: AuditDetail }>(t.db, t.admin, "audit.start", { labId: site })).audit;
    const rec = (placeId: string, key: string) => record(placeId, items[key]!.tag, started.id);
    await rec(roomA.id, "found");
    expect((await rec(roomA.id, "wrongPlace")).line?.result).toBe("wrong_place");
    expect((await rec(roomB.id, "elsewhere")).line?.result).toBe("wrong_place");
    const stools = (await rec(roomA.id, "group")).line!;
    await mutate(t.db, t.admin, "audit.count", { auditId: started.id, lineId: stools.id, quantity: 3 });
    const clamps = (await rec(roomA.id, "none")).line!;
    await mutate(t.db, t.admin, "audit.count", { auditId: started.id, lineId: clamps.id, quantity: 0 });
    expect((await rec(roomA.id, "lost")).line?.result).toBe("found");
    expect((await rec(roomA.id, "far")).line?.result).toBe("other_site");
    await mutate(t.db, t.admin, "audit.room.done", { auditId: started.id, placeId: roomA.id });
  });

  test("the finish preview names the rooms not checked", async () => {
    expect(await t.db.transaction((tx) => finishPreview(tx, t.admin, started.id))).toEqual({ notChecked: ["Lab B", "Lab C"] });
    const response = await GET(new Request(`http://localhost:3000/api/audits?id=${started.id}&view=finish-preview`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ preview: { notChecked: ["Lab B", "Lab C"] } });
  });

  test("finishing needs the audit's current version", async () => {
    const refused = await failure(mutate(t.db, t.admin, "audit.finish", { auditId: started.id, version: (await auditVersionOf(started.id)) - 1 }));
    expect(refused.code).toBe("VERSION_CONFLICT");
  });

  test("the done room's unfound item becomes a missing line; the room not checked gets none and is not verified", async () => {
    const finished = await mutate<{ audit: AuditDetail }>(t.db, t.admin, "audit.finish", { auditId: started.id, version: await auditVersionOf(started.id) });
    expect(finished.audit).toMatchObject({ status: "finished", finishedBy: expect.any(String), finishedAt: expect.any(String) });

    expect(await linesFor(items.unfound!.id)).toEqual([{ place_id: roomA.id, result: "missing" }]);
    expect(await linesFor(items.notChecked!.id)).toEqual([]);
    // Checked out counts as accounted for; the item found in Lab B is not missing in Lab A.
    expect(await linesFor(items.out!.id)).toEqual([]);
    expect(await linesFor(items.elsewhere!.id)).toEqual([{ place_id: roomB.id, result: "wrong_place" }]);
    // A counted group keeps its one line: no second, missing line.
    expect(await linesFor(items.group!.id)).toEqual([{ place_id: roomA.id, result: "found" }]);
    const stored = (await t.owner.query("select place_id, done_at is not null as done, done_by, missing from audit_places where audit_id = $1", [started.id])).rows;
    // Missing in Lab A: the signal generator, 2 stools and 2 clamps. The rooms not checked get a row, not done.
    expect(stored).toEqual(
      expect.arrayContaining([
        { place_id: roomA.id, done: true, done_by: t.admin.id, missing: 3 },
        { place_id: roomB.id, done: false, done_by: null, missing: null },
        { place_id: roomC.id, done: false, done_by: null, missing: null },
      ]),
    );
    expect(stored).toHaveLength(3);

    for (const key of ["found", "part", "wrongPlace", "elsewhere", "group", "lost"]) expect(await verifiedBy(items[key]!.id), key).toBe(started.id);
    for (const key of ["unfound", "notChecked", "none", "out", "far"]) expect(await verifiedBy(items[key]!.id), key).toBeNull();
    const dates = (await t.owner.query(
      "select distinct to_char(i.last_verified_at, 'YYYY-MM-DD') as d, to_char(a.finished_at at time zone lr_time_zone(), 'YYYY-MM-DD') as f from items i join audits a on a.id = i.last_verified_audit_id where a.id = $1",
      [started.id],
    )).rows;
    expect(dates).toHaveLength(1);
    expect(dates[0].d).toBe(dates[0].f);

    const verified = (await t.owner.query("select entity_id, detail from audit_events where action = 'item.verified' and detail->>'auditId' = $1", [started.id])).rows;
    expect(verified).toHaveLength(6);
    expect(verified[0].detail).toEqual({ auditId: started.id, ref: started.ref });
    const actions = (await t.owner.query("select action from audit_events where entity = 'audit' and entity_id = $1 order by id", [started.id])).rows.map((row) => row.action);
    expect(actions.at(-1)).toBe("audit.finish");

    // Finished: nothing more is recorded, and it cannot be finished or cancelled again.
    expect((await failure(record(roomB.id, items.notChecked!.tag, started.id))).message).toBe("This audit is finished.");
    const again = await failure(mutate(t.db, t.admin, "audit.finish", { auditId: started.id, version: await auditVersionOf(started.id) }));
    expect(again).toMatchObject({ code: "AUDIT_CLOSED", message: "This audit is finished." });
    expect((await failure(mutate(t.db, t.admin, "audit.cancel", { auditId: started.id, version: await auditVersionOf(started.id), reason: "Late" }))).message).toBe("This audit is finished.");
  });

  test("the summary counts each result and lists each room, with the room not checked as Not checked", async () => {
    const summary = await summaryOf(started.id);
    expect(summary.counts).toEqual({ found: 2, moved: 0, wrongPlace: 2, otherSite: 1, unexpected: 0, missing: 3, notActive: 1, roomsNotChecked: 2 });
    // The list and the audit count the same way as the summary.
    const { roomsNotChecked: _rooms, ...lineCounts } = summary.counts;
    expect((await listAudits(t.db, t.admin, { labId: site }))[0]!.counts).toMatchObject(lineCounts);
    expect((await detail(started.id)).counts).toMatchObject(lineCounts);
    expect(summary).toMatchObject({ ref: started.ref, labName: "Physics", status: "finished" });
    const [a, b, c] = summary.rooms;
    expect(a).toMatchObject({ placeId: roomA.id, name: "Lab A", done: true });
    // The clamps were counted 0: missing only, never found.
    expect(tagsOf(a!.lists.found).sort()).toEqual([items.found!.tag, items.group!.tag].sort());
    expect(a!.lists.found.find((entry) => entry.tag === items.group!.tag)).toMatchObject({ label: "Found", note: "found 3 of 5" });
    expect(a!.lists.notActive).toEqual([expect.objectContaining({ tag: items.lost!.tag, label: "Found", note: "Found — recorded as lost" })]);
    expect(a!.lists.wrongPlace).toEqual([expect.objectContaining({ tag: items.wrongPlace!.tag, label: "In the wrong place", itemPlace: "Lab B" })]);
    expect(a!.lists.otherSite).toEqual([expect.objectContaining({ tag: items.far!.tag, label: "From another site", itemLab: "Mechanics" })]);
    const byTag = (entries: { tag: string | null; label: string; note: string | null }[]) =>
      entries.map(({ tag, label, note }) => ({ tag, label, note })).sort((x, y) => String(x.tag).localeCompare(String(y.tag)));
    expect(byTag(a!.lists.missing)).toEqual(
      byTag([
        { tag: items.group!.tag, label: "Missing", note: "Missing 2 of 5" },
        { tag: items.none!.tag, label: "Missing", note: "Missing 2 of 2" },
        { tag: items.unfound!.tag, label: "Missing", note: null },
      ]),
    );
    expect(a!.lists.missing.find((entry) => entry.tag === items.unfound!.tag)?.name).toBe("Signal generator");
    expect(a!.lists.notChecked).toEqual([]);
    expect(b).toMatchObject({ placeId: roomB.id, name: "Lab B", done: false });
    expect(b!.lists.wrongPlace.map((entry) => entry.tag)).toEqual([items.elsewhere!.tag]);
    // Only the unrecorded item: the soldering station was recorded in Lab A.
    expect(b!.lists.notChecked).toEqual([expect.objectContaining({ tag: items.notChecked!.tag, label: "Not checked" })]);
    expect(b!.lists.missing).toEqual([]);
    expect(c).toMatchObject({ placeId: roomC.id, name: "Lab C", done: false, lists: expect.objectContaining({ notChecked: [] }) });

    const response = await GET(new Request(`http://localhost:3000/api/audits?id=${started.id}&view=summary`));
    expect(response.status).toBe(200);
    expect((await response.json()).summary.counts).toEqual(summary.counts);
  });

  test("after finishing, a new top-level place and an archived room not checked leave the rooms as they were", async () => {
    const before = await summaryOf(started.id);
    const beforeDetail = await detail(started.id);
    await place(site, "Annex");
    await mutate(t.db, t.admin, "place.archive", { id: roomC.id, expectedVersion: roomC.version });
    const after = await summaryOf(started.id);
    expect(after).toEqual(before);
    expect(after.rooms.map((room) => room.name)).toEqual(["Lab A", "Lab B", "Lab C"]);
    expect(after.counts.roomsNotChecked).toBe(2);
    expect((await detail(started.id)).rooms).toEqual(beforeDetail.rooms);
    expect(await t.db.transaction((tx) => finishPreview(tx, t.admin, started.id))).toEqual({ notChecked: ["Lab B", "Lab C"] });
  });

  test("after finishing, moving a missing item does not change the summary", async () => {
    const before = await summaryOf(started.id);
    await mutate(t.db, t.admin, "item.place", { id: items.unfound!.id, expectedVersion: await version(items.unfound!.id), placeId: roomB.id });
    expect(await summaryOf(started.id)).toEqual(before);
  });

  test("the item history says it was verified in the audit", async () => {
    const item = await getItemDetail(t.db, t.admin, items.found!.id);
    const entry = item.history.find((event) => event.action === "item.verified")!;
    expect(historyLine(entry, item.attachments).text).toBe(`Verified in audit ${started.ref}.`);
    expect(historyLine({ ...entry, detail: {} }, item.attachments).text).toBe("Verified in an audit.");
    expect(started.ref).toMatch(/^AU-\d{5}$/);
  });
});

describe("cancelling an audit", () => {
  test("cancel needs a reason, and sets nothing on items", async () => {
    const site = (await addLab(t, "Geography")).lab.id;
    const hall = await place(site, "Map room");
    const globe = (await make(site, "Globe", { placeId: hall.id })).item;
    const atlases = (await make(site, "Atlas", { placeId: hall.id, tracking: "group", quantity: 3 })).item;
    await make(site, "Compass", { placeId: hall.id });
    const started = (await mutate<{ audit: AuditDetail }>(t.db, t.admin, "audit.start", { labId: site })).audit;
    await record(hall.id, globe.tag, started.id);
    const counted = (await record(hall.id, atlases.tag, started.id)).line!;
    await mutate(t.db, t.admin, "audit.count", { auditId: started.id, lineId: counted.id, quantity: 1 });
    await mutate(t.db, t.admin, "audit.room.done", { auditId: started.id, placeId: hall.id });
    const current = await auditVersionOf(started.id);

    expect((await failure(mutate(t.db, t.admin, "audit.cancel", { auditId: started.id, version: current, reason: "   " }))).issues[0]).toMatchObject({ path: "reason" });
    expect((await failure(mutate(t.db, t.admin, "audit.cancel", { auditId: started.id, version: current }))).issues[0]).toMatchObject({ path: "reason" });
    expect((await failure(mutate(t.db, t.admin, "audit.cancel", { auditId: started.id, version: current, reason: "x".repeat(301) }))).issues[0]).toMatchObject({ path: "reason" });
    expect((await failure(mutate(t.db, t.admin, "audit.cancel", { auditId: started.id, version: current - 1, reason: "Wrong week" }))).code).toBe("VERSION_CONFLICT");

    const cancelled = await mutate<{ audit: AuditDetail }>(t.db, t.admin, "audit.cancel", { auditId: started.id, version: current, reason: " Wrong   week " });
    expect(cancelled.audit).toMatchObject({ status: "cancelled", cancelReason: "Wrong week", finishedAt: null });
    expect(await verifiedBy(globe.id)).toBeNull();
    expect((await t.owner.query("select last_verified_at from items where id = $1", [globe.id])).rows[0].last_verified_at).toBeNull();
    expect((await t.owner.query("select count(*)::int as n from audit_lines where audit_id = $1 and result = 'missing'", [started.id])).rows[0].n).toBe(0);
    expect((await t.owner.query("select count(*)::int as n from audit_events where action = 'item.verified' and detail->>'auditId' = $1", [started.id])).rows[0].n).toBe(0);
    const last = (await t.owner.query("select action, detail from audit_events where entity = 'audit' and entity_id = $1 order by id desc limit 1", [started.id])).rows[0];
    expect(last).toMatchObject({ action: "audit.cancel", detail: { ref: started.ref, reason: "Wrong week" } });
    expect((await failure(record(hall.id, globe.tag, started.id))).message).toBe("This audit was cancelled.");
    // Nothing is worked out for a cancelled audit: no missing in its detail or its summary, only what was recorded.
    const shown = await detail(started.id);
    expect(shown.counts.missing).toBeNull();
    expect(shown.rooms).toEqual([expect.objectContaining({ placeId: hall.id, done: true, missing: null })]);
    const summary = await summaryOf(started.id);
    expect(summary.counts).toMatchObject({ found: 2, missing: 0 });
    expect(summary.rooms[0]!.lists.missing).toEqual([]);
    expect(tagsOf(summary.rooms[0]!.lists.found).sort()).toEqual([globe.tag, atlases.tag].sort());
    expect((await listAudits(t.db, t.admin, { labId: site }))[0]!.counts.missing).toBeNull();
    // Its rooms are fixed too.
    await place(site, "Store");
    expect((await detail(started.id)).rooms.map((room) => room.name)).toEqual(["Map room"]);
  });
});

describe("an archived room", () => {
  test("a done room archived later still shows, can be reopened, and refuses recording", async () => {
    const site = (await addLab(t, "Music")).lab.id;
    const old = await place(site, "Old practice room");
    await place(site, "Hall");
    const started = (await mutate<{ audit: AuditDetail }>(t.db, t.admin, "audit.start", { labId: site })).audit;
    await mutate(t.db, t.admin, "audit.room.done", { auditId: started.id, placeId: old.id });
    await mutate(t.db, t.admin, "place.archive", { id: old.id, expectedVersion: old.version });
    expect((await detail(started.id)).rooms.find((entry) => entry.placeId === old.id)).toMatchObject({ done: true });

    const reopened = await mutate<{ room: AuditRoom }>(t.db, t.admin, "audit.room.reopen", { auditId: started.id, placeId: old.id });
    expect(reopened.room.done).toBe(false);
    expect((await failure(record(old.id, "anything", started.id))).issues[0]?.path).toBe("placeId");
    expect((await failure(mutate(t.db, t.admin, "audit.room.done", { auditId: started.id, placeId: old.id }))).issues[0]?.path).toBe("placeId");
  });
});

describe("Home's activity after an audit", () => {
  test("a finished audit is one line, Finished audit AU-…, with no item.verified lines", async () => {
    const site = (await addLab(t, "Art")).lab.id;
    const studio = await place(site, "Studio");
    const easels = await Promise.all(["Easel", "Kiln", "Press"].map(async (name) => (await make(site, name, { placeId: studio.id })).item));
    const started = (await mutate<{ audit: AuditDetail }>(t.db, t.admin, "audit.start", { labId: site })).audit;
    for (const item of easels) await record(studio.id, item.tag, started.id);
    await mutate(t.db, t.admin, "audit.room.done", { auditId: started.id, placeId: studio.id });
    await mutate(t.db, t.admin, "audit.finish", { auditId: started.id, version: await auditVersionOf(started.id) });
    expect((await t.owner.query("select count(*)::int as n from audit_events where action = 'item.verified' and detail->>'auditId' = $1", [started.id])).rows[0].n).toBe(3);

    const { activity } = await homeSummary(t.db, t.admin);
    expect(activity.filter((entry) => entry.action === "item.verified")).toEqual([]);
    expect(activity[0]).toMatchObject({ action: "audit.finish", ref: started.ref, auditId: started.id, itemId: null, lab: expect.stringContaining("Art") });
    expect(activityWhat(activity[0]!)).toBe(`Finished audit ${started.ref}.`);
    // The items' own history keeps the line.
    const item = await getItemDetail(t.db, t.admin, easels[0]!.id);
    expect(item.history.map((event) => event.action)).toContain("item.verified");
  });
});

describe("finishing with no room done", () => {
  test("it finishes, every room is Not checked, and nothing is missing or verified", async () => {
    const site = (await addLab(t, "History")).lab.id;
    const north = await place(site, "North room");
    const south = await place(site, "South room");
    const map = (await make(site, "Wall map", { placeId: north.id })).item;
    const bust = (await make(site, "Bust", { placeId: south.id })).item;
    const started = (await mutate<{ audit: AuditDetail }>(t.db, t.admin, "audit.start", { labId: site })).audit;
    expect(await t.db.transaction((tx) => finishPreview(tx, t.admin, started.id))).toEqual({ notChecked: ["North room", "South room"] });
    const finished = await mutate<{ audit: AuditDetail }>(t.db, t.admin, "audit.finish", { auditId: started.id, version: started.version });
    expect(finished.audit).toMatchObject({ status: "finished", counts: expect.objectContaining({ roomsDone: 0, rooms: 2 }) });

    const summary = await summaryOf(started.id);
    expect(summary.counts).toEqual({ found: 0, moved: 0, wrongPlace: 0, otherSite: 0, unexpected: 0, missing: 0, notActive: 0, roomsNotChecked: 2 });
    expect(summary.rooms.map((room) => [room.name, room.done, tagsOf(room.lists.notChecked), room.lists.missing.length])).toEqual([
      ["North room", false, [map.tag], 0],
      ["South room", false, [bust.tag], 0],
    ]);
    expect(summary.rooms.flatMap((room) => room.lists.notChecked).map((entry) => entry.label)).toEqual(["Not checked", "Not checked"]);
    expect((await t.owner.query("select count(*)::int as n from audit_lines where audit_id = $1", [started.id])).rows[0].n).toBe(0);
    expect(await verifiedBy(map.id)).toBeNull();
  });
});

describe("a group counted 0 where nothing is worked out as missing", () => {
  test("in a room not done it is Not checked, found 0 of <n>; in a cancelled audit it is Found, found 0 of <n>", async () => {
    const setUp = async (name: string) => {
      const site = (await addLab(t, name)).lab.id;
      const hall = await place(site, "Hall");
      const crates = (await make(site, "Crate", { placeId: hall.id, tracking: "group", quantity: 3 })).item;
      const started = (await mutate<{ audit: AuditDetail }>(t.db, t.admin, "audit.start", { labId: site })).audit;
      const line = (await record(hall.id, crates.tag, started.id)).line!;
      await mutate(t.db, t.admin, "audit.count", { auditId: started.id, lineId: line.id, quantity: 0 });
      return { site, hall, crates, started };
    };
    const entryFor = (lists: AuditSummaryView["rooms"][number]["lists"], tag: string) =>
      Object.entries(lists).flatMap(([list, entries]) => entries.filter((entry) => entry.tag === tag).map((entry) => ({ list, label: entry.label, note: entry.note })));

    // Finished with the room not marked done: listed with the other unchecked items, with what was counted.
    const unchecked = await setUp("Drama");
    await mutate(t.db, t.admin, "audit.finish", { auditId: unchecked.started.id, version: await auditVersionOf(unchecked.started.id) });
    const finished = await summaryOf(unchecked.started.id);
    expect(entryFor(finished.rooms[0]!.lists, unchecked.crates.tag)).toEqual([{ list: "notChecked", label: "Not checked", note: "found 0 of 3" }]);
    expect(finished.counts).toMatchObject({ found: 0, missing: 0, roomsNotChecked: 1 });

    // Cancelled (with the room done or not): it lists what was recorded, so the count of 0 is under Found.
    const cancelled = await setUp("Dance");
    await mutate(t.db, t.admin, "audit.room.done", { auditId: cancelled.started.id, placeId: cancelled.hall.id });
    await mutate(t.db, t.admin, "audit.cancel", { auditId: cancelled.started.id, version: await auditVersionOf(cancelled.started.id), reason: "Started by mistake" });
    const summary = await summaryOf(cancelled.started.id);
    expect(entryFor(summary.rooms[0]!.lists, cancelled.crates.tag)).toEqual([{ list: "found", label: "Found", note: "found 0 of 3" }]);
    expect(summary.counts).toMatchObject({ found: 1, missing: 0 });
    // The list and the audit count it the same way.
    expect((await listAudits(t.db, t.admin, { labId: cancelled.site }))[0]!.counts.found).toBe(1);
    expect((await detail(cancelled.started.id)).counts.found).toBe(1);
  });
});
