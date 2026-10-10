/**
 * Files kept by the host: evidence attached to assessments, workbooks sent for import, finished exports.
 *
 * The bytes are stored on the host's disk under their SHA-256, outside the web root, and are only ever
 * served through a route that checks who is asking. What kind of file it is comes from its first bytes,
 * never from what the browser said it was.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import type { Actor } from "./auth";
import { rows, type Tx } from "./db";
import { forbidden, notFound, validation } from "./errors";
import { requireLabRead } from "./inventory";

export type Purpose = "assessment" | "import" | "export";
export type StoredFile = { id: string; name: string; mime: string; size: number; purpose: Purpose };

export const filesDir = () => process.env.LR3_FILES_DIR ?? path.join(process.cwd(), ".files");
const MB = 1024 * 1024;
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const starts = (bytes: Buffer, ...signature: number[]) => signature.every((byte, index) => bytes[index] === byte);
/** What the bytes are, or null when they are not a kind of file that is accepted. */
function sniff(bytes: Buffer, name: string): string | null {
  if (starts(bytes, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(bytes, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (bytes.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (starts(bytes, 0x50, 0x4b, 0x03, 0x04) && /\.xlsx$/i.test(name)) return XLSX;
  return null;
}
const RULES: Record<Purpose, { max: number; types: string[]; say: string }> = {
  assessment: { max: 10 * MB, types: ["image/jpeg", "image/png", "image/webp", "application/pdf"], say: "Attach a photo (JPEG, PNG or WebP) or a PDF." },
  import: { max: 20 * MB, types: [XLSX], say: "Choose an Excel workbook (.xlsx)." },
  export: { max: 50 * MB, types: [XLSX, "application/pdf"], say: "Only Excel and PDF files are produced." },
};

/** A file name that is safe to show and to offer as a download name. */
export function tidyFileName(name: string): string {
  const base = name.replace(/^.*[\\/]/, "").replace(/[\u0000-\u001f\u007f"<>|:*?\\/]/g, "_").trim();
  return (base || "file").slice(-120);
}

const diskPath = (sha256: string) => path.join(filesDir(), sha256.slice(0, 2), sha256);

/** Keeps a file. The same bytes are stored once on disk however many times they are sent. */
export async function storeFile(tx: Tx, actor: Actor, input: { name: string; bytes: Buffer; purpose: Purpose; labId?: string | null }): Promise<StoredFile> {
  const rule = RULES[input.purpose];
  const name = tidyFileName(input.name);
  if (input.bytes.length === 0) throw validation([{ path: "file", message: "That file is empty." }]);
  if (input.bytes.length > rule.max) throw validation([{ path: "file", message: `That file is too large. The limit is ${rule.max / MB} MB.` }]);
  const mime = sniff(input.bytes, name);
  if (!mime || !rule.types.includes(mime)) throw validation([{ path: "file", message: rule.say }]);

  const sha256 = createHash("sha256").update(input.bytes).digest("hex");
  const target = diskPath(sha256);
  const present = await stat(target).then((found) => found.size === input.bytes.length, () => false);
  if (!present) {
    await mkdir(path.dirname(target), { recursive: true });
    // Written beside its final place and then renamed, so a half-written file is never found under a real name.
    const partial = `${target}.${randomUUID()}.part`;
    await writeFile(partial, input.bytes, { flag: "wx" });
    await rename(partial, target);
  }
  return rows<StoredFile>(
    await tx.execute(sql`
      insert into files (sha256, name, mime, size, purpose, lab_id, created_by)
      values (${sha256}, ${name}, ${mime}, ${input.bytes.length}, ${input.purpose}, ${input.labId ?? null}, ${actor.id})
      returning id, name, mime, size, purpose`),
  )[0]!;
}

type FileRow = StoredFile & { sha256: string; createdBy: string };
async function fileRow(tx: Tx, id: string): Promise<FileRow> {
  const found = rows<FileRow>(await tx.execute(sql`select id, name, mime, size, purpose, sha256, created_by as "createdBy" from files where id = ${id}`))[0];
  if (!found) throw notFound("That file no longer exists.");
  return found;
}

/**
 * Who may open a file:
 *  - evidence on an assessment: anyone who may see the lab of the item that was assessed;
 *  - an import or an export, and evidence not yet attached to anything: the person who made it, or an administrator.
 */
export async function requireFileRead(tx: Tx, actor: Actor, id: string): Promise<FileRow> {
  const file = await fileRow(tx, id);
  if (file.purpose === "assessment") {
    const labs = rows<{ labId: string }>(
      await tx.execute(sql`
        select distinct i.lab_id as "labId" from assessment_attachments x
        join assessments a on a.id = x.assessment_id join items i on i.id = a.item_id where x.file_id = ${id}`),
    );
    if (labs.length) {
      let last: unknown;
      for (const lab of labs) {
        try {
          await requireLabRead(tx, actor, lab.labId);
          return file;
        } catch (error) {
          last = error;
        }
      }
      throw last;
    }
  }
  if (file.createdBy !== actor.id && actor.role !== "administrator") throw forbidden("This file belongs to someone else.");
  return file;
}

/** The bytes of a stored file. Checks that what is on disk is still what was stored. */
export async function fileBytes(file: { sha256: string; size: number }): Promise<Buffer> {
  const bytes = await readFile(diskPath(file.sha256)).catch(() => null);
  if (!bytes || bytes.length !== file.size || createHash("sha256").update(bytes).digest("hex") !== file.sha256) {
    throw notFound("That file is missing from this computer's storage or has been damaged. Restore it from a backup.");
  }
  return bytes;
}
