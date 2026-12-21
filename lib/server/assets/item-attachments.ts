/**
 * Photos and documents attached to an item: one main photo, one serial-number photo, further identification
 * photos, and documents such as invoices and manuals. The bytes live in the file store; this is the record that
 * ties a stored file to an item. Taking one off hides it and keeps both the file and the record of it.
 */
import { sql } from "drizzle-orm";
import { tidyName } from "@/lib/domain/names";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, notFound, validation, type Issue } from "../errors";
import { isUuid, iso } from "../query-helpers";

export const ATTACHMENT_KINDS = ["main_photo", "serial_photo", "photo", "document"] as const;
export const DOCUMENT_TYPES = ["invoice", "receipt", "manual", "warranty", "service", "other"] as const;
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number];
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export type ItemAttachment = {
  id: string;
  fileId: string;
  name: string;
  mime: string;
  size: number;
  kind: AttachmentKind;
  documentType: DocumentType | null;
  caption: string | null;
  addedAt: string;
  removedAt: string | null;
  removedBy: string | null;
  removeReason: string | null;
};

/** An item's attachments: main photo, serial photo, photos (newest first), then documents (newest first). */
export async function listItemAttachments(tx: Tx, itemId: string, includeRemoved: boolean): Promise<ItemAttachment[]> {
  return rows<ItemAttachment>(
    await tx.execute(sql`
      select a.id, a.file_id as "fileId", f.name, f.mime, f.size, a.kind, a.document_type as "documentType", a.caption,
        ${iso("a.added_at")} as "addedAt", ${iso("a.removed_at")} as "removedAt", r.name as "removedBy", a.remove_reason as "removeReason"
      from item_attachments a join files f on f.id = a.file_id left join users r on r.id = a.removed_by
      where a.item_id = ${itemId} ${includeRemoved ? sql`` : sql`and a.removed_at is null`}
      order by (a.removed_at is not null), case a.kind when 'main_photo' then 0 when 'serial_photo' then 1 when 'photo' then 2 else 3 end, a.added_at desc, a.id`),
  );
}

const text = (value: unknown, max: number) => (typeof value === "string" ? tidyName(value).slice(0, max) || null : null);

export type AttachmentAddInput = { itemId: string; fileId: string; kind: AttachmentKind; documentType: DocumentType | null; caption: string | null };
export function parseAttachmentAdd(payload: unknown): AttachmentAddInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  const kind = ATTACHMENT_KINDS.find((entry) => entry === source.kind);
  const documentType = DOCUMENT_TYPES.find((entry) => entry === source.documentType) ?? null;
  const given = source.documentType != null && source.documentType !== "";
  if (!isUuid(source.itemId)) issues.push({ path: "itemId", message: "That item no longer exists." });
  if (!isUuid(source.fileId)) issues.push({ path: "fileId", message: "Choose a photo or a PDF to attach." });
  if (!kind) issues.push({ path: "kind", message: "Choose what is being attached." });
  else if (kind === "document" && !documentType) issues.push({ path: "documentType", message: "Choose the kind of document." });
  else if (kind !== "document" && given) issues.push({ path: "documentType", message: "Only a document has a document type." });
  if (issues.length) throw validation(issues);
  return { itemId: source.itemId as string, fileId: source.fileId as string, kind: kind!, documentType: kind === "document" ? documentType : null, caption: text(source.caption, 200) };
}

type Locked = { lab_id: string; archived: boolean; lifecycle: string };
async function lockItem(tx: Tx, itemId: string): Promise<Locked> {
  const item = rows<Locked>(await tx.execute(sql`select lab_id, archived_at is not null as archived, lifecycle from items where id = ${itemId} for update`))[0];
  if (!item) throw notFound("That item no longer exists.");
  return item;
}

const audit = (tx: Tx, actor: Actor, action: string, itemId: string, labId: string, detail: Record<string, unknown>) =>
  tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail) values (${actor.id}, ${action}, 'item', ${itemId}, ${labId}, ${JSON.stringify(detail)}::jsonb)`);
/** The item's page is told that something about it changed. */
const touched = (tx: Tx, labId: string, itemId: string) => tx.execute(sql`insert into changes (lab_id, entity, entity_id) values (${labId}, 'item', ${itemId})`);

/** Attaches a file that has already been uploaded for items. An earlier main or serial photo becomes an ordinary photo. */
export async function runAttachmentAdd(tx: Tx, actor: Actor, input: AttachmentAddInput) {
  const item = await lockItem(tx, input.itemId);
  if (item.archived) throw conflict("ARCHIVED", "This item is archived. Restore it before adding photos or documents.");
  if (item.lifecycle !== "active" && input.kind !== "document") throw conflict("NOT_ACTIVE", "This item is retired or disposed of. Only documents can be added.");
  const file = rows<{ purpose: string; created_by: string; mime: string }>(await tx.execute(sql`select purpose, created_by, mime from files where id = ${input.fileId}`))[0];
  // Only a file this person uploaded for items: a file ID learnt some other way cannot be attached.
  if (!file || file.purpose !== "item" || file.created_by !== actor.id) throw validation([{ path: "fileId", message: "Choose a photo or a PDF to attach." }]);
  if (input.kind !== "document" && !file.mime.startsWith("image/")) throw validation([{ path: "fileId", message: "A photo must be an image (JPEG, PNG or WebP)." }]);
  // A file belongs to one item for good: even after removal it cannot be attached again or to another item. Upload it again to reuse it.
  // The application role cannot lock a file row (files are only ever inserted), so two adds of one file wait for each other here
  // and the second one sees the first one's attachment.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`item-attachment-file:${input.fileId}`}, 0))`);
  const used = rows(await tx.execute(sql`select 1 from item_attachments where file_id = ${input.fileId} limit 1`));
  if (used.length) throw validation([{ path: "fileId", message: "That file is already used by an item. Upload it again to attach it." }]);
  let demoted: string | null = null;
  if (input.kind === "main_photo" || input.kind === "serial_photo") {
    demoted = rows<{ id: string }>(await tx.execute(sql`update item_attachments set kind = 'photo' where item_id = ${input.itemId} and kind = ${input.kind} and removed_at is null returning id`))[0]?.id ?? null;
  }
  const created = rows<{ id: string }>(
    await tx.execute(sql`
      insert into item_attachments (item_id, file_id, kind, document_type, caption, added_by)
      values (${input.itemId}, ${input.fileId}, ${input.kind}, ${input.documentType}, ${input.caption}, ${actor.id}) returning id`),
  )[0]!;
  await audit(tx, actor, "item.attachment.add", input.itemId, item.lab_id, { attachmentId: created.id, fileId: input.fileId, kind: input.kind, documentType: input.documentType, ...(demoted ? { demoted } : {}) });
  await touched(tx, item.lab_id, input.itemId);
  return view(tx, input.itemId, created.id);
}

