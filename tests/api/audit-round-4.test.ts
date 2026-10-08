/**
 * The interleavings and refusals of the feature audit (F01 to F08) and of the audit of 5da9cfa
 * (G01, G02, G04, G05, G07, G09, G10, G12, G13, G14) that live on the host, against a real database.
 * G06 is in assessment-extras.test.ts. F09, F10, G08 and G11 are browser behaviour and are not covered here.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { Actor } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { storeFile } from "@/lib/server/files";
import { readLimitedMultipart } from "@/lib/server/http";
import "@/lib/server/job-kinds";
import { getJob, kick, registerJob, type Job } from "@/lib/server/jobs";
import { seatsOnItem } from "@/lib/server/licences";
import { readWorkbook } from "@/lib/server/workbook";
import type { ImportResult } from "@/lib/server/workbook-import";
import { inspectArchive, LIMITS, loadGrids } from "@/lib/server/workbook-load";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; version: number; tag: string; quantity: number } };
let t: TestDb;
let a: string;
let b: string;
let techA: Actor;
let techB: Actor;
let dir: string;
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
const make = (labId: string, name: string, quantity?: number) =>
  mutate<One>(t.db, t.admin, "item.create", quantity ? { labId, kind: "equipment", name, tracking: "group", quantity } : { labId, kind: "equipment", name, tracking: "individual" });
const version = async (id: string) => (await t.owner.query("select version from items where id = $1", [id])).rows[0].version as number;
const attach = async (id: string, parentId: string) => mutate(t.db, t.admin, "item.attach", { id, expectedVersion: await version(id), parentId });
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const settled = async (promise: Promise<unknown>) => Promise.race([promise.then(() => "done", () => "refused"), pause(350).then(() => "waiting")]);

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "lr3-files-"));
  process.env.LR3_FILES_DIR = dir;
  t = await openTestDb("lr3_round4");
  a = (await addLab(t, "Round Four A")).lab.id;
  b = (await addLab(t, "Round Four B")).lab.id;
  techA = await addUser(t, "technician", "Four Tech A", [a]);
  techB = await addUser(t, "technician", "Four Tech B", [b]);
  for (const row of (await t.owner.query("select seed_key, id from ref_options where seed_key is not null")).rows) opt[row.seed_key] = row.id;
});
afterAll(async () => {
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});

test("F01: two people fitting different items at the same moment cannot make a loop", async () => {
  const [A, B, C, D] = await Promise.all(["Loop A", "Loop B", "Loop C", "Loop D"].map((name) => make(a, name)));
  await attach(B!.item.id, C!.item.id); // B is fitted in C
  await attach(D!.item.id, A!.item.id); // D is fitted in A
  // A into B and C into D touch four different rows. Each alone is fine; both together would be A>B>C>D>A.
  const results = await Promise.allSettled([attach(A!.item.id, B!.item.id), attach(C!.item.id, D!.item.id)]);
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect((results.find((result) => result.status === "rejected") as PromiseRejectedResult).reason.issues[0].message).toContain("round in a circle");
  const loops = (await t.owner.query(`
    with recursive up as (select id as start, parent_id, 1 as depth from items where lab_id = $1 union all select up.start, i.parent_id, up.depth + 1 from items i join up on i.id = up.parent_id where up.depth < 10)
    select count(*)::int as n from up where parent_id = start`, [a])).rows[0].n;
  expect(loops).toBe(0);

  // places: the same guard. A place write waits while another holds the guard, and then sees what that one did.
  const store = (await mutate<{ place: { id: string; version: number } }>(t.db, t.admin, "place.create", { labId: a, name: "Guarded store" })).place;
  const shelf = (await mutate<{ place: { id: string; version: number } }>(t.db, t.admin, "place.create", { labId: a, name: "Guarded shelf" })).place;
  const other = await t.owner.connect();
  await other.query("begin");
  await other.query("select pg_advisory_xact_lock(81421, 2)");
  const moving = mutate(t.db, t.admin, "place.update", { id: store.id, expectedVersion: store.version, name: "Guarded store", typeId: null, parentId: shelf.id });
  expect(await settled(moving)).toBe("waiting");
  await other.query("update places set parent_id = $1 where id = $2", [store.id, shelf.id]); // the other writer puts the shelf inside the store
  await other.query("commit");
  other.release();
  expect((await failure(moving)).issues[0]?.message).toContain("round in a circle");
});

test("F02: a part cannot be fitted into, or taken out of, equipment that is out on loan or on a transfer", async () => {
  const camera = await make(a, "Custody camera");
  const lens = await make(a, "Custody lens");
  const filter = await make(a, "Custody filter");
  await attach(lens.item.id, camera.item.id);
  const out = (await mutate<{ checkout: { id: string; version: number } }>(t.db, t.admin, "checkout.create", { itemId: camera.item.id, quantity: 1, recipientKind: "person", recipientName: "Student" })).checkout;
  // The lens is away with the camera: it cannot be recorded as taken out here, and so cannot be lent a second time.
  expect((await failure(mutate(t.db, t.admin, "item.detach", { id: lens.item.id, expectedVersion: await version(lens.item.id) }))).code).toBe("CHECKED_OUT");
  expect((await failure(attach(filter.item.id, camera.item.id))).code).toBe("CHECKED_OUT");
  expect((await failure(attach(filter.item.id, lens.item.id))).code).toBe("CHECKED_OUT"); // nested: its outermost equipment is out
  await mutate(t.db, t.admin, "checkout.return", { id: out.id, expectedVersion: out.version, quantity: null, note: null });

  await mutate(t.db, t.admin, "transfer.dispatch", { fromLabId: a, toLabId: b, lines: [{ itemId: camera.item.id }] });
  expect((await failure(mutate(t.db, t.admin, "item.detach", { id: lens.item.id, expectedVersion: await version(lens.item.id) }))).code).toBe("IN_TRANSIT");
  expect((await failure(attach(filter.item.id, camera.item.id))).status).toBeGreaterThanOrEqual(400);
});

test("F03: a place cannot be archived between being checked and an item being put in it", async () => {
  const cabinet = (await mutate<{ place: { id: string; version: number } }>(t.db, t.admin, "place.create", { labId: a, name: "Racing cabinet" })).place;
  const meter = await make(a, "Racing meter");
  // Someone else is in the middle of a place write (they hold the guard) and archives the cabinet.
  const other = await t.owner.connect();
  await other.query("begin");
  await other.query("select pg_advisory_xact_lock(81421, 2)");
  const placing = mutate(t.db, t.admin, "item.place", { id: meter.item.id, expectedVersion: meter.item.version, placeId: cabinet.id });
  expect(await settled(placing)).toBe("waiting"); // it does not read the cabinet as usable and carry on
  await other.query("update places set archived_at = now() where id = $1", [cabinet.id]);
  await other.query("commit");
  other.release();
  expect((await failure(placing)).issues[0]?.path).toBe("placeId");
  expect((await t.owner.query("select place_id from items where id = $1", [meter.item.id])).rows[0].place_id).toBeNull();
});

test("F04: a delivery is not added to another lab's stock when the supply has moved", async () => {
  const approver = await addUser(t, "approver", "Four Approver");
  const wire = (await mutate<One>(t.db, t.admin, "item.create", { labId: a, kind: "supply", name: "Solder wire", quantity: 5, stockUnit: "reels" })).item;
  type P = { purchase: { id: string; version: number } };
  const asked = (await mutate<P>(t.db, techA, "purchase.request", { labId: a, quantity: 10, description: "Solder wire", itemId: wire.id, reason: "Term 2" })).purchase;
  const approved = (await mutate<P>(t.db, approver, "purchase.decide", { id: asked.id, expectedVersion: asked.version, decision: "approved", approvedQuantity: 10 })).purchase;
  const ordered = (await mutate<P>(t.db, techA, "purchase.order", { id: approved.id, expectedVersion: approved.version, supplier: "RS" })).purchase;
  await t.owner.query("update items set lab_id = $1 where id = $2", [b, wire.id]); // the supply ends up in lab B
  const refused = await failure(mutate(t.db, t.admin, "purchase.receive", { id: ordered.id, expectedVersion: ordered.version, quantity: 4 }));
  expect(refused.code).toBe("SUPPLY_MOVED");
  expect((await t.owner.query("select quantity from items where id = $1", [wire.id])).rows[0].quantity).toBe(5);
  expect((await t.owner.query("select count(*)::int as n from purchase_receipts where request_id = $1", [asked.id])).rows[0].n).toBe(0);
});

test("F05 and F06: a seat stays with its lab; equipment holding one cannot change lab, and a seat of another lab is not shown", async () => {
  const activeStatus = (await t.owner.query("select id from ref_options where seed_key like '%lifecycle_status.active' limit 1")).rows[0].id;
  const licence = (await mutate<{ licence: { id: string } }>(t.db, t.admin, "licence.create", { labId: a, name: "CAD suite", seats: 2, facets: { lifecycle_status: activeStatus } })).licence;
  const pc = await make(a, "Licensed PC");
  const card = await make(a, "Licensed dongle");
  await mutate(t.db, t.admin, "seat.assign", { licenceId: licence.id, holderKind: "item", itemId: card.item.id, note: "Dongle" });
  await attach(card.item.id, pc.item.id);
  // the PC has no seat itself, but a part fitted in it does: neither a direct move nor a transfer may take it to another lab
  expect((await failure(mutate(t.db, t.admin, "item.transfer", { id: pc.item.id, expectedVersion: await version(pc.item.id), toLabId: b }))).code).toBe("LICENCE_SEATS_IN_USE");
  expect((await failure(mutate(t.db, t.admin, "transfer.dispatch", { fromLabId: a, toLabId: b, lines: [{ itemId: pc.item.id }] }))).code).toBe("LICENCE_SEATS_IN_USE");

  // assigning waits for whoever holds the equipment, and then sees where it is
  const loose = await make(a, "Moving workstation");
  const other = await t.owner.connect();
  await other.query("begin");
  await other.query("update items set lab_id = $1 where id = $2", [b, loose.item.id]);
  const assigning = mutate(t.db, t.admin, "seat.assign", { licenceId: licence.id, holderKind: "item", itemId: loose.item.id });
  expect(await settled(assigning)).toBe("waiting");
  await other.query("commit");
  other.release();
  expect((await failure(assigning)).issues[0]?.path).toBe("itemId");

  // rows left inconsistent by earlier versions: equipment now in B holding a seat of A's licence
  await t.owner.query("update items set parent_id = null where id = $1", [card.item.id]);
  await t.owner.query("update items set lab_id = $1 where id = $2", [b, card.item.id]);
  expect(await seatsOnItem(t.db, techB, card.item.id)).toEqual([]); // B's technician cannot see A's licence through the item
  expect((await seatsOnItem(t.db, t.admin, card.item.id)).map((seat) => seat.licence)).toEqual(["CAD suite"]);
});

test("F07 and F08: what is sent or archived is what was reviewed", async () => {
  const chairs = await make(a, "Reviewed chairs", 10);
  // the count changes after the sender looked at it
  await mutate(t.db, t.admin, "item.update", { id: chairs.item.id, expectedVersion: chairs.item.version, name: "Reviewed chairs", quantity: 15 });
  const stale = { fromLabId: a, toLabId: b, lines: [{ itemId: chairs.item.id, quantity: 10, expectedVersion: chairs.item.version }] };
  expect((await failure(mutate(t.db, t.admin, "transfer.dispatch", stale))).code).toBe("VERSION_CONFLICT");
  expect((await failure(mutate(t.db, t.admin, "transfer.dispatch", { fromLabId: a, toLabId: b, lines: [{ itemId: chairs.item.id, expectedVersion: "x" }] }))).issues[0]?.path).toBe("expectedVersion");
  expect((await t.owner.query("select quantity, transit_order_id from items where id = $1", [chairs.item.id])).rows[0]).toEqual({ quantity: 15, transit_order_id: null });

  expect((await failure(mutate(t.db, t.admin, "item.archive", { id: chairs.item.id, expectedVersion: chairs.item.version }))).code).toBe("VERSION_CONFLICT");
  await mutate(t.db, t.admin, "item.archive", { id: chairs.item.id, expectedVersion: await version(chairs.item.id) });
});

test("G01: a worker that has been replaced writes nothing more to the job", async () => {
  await t.owner.query("update users set must_change_password = false where id = $1", [techA.id]);
  const ran: number[] = [];
  let takeOver = true;
  registerJob<{ steps: number }, { next: number }>("test.fence", {
    title: () => "Fence",
    accept: async (_tx, _actor, payload) => ({ payload: payload as { steps: number } }),
    async run({ id, payload, state, progress }) {
      for (let step = state?.next ?? 0; step < payload.steps; step++) {
        ran.push(step);
        // While this worker is in the middle of step 1, another one takes the job over.
        if (step === 1 && takeOver) {
          takeOver = false;
          await t.owner.query("update jobs set claim_token = gen_random_uuid(), heartbeat_at = clock_timestamp(), done = 1, state = '{\"next\":1}', message = 'the new owner' where id = $1", [id]);
        }
        await progress({ done: step + 1, total: payload.steps, state: { next: step + 1 } });
      }
      return { result: { by: "finished" } };
    },
  });
  const job = (await mutate<{ job: Job }>(t.db, techA, "job.start", { kind: "test.fence", payload: { steps: 3 } })).job;
  await kick(t.db);
  expect(ran).toEqual([0, 1]); // the old worker stopped at once
  // and left the new owner's checkpoint alone: not marked failed, done or cancelled, progress not overwritten
  expect(await getJob(t.db, techA, job.id)).toMatchObject({ status: "running", done: 1, message: "the new owner", error: null });
  await t.owner.query("update jobs set heartbeat_at = now() - interval '10 minutes' where id = $1", [job.id]);
  await kick(t.db);
  expect(ran).toEqual([0, 1, 1, 2]);
  expect(await getJob(t.db, techA, job.id)).toMatchObject({ status: "done", result: { by: "finished" } });
});

/** A small workbook: one weekly tab per entry, plus an optional register. */
async function workbook(weeks: { name: string; date: string; rows: [room: string, item: string, quantity: number][] }[], register: [room: string, item: string, baseline: number, added: string | null][] = []) {
  const book = new ExcelJS.Workbook();
  for (const week of weeks) {
    const sheet = book.addWorksheet(week.name);
    sheet.getRow(1).values = ["Week ending", new Date(`${week.date}T00:00:00Z`)];
    sheet.getRow(3).values = ["Room", "Equipment / item", "Quantity", "Availability", "Condition", "Date checked"];
    week.rows.forEach(([room, item, quantity], index) => (sheet.getRow(4 + index).values = [room, item, quantity, "Available", "Working", new Date(`${week.date}T00:00:00Z`)]));
  }
  if (register.length) {
    const sheet = book.addWorksheet("ITEM REGISTER");
    sheet.getRow(1).values = ["Room", "Equipment / item", "Baseline quantity", "Date added", "Active"];
    register.forEach(([room, item, baseline, added], index) => (sheet.getRow(2 + index).values = [room, item, baseline, added ? new Date(`${added}T00:00:00Z`) : null, "Yes"]));
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}
const importJob = async (actor: Actor, payload: Record<string, unknown>) => (await mutate<{ job: Job }>(t.db, actor, "job.start", { kind: "workbook.import", payload })).job;

test("G02: an import does nothing for someone who is no longer an administrator, or can no longer sign in", async () => {
  const second = await addUser(t, "administrator", "Second Admin");
  await t.owner.query("update users set must_change_password = false where id = $1", [second.id]);
  const actor = (await (await import("@/lib/server/auth")).loadActor(t.db, second.id))!;
  const file = await storeFile(t.db, actor, { name: "demoted.xlsx", bytes: await workbook([{ name: "WEEK 2026-09-18", date: "2026-09-18", rows: [["R", "Demotion probe", 2]] }]), purpose: "import" });
  const payload = { fileId: file.id, rooms: { R: a }, weeks: { "WEEK 2026-09-18": "2026-09-18" } };
  const count = async () => (await t.owner.query("select count(*)::int as n from items i join item_names n on n.id = i.name_id where n.name = 'Demotion probe'")).rows[0].n;

  const queued = await importJob(actor, payload);
  await t.owner.query("update users set role = 'technician' where id = $1", [second.id]); // demoted while it waits
  await kick(t.db);
  expect(await getJob(t.db, t.admin, queued.id)).toMatchObject({ status: "failed" });
  expect(await count()).toBe(0);

  await t.owner.query("update users set role = 'administrator' where id = $1", [second.id]);
  const again = await importJob(actor, payload);
  await t.owner.query("update users set active = false where id = $1", [second.id]); // deactivated while it waits
  await kick(t.db);
  expect((await getJob(t.db, t.admin, again.id)).error).toContain("can no longer sign in");
  expect(await count()).toBe(0);
});

test("G04 and G05: a workbook is measured before it is opened, and rows beyond the limit are refused, not dropped", async () => {
  const small = await workbook([{ name: "WEEK 2026-09-18", date: "2026-09-18", rows: [["R", "Thing", 1]] }]);
  expect(inspectArchive(small)).toMatchObject({ sheets: 1 });
  // the same file against a tiny allowance: its real unpacked size is what counts
  expect(() => inspectArchive(small, { ...LIMITS, maxExpandedBytes: 2000 })).toThrow(/unpacks to more than/);
  expect(() => inspectArchive(small, { ...LIMITS, maxEntries: 2 })).toThrow(/too many parts/);
  expect(() => inspectArchive(Buffer.from("PK\u0003\u0004 not really a zip"))).toThrow(/could not be read/);
  await expect(loadGrids(small, { ...LIMITS, maxCells: 3 })).rejects.toThrow(/filled cells/);
  await expect(loadGrids(small, { ...LIMITS, timeoutMs: 1 })).rejects.toThrow(/too long/);

  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("WEEK 2026-09-18");
  sheet.getRow(1).values = ["Room", "Equipment / item", "Quantity", "Availability", "Condition"];
  sheet.getRow(2).values = ["R", "First", 1, "Available", "Working"];
  sheet.getRow(5002).values = ["R", "Row five thousand and one", 1, "Available", "Working"];
  const refused = await failure(readWorkbook(Buffer.from(await book.xlsx.writeBuffer())));
  expect(refused.issues[0]?.message).toContain("has entries beyond row 5001");

  // an upload is stopped while it is being read, whatever length it claims
  const body = new FormData();
  body.set("file", new File([new Uint8Array(300_000)], "big.png"));
  body.set("purpose", "assessment");
  const limits = { maxBodyBytes: 100_000, maxFileBytes: 90_000, maxFiles: 1, maxFields: 3, maxFieldBytes: 1024 };
  // Sent as a stream in pieces with no stated length, as a client that lies about (or omits) the size would.
  const streamed = async (form: FormData) => {
    const encoded = new Response(form);
    const bytes = new Uint8Array(await encoded.arrayBuffer());
    let read = 0;
    let at = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (at >= bytes.length) return controller.close();
        controller.enqueue(bytes.subarray(at, (at += 16_384)));
        read = at;
      },
    });
    const request = new Request("http://host.test/api/files", { method: "POST", body: stream, headers: { "content-type": encoded.headers.get("content-type")! }, duplex: "half" } as RequestInit);
    return { request, total: bytes.length, read: () => read };
  };
  const big = await streamed(body);
  expect((await failure(readLimitedMultipart(big.request, limits))).status).toBe(413);
  expect(big.read()).toBeLessThan(big.total); // reading stopped at the limit; the rest was never taken in
  const two = new FormData();
  two.append("file", new File(["a"], "a.png"));
  two.append("file", new File(["b"], "b.png"));
  expect((await failure(readLimitedMultipart((await streamed(two)).request, limits))).issues[0]?.message).toBe("Send one file at a time.");
});

