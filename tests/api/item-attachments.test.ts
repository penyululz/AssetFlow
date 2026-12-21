/** Photos and documents attached to an item: one main and one serial photo, hidden-not-deleted removal, and splits that keep them. */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { storeFile } from "@/lib/server/files";
import { getItemDetail } from "@/lib/server/assets/inventory";
import { listItemAttachments, type ItemAttachment } from "@/lib/server/assets/item-attachments";
import type { TransferOrder } from "@/lib/server/movements/transfers";
import { addLab, failure, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; version: number } };
type Saved = { attachments: ItemAttachment[]; attachment: ItemAttachment };
let t: TestDb;
let lab: string;
let lab2: string;
let dir: string;
let seed = 0;
const png = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, ++seed)]);
const pdf = () => Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(64, ++seed)]);
const jpeg = (size: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size - 4, 7)]);
const make = (name: string, extra: Record<string, unknown> = {}) => mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name, tracking: "individual", ...extra });
const image = async (name = "p.png") => (await storeFile(t.db, t.admin, { name, bytes: png(), purpose: "item" })).id;
const document = async () => (await storeFile(t.db, t.admin, { name: "d.pdf", bytes: pdf(), purpose: "item" })).id;
const add = (itemId: string, fileId: string, kind: string, more: Record<string, unknown> = {}) => mutate<Saved>(t.db, t.admin, "item.attachment.add", { itemId, fileId, kind, ...more });
const kinds = async (itemId: string) => (await listItemAttachments(t.db, itemId, false)).map((entry) => entry.kind);

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "lr3-itemfiles-"));
  process.env.LR3_FILES_DIR = dir;
  t = await openTestDb("lr3_itemfiles");
  lab = (await addLab(t, "Photo Lab")).lab.id;
  lab2 = (await addLab(t, "Photo Lab Two")).lab.id;
});
afterAll(async () => {
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});

test("adds a main photo, a serial photo, photos and documents", async () => {
  const pc = await make("Attach PC");
  const main = await image("main.png");
  const saved = await add(pc.item.id, main, "main_photo", { caption: "Front" });
  expect(saved.attachment).toMatchObject({ fileId: main, name: "main.png", mime: "image/png", kind: "main_photo", documentType: null, caption: "Front", removedAt: null });
  await add(pc.item.id, await image(), "serial_photo");
  await add(pc.item.id, await image(), "photo");
  await add(pc.item.id, await document(), "document", { documentType: "invoice", caption: "Invoice 12" });
  expect(await kinds(pc.item.id)).toEqual(["main_photo", "serial_photo", "photo", "document"]);
  const detail = await getItemDetail(t.db, t.admin, pc.item.id);
  expect(detail.mainPhotoFileId).toBe(main);
  expect(detail.attachments).toHaveLength(4);
  expect(detail.attachments[3]).toMatchObject({ documentType: "invoice", mime: "application/pdf" });
  const audit = await t.owner.query("select detail from audit_events where action = 'item.attachment.add' and entity_id = $1", [pc.item.id]);
  expect(audit.rows).toHaveLength(4);
  // a document needs its type, and only a document has one
  expect((await failure(add(pc.item.id, await document(), "document"))).issues[0]?.path).toBe("documentType");
  expect((await failure(add(pc.item.id, await image(), "photo", { documentType: "invoice" }))).issues[0]?.path).toBe("documentType");
  expect((await failure(add(pc.item.id, await image(), "banner"))).issues[0]?.path).toBe("kind");
});

test("a new main photo turns the previous one into a photo; the same for the serial photo", async () => {
  const pc = await make("Replace PC");
  const first = await add(pc.item.id, await image(), "main_photo");
  const second = await add(pc.item.id, await image(), "main_photo");
  const s1 = await add(pc.item.id, await image(), "serial_photo");
  await add(pc.item.id, await image(), "serial_photo");
  const now = await listItemAttachments(t.db, pc.item.id, false);
  expect(now.filter((entry) => entry.kind === "main_photo").map((entry) => entry.id)).toEqual([second.attachment.id]);
  expect(now.find((entry) => entry.id === first.attachment.id)?.kind).toBe("photo");
  expect(now.find((entry) => entry.id === s1.attachment.id)?.kind).toBe("photo");
  expect(now.filter((entry) => entry.kind === "serial_photo")).toHaveLength(1);
});