async function view(tx: Tx, itemId: string, attachmentId: string) {
  const attachments = await listItemAttachments(tx, itemId, false);
  return { attachments, attachment: attachments.find((entry) => entry.id === attachmentId) ?? null };
}

type Row = { item_id: string; kind: AttachmentKind; removed: boolean };
async function findAttachment(tx: Tx, id: string): Promise<Row> {
  const found = rows<Row>(await tx.execute(sql`select item_id, kind, removed_at is not null as removed from item_attachments where id = ${id}`))[0];
  if (!found) throw notFound("That attachment no longer exists.");
  return found;
}

export type AttachmentMainInput = { id: string };
export function parseAttachmentMain(payload: unknown): AttachmentMainInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  if (!isUuid(source.id)) throw validation([{ path: "id", message: "That attachment no longer exists." }]);
  return { id: source.id };
}

/** Makes an identification photo the main photo. The previous main photo becomes an ordinary photo. */
export async function runAttachmentMain(tx: Tx, actor: Actor, input: AttachmentMainInput) {
  const pointer = await findAttachment(tx, input.id);
  const item = await lockItem(tx, pointer.item_id);
  if (item.archived) throw conflict("ARCHIVED", "This item is archived. Restore it before changing its photos.");
  if (item.lifecycle !== "active") throw conflict("NOT_ACTIVE", "This item is retired or disposed of. A main photo cannot be set.");
  // Read again under the lock: another save may have changed it since.
  const now = await findAttachment(tx, input.id);
  if (now.removed) throw conflict("ALREADY_REMOVED", "That attachment has been removed.");
  if (now.kind !== "photo") throw validation([{ path: "id", message: "Only an identification photo can be made the main photo." }]);
  const demoted = rows<{ id: string }>(await tx.execute(sql`update item_attachments set kind = 'photo' where item_id = ${pointer.item_id} and kind = 'main_photo' and removed_at is null returning id`))[0]?.id ?? null;
  await tx.execute(sql`update item_attachments set kind = 'main_photo' where id = ${input.id}`);
  await audit(tx, actor, "item.attachment.main", pointer.item_id, item.lab_id, { attachmentId: input.id, ...(demoted ? { demoted } : {}) });
  await touched(tx, item.lab_id, pointer.item_id);
  return view(tx, pointer.item_id, input.id);
}

export type AttachmentRemoveInput = { id: string; reason: string };
export function parseAttachmentRemove(payload: unknown): AttachmentRemoveInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  const reason = text(source.reason, 300);
  if (!isUuid(source.id)) issues.push({ path: "id", message: "That attachment no longer exists." });
  if (!reason) issues.push({ path: "reason", message: "Say why it is being removed." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, reason: reason! };
}

/** Takes an attachment off an item. The file and the record that it was attached are kept; it is only no longer shown. */
export async function runAttachmentRemove(tx: Tx, actor: Actor, input: AttachmentRemoveInput) {
  const pointer = await findAttachment(tx, input.id);
  const item = await lockItem(tx, pointer.item_id);
  if (item.archived) throw conflict("ARCHIVED", "This item is archived. Restore it before removing photos or documents.");
  const changed = rows<{ kind: string }>(
    await tx.execute(sql`update item_attachments set removed_at = now(), removed_by = ${actor.id}, remove_reason = ${input.reason} where id = ${input.id} and removed_at is null returning kind`),
  )[0];
  if (!changed) throw conflict("ALREADY_REMOVED", "That attachment has already been removed.");
  await audit(tx, actor, "item.attachment.remove", pointer.item_id, item.lab_id, { attachmentId: input.id, kind: changed.kind, reason: input.reason });
  await touched(tx, item.lab_id, pointer.item_id);
  return view(tx, pointer.item_id, input.id);
}

/** Links a new record to the current attachments of the record it was split from. The files are not copied. */
export async function copyAttachments(tx: Tx, actor: Actor, fromItemId: string, toItemId: string): Promise<void> {
  await tx.execute(sql`
    insert into item_attachments (item_id, file_id, kind, document_type, caption, added_by)
    select ${toItemId}, file_id, kind, document_type, caption, ${actor.id} from item_attachments where item_id = ${fromItemId} and removed_at is null`);
}