test("G07: an assessment made 'now' is dated after the change it had to wait for", async () => {
  const bench = await make(a, "Clock bench", 10);
  const blocker = await t.owner.connect();
  await blocker.query("begin");
  await blocker.query("select id from items where id = $1 for update", [bench.item.id]);
  const assessing = mutate<{ assessment: { id: string } }>(t.db, t.admin, "assessment.create", { itemId: bench.item.id, groups: [{ quantity: 12, functionalConditionId: opt["functional_condition.working"]! }] });
  await pause(400); // the save has begun and is waiting for the item
  await blocker.query("update items set quantity = 12 where id = $1", [bench.item.id]);
  await blocker.query("commit");
  blocker.release();
  const made = (await assessing).assessment;
  const times = (await t.owner.query("select a.assessed_at, a.assessed_quantity, h.valid_from from assessments a join item_state_history h on h.item_id = a.item_id and h.valid_to is null where a.id = $1", [made.id])).rows[0];
  expect(times.assessed_quantity).toBe(12);
  expect(times.assessed_at.getTime()).toBeGreaterThan(times.valid_from.getTime()); // not before the 12 units existed
});

test("G09 and G10: reclassifying cannot skip a required field, and an answer cannot be taken off a list while an item is being saved with it", async () => {
  const option = async (field: string, label: string, parentId?: string) => (await mutate<{ option: { id: string } }>(t.db, t.admin, "ref.create", { field, label, parentId })).option.id;
  const type = await option("product_type", "Round4 type", await option("product_category", "Round4 category", await option("product_group", "Round4 group")));
  type F = { field: { id: string; version: number; choices: string[] } };
  const asset = (await mutate<F>(t.db, t.admin, "customField.create", { scopeId: type, label: "Asset class", kind: "choice", choices: ["Teaching", "Research"], required: true })).field;
  const plain = await make(a, "Unclassified scope");
  // G09: moved into the type with the answers left out
  const skipped = await failure(mutate(t.db, t.admin, "item.update", { id: plain.item.id, expectedVersion: plain.item.version, name: "Unclassified scope", productTypeId: type }));
  expect(skipped.issues[0]).toEqual({ path: `custom.${asset.id}`, message: "Enter Asset class." });
  expect((await t.owner.query("select product_type_id from items where id = $1", [plain.item.id])).rows[0].product_type_id).toBeNull();
  await mutate(t.db, t.admin, "item.update", { id: plain.item.id, expectedVersion: plain.item.version, name: "Unclassified scope", productTypeId: type, custom: { [asset.id]: "Teaching" } });
  // a later edit that does not touch the classification or the answers is still allowed to leave them out
  await mutate(t.db, t.admin, "item.update", { id: plain.item.id, expectedVersion: await version(plain.item.id), name: "Classified scope" });

  // G10: an administrator is part-way through removing "Research" (they hold the field) when an item is saved with it
  const editor = await t.owner.connect();
  await editor.query("begin");
  await editor.query("select id from custom_fields where id = $1 for update", [asset.id]);
  const saving = mutate(t.db, t.admin, "item.update", { id: plain.item.id, expectedVersion: await version(plain.item.id), name: "Classified scope", custom: { [asset.id]: "Research" } });
  expect(await settled(saving)).toBe("waiting"); // it does not validate against the old list and carry on
  await editor.query(`update custom_fields set choices = '["Teaching","Other"]' where id = $1`, [asset.id]);
  await editor.query("commit");
  editor.release();
  expect((await failure(saving)).issues[0]?.message).toContain("Choose one of the listed answers");
  expect((await t.owner.query("select custom from items where id = $1", [plain.item.id])).rows[0].custom).toEqual({ [asset.id]: "Teaching" });
});