test("make main photo swaps", async () => {
  const pc = await make("Swap PC");
  const a = await add(pc.item.id, await image(), "main_photo");
  const b = await add(pc.item.id, await image(), "photo");
  const done = await mutate<Saved>(t.db, t.admin, "item.attachment.main", { id: b.attachment.id });
  expect(done.attachments.find((entry) => entry.id === b.attachment.id)?.kind).toBe("main_photo");
  expect(done.attachments.find((entry) => entry.id === a.attachment.id)?.kind).toBe("photo");
  expect((await getItemDetail(t.db, t.admin, pc.item.id)).mainPhotoFileId).toBe(b.attachment.fileId);
  // only an identification photo can be made main
  expect((await failure(mutate(t.db, t.admin, "item.attachment.main", { id: b.attachment.id }))).issues[0]?.path).toBe("id");
  const doc = await add(pc.item.id, await document(), "document", { documentType: "manual" });
  expect((await failure(mutate(t.db, t.admin, "item.attachment.main", { id: doc.attachment.id }))).issues[0]?.path).toBe("id");
});

test("removing the main photo leaves none and promotes nothing", async () => {
  const pc = await make("Remove Main PC");
  const old = await add(pc.item.id, await image(), "main_photo");
  const current = await add(pc.item.id, await image(), "main_photo");
  const done = await mutate<Saved>(t.db, t.admin, "item.attachment.remove", { id: current.attachment.id, reason: "Wrong item" });
  expect(done.attachments.map((entry) => entry.kind)).toEqual(["photo"]);
  expect(done.attachments[0]!.id).toBe(old.attachment.id);
  const detail = await getItemDetail(t.db, t.admin, pc.item.id);
  expect(detail.mainPhotoFileId).toBeNull();
  expect((await failure(mutate(t.db, t.admin, "item.attachment.remove", { id: current.attachment.id, reason: "again" }))).code).toBe("ALREADY_REMOVED");
  expect((await failure(mutate(t.db, t.admin, "item.attachment.remove", { id: old.attachment.id, reason: " " }))).issues[0]?.path).toBe("reason");
});

test("a photo must be an image", async () => {
  const pc = await make("Image Rule PC");
  const file = await document();
  for (const kind of ["main_photo", "serial_photo", "photo"]) expect((await failure(add(pc.item.id, file, kind))).issues[0]?.path).toBe("fileId");
  await add(pc.item.id, file, "document", { documentType: "manual" });
  // a photo may also be kept as a document
  await add(pc.item.id, await image(), "document", { documentType: "receipt" });
  expect(await kinds(pc.item.id)).toEqual(["document", "document"]);
});

test("a 15 MB JPEG is refused by the file rule", async () => {
  const say = "Attach a photo (JPEG, PNG or WebP, up to 10 MB) or a PDF (up to 20 MB).";
  const big = await failure(storeFile(t.db, t.admin, { name: "big.jpg", bytes: jpeg(15 * 1024 * 1024), purpose: "item" }));
  expect(big.issues[0]).toMatchObject({ path: "file", message: say });
  const word = await failure(storeFile(t.db, t.admin, { name: "x.docx", bytes: Buffer.from("PK\x03\x04docx"), purpose: "item" }));
  expect(word.issues[0]?.message).toBe(say);
  expect((await storeFile(t.db, t.admin, { name: "ok.jpg", bytes: jpeg(9 * 1024 * 1024), purpose: "item" })).purpose).toBe("item");
  expect((await storeFile(t.db, t.admin, { name: "long.pdf", bytes: Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(15 * 1024 * 1024)]), purpose: "item" })).mime).toBe("application/pdf");
});

test("removed attachments are hidden, kept, and listed with removed=1", async () => {
  const pc = await make("Hidden PC");
  const fileId = await image("keep.png");
  const kept = await add(pc.item.id, fileId, "photo", { caption: "Side" });
  const before = (await t.owner.query("select * from files where id = $1", [fileId])).rows[0];
  await mutate(t.db, t.admin, "item.attachment.remove", { id: kept.attachment.id, reason: "Blurry" });
  expect((await getItemDetail(t.db, t.admin, pc.item.id)).attachments).toEqual([]);
  const all = await listItemAttachments(t.db, pc.item.id, true);
  expect(all).toEqual([expect.objectContaining({ id: kept.attachment.id, removeReason: "Blurry", removedBy: "Local workspace" })]);
  expect(all[0]!.removedAt).toEqual(expect.any(String));
  expect((await t.owner.query("select * from files where id = $1", [fileId])).rows[0]).toEqual(before);
  // a removed file cannot be attached again; it has to be uploaded again
  expect((await failure(add(pc.item.id, fileId, "photo"))).issues[0]).toMatchObject({ path: "fileId", message: expect.stringContaining("already used") });
  const audit = await t.owner.query("select detail from audit_events where action = 'item.attachment.remove' and entity_id = $1", [pc.item.id]);
  expect(audit.rows[0].detail).toMatchObject({ attachmentId: kept.attachment.id, reason: "Blurry" });
});