test("G12, G13 and G14: import steps keep distinct names apart, respect the register's date, and never make the same record twice", async () => {
  const labC = (await addLab(t, "Round Four C")).lab.id;
  const labD = (await addLab(t, "Round Four D")).lab.id;
  const bytes = await workbook(
    [
      { name: "WEEK 2026-08-14", date: "2026-08-14", rows: [["Lab", "Early item", 1], ["Lab", "Dated item", 2]] },
      { name: "WEEK 2026-09-18", date: "2026-09-18", rows: [["Lab:A", "B", 3], ["Lab", "A:B", 4], ["Lab", "Dated item", 2], ["Lab", "Late item", 5]] },
    ],
    [["Lab", "Dated item", 2, "2026-09-15"]],
  );
  const file = await storeFile(t.db, t.admin, { name: "keys.xlsx", bytes, purpose: "import" });
  const job = await importJob(t.admin, { fileId: file.id, rooms: { "Lab:A": labC, Lab: labD }, weeks: { "WEEK 2026-08-14": "2026-08-14", "WEEK 2026-09-18": "2026-09-18" } });
  await kick(t.db);
  const done = await getJob(t.db, t.admin, job.id);
  expect(done).toMatchObject({ status: "done", error: null });
  const result = done.result as ImportResult;
  const made = (await t.owner.query("select n.name, i.lab_id, i.quantity, to_char(i.in_lab_since, 'YYYY-MM-DD') as since from items i join item_names n on n.id = i.name_id where i.lab_id = any($1::uuid[]) order by n.name", [[labC, labD]])).rows;
  // G12: ("Lab:A", "B") and ("Lab", "A:B") are two different items in two labs, both made
  expect(made.map((row) => [row.name, row.lab_id === labC ? "C" : "D", row.quantity])).toEqual([["A:B", "D", 4], ["B", "C", 3], ["Dated item", "D", 2], ["Early item", "D", 1], ["Late item", "D", 5]]);
  expect(result.created).toBe(5);
  // G13: each record starts where the workbook says for THAT item
  const since = Object.fromEntries(made.map((row) => [row.name, row.since]));
  expect(since["Early item"]).toBe("2026-08-08"); // first listed in the August week
  expect(since["Late item"]).toBe("2026-09-12"); // only listed in September: not back-dated to August
  expect(since["Dated item"]).toBe("2026-09-15"); // the register's date wins over the August tab that lists it
  expect(result.skipped.map((entry) => `${entry.sheet} ${entry.item}`)).toEqual(["WEEK 2026-08-14 Dated item"]);
  expect(result.skipped[0]!.reason).toContain("does not go back to that week");

  // G14: two imports reaching the same item at the same moment make one record between them
  const pair = await Promise.all(
    ["one", "two"].map(() => mutate<{ itemId: string; created: boolean }>(t.db, t.admin, "import.ensureItem", { labId: labC, name: "Raced  ITEM", create: { kind: "equipment", tracking: "group", quantity: 3 } })),
  );
  expect(pair[0]!.itemId).toBe(pair[1]!.itemId);
  expect(pair.filter((entry) => entry.created)).toHaveLength(1);
  expect((await t.owner.query("select count(*)::int as n from items i join item_names n on n.id = i.name_id where n.normalized = 'raced item'")).rows[0].n).toBe(1);
  expect((await failure(mutate(t.db, techA, "import.ensureItem", { labId: labC, name: "Nope", create: null }))).status).toBe(403);
});