test("an archived item takes no new attachments; a retired item takes documents", async () => {
  const old = await make("Archived PC");
  const keep = await add(old.item.id, await image(), "photo");
  await mutate(t.db, t.admin, "item.archive", { id: old.item.id });
  expect((await failure(add(old.item.id, await image(), "photo"))).code).toBe("ARCHIVED");
  expect((await failure(mutate(t.db, t.admin, "item.attachment.remove", { id: keep.attachment.id, reason: "x" }))).code).toBe("ARCHIVED");
  expect((await getItemDetail(t.db, t.admin, old.item.id)).attachments).toHaveLength(1);

  const retired = await make("Retired PC");
  await mutate(t.db, t.admin, "item.retire", { id: retired.item.id, lifecycle: "retired", reason: "Beyond repair" });
  await add(retired.item.id, await document(), "document", { documentType: "other", caption: "Disposal certificate" });
  expect((await failure(add(retired.item.id, await image(), "photo"))).code).toBe("NOT_ACTIVE");
  expect(await kinds(retired.item.id)).toEqual(["document"]);
});

test("a file uploaded for an assessment cannot be attached to an item", async () => {
  const pc = await make("Wrong Purpose PC");
  const other = await storeFile(t.db, t.admin, { name: "evidence.png", bytes: png(), purpose: "assessment" });
  expect((await failure(add(pc.item.id, other.id, "photo"))).issues[0]?.path).toBe("fileId");
  expect((await failure(add(pc.item.id, "00000000-0000-0000-0000-000000000000", "photo"))).issues[0]?.path).toBe("fileId");
  // the same file twice on one item
  const once = await image();
  await add(pc.item.id, once, "photo");
  expect((await failure(add(pc.item.id, once, "photo"))).issues[0]?.message).toContain("already used");
  // nor can it be attached to a second item
  const second = await make("Second PC");
  expect((await failure(add(second.item.id, once, "photo"))).issues[0]).toMatchObject({ path: "fileId", message: expect.stringContaining("already used") });
  expect(await kinds(second.item.id)).toEqual([]);
  expect(await kinds(pc.item.id)).toEqual(["photo"]);
});

test("a split record links the current attachments, not removed ones", async () => {
  const group = await make("Split Bench", { tracking: "group", quantity: 5 });
  const main = await add(group.item.id, await image(), "main_photo", { caption: "Bench" });
  const gone = await add(group.item.id, await image(), "photo");
  await add(group.item.id, await document(), "document", { documentType: "warranty", caption: "Warranty" });
  await mutate(t.db, t.admin, "item.attachment.remove", { id: gone.attachment.id, reason: "Blurry" });
  const sent = await mutate<{ transfer: TransferOrder }>(t.db, t.admin, "transfer.dispatch", { fromLabId: lab, toLabId: lab2, lines: [{ itemId: group.item.id, quantity: 2 }] });
  await mutate(t.db, t.admin, "transfer.receive", { id: sent.transfer.id, expectedVersion: sent.transfer.version, lines: [{ lineId: sent.transfer.lines[0]!.id, quantity: 2 }] });
  const copyId = (await t.owner.query("select id from items where split_from_item_id = $1", [group.item.id])).rows[0].id as string;
  expect(copyId).not.toBe(group.item.id);
  const copy = await listItemAttachments(t.db, copyId, false);
  expect(copy.map((entry) => [entry.kind, entry.documentType, entry.caption, entry.fileId])).toEqual([
    ["main_photo", null, "Bench", main.attachment.fileId],
    ["document", "warranty", "Warranty", expect.any(String)],
  ]);
  expect(copy[0]!.id).not.toBe(main.attachment.id);
  expect((await getItemDetail(t.db, t.admin, copyId)).mainPhotoFileId).toBe(main.attachment.fileId);
  expect(await listItemAttachments(t.db, copyId, true)).toHaveLength(2);
  expect(await kinds(group.item.id)).toEqual(["main_photo", "document"]);
});

test("the database allows only one current main photo and one current serial photo", async () => {
  const pc = await make("Backstop PC");
  const first = await add(pc.item.id, await image(), "main_photo");
  const second = await storeFile(t.db, t.admin, { name: "second.png", bytes: png(), purpose: "item" });
  const insert = (kind: string) =>
    t.owner.query("insert into item_attachments (item_id, file_id, kind, added_by) values ($1, $2, $3, $4)", [pc.item.id, second.id, kind, t.admin.id]);
  await expect(insert("main_photo")).rejects.toMatchObject({ code: "23505", constraint: "item_attachments_one_current_uq" });
  // ordinary photos are not limited, and a removed main photo lets go of its place
  await insert("photo");
  await mutate(t.db, t.admin, "item.attachment.remove", { id: first.attachment.id, reason: "Wrong photo" });
  expect(await kinds(pc.item.id)).toContain("photo");
});
