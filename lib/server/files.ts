/**
 * Files kept by the host: evidence attached to assessments, workbooks sent for import, finished exports.
 *
 * The bytes are stored on the host's disk under their SHA-256, outside the web root, and are only ever
 * served through a route that checks who is asking. What kind of file it is comes from its first bytes,
 * never from what the browser said it was.
 */
import { inScope, type LabScope } from "./sites/labs";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import type { Actor } from "./auth";
import { rows, type Tx } from "./db";
import { notFound, validation } from "./errors";

export type Purpose = "fault" | "assessment" | "import" | "export" | "item";
export type StoredFile = { id: string; name: string; mime: string; size: number; purpose: Purpose };

export const filesDir = () => process.env.LR3_FILES_DIR ?? path.join(process.cwd(), ".files");
const MB = 1024 * 1024;
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const CSV = "text/csv";

const starts = (bytes: Buffer, ...signature: number[]) => signature.every((byte, index) => bytes[index] === byte);
/** What the bytes are, or null when they are not a kind of file that is accepted. */
function sniff(bytes: Buffer, name: string): string | null {
  if (starts(bytes, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(bytes, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (bytes.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (starts(bytes, 0x50, 0x4b, 0x03, 0x04) && /\.xlsx$/i.test(name)) return XLSX;
  // Plain text has no signature of its own. The name says it is a list, and the bytes must not be another kind of file:
  // no zero bytes, unless the text is marked as UTF-16. It is only ever read as text (lib/server/workbooks/csv.ts).
  if (/\.csv$/i.test(name) && (starts(bytes, 0xff, 0xfe) || starts(bytes, 0xfe, 0xff) || !bytes.includes(0)) && !starts(bytes, 0x50, 0x4b, 0x03, 0x04)) return CSV;
  return null;
}
const RULES: Record<Purpose, { max: number; types: string[]; say: string; /** A lower limit for some of the accepted types. */ maxByType?: Record<string, number> }> = {
  fault:{max:10*MB,types:["image/jpeg","image/png","image/webp","application/pdf"],say:"Choose a photo or PDF up to 10 MB."},
  assessment: { max: 10 * MB, types: ["image/jpeg", "image/png", "image/webp", "application/pdf"], say: "Attach a photo (JPEG, PNG or WebP) or a PDF." },
  item: {
    max: 20 * MB,
    types: ["image/jpeg", "image/png", "image/webp", "application/pdf"],
    say: "Attach a photo (JPEG, PNG or WebP, up to 10 MB) or a PDF (up to 20 MB).",
    maxByType: { "image/jpeg": 10 * MB, "image/png": 10 * MB, "image/webp": 10 * MB },
  },
  import: { max: 20 * MB, types: [XLSX, CSV], say: "Choose an Excel workbook (.xlsx) or a .csv file. Save an older .xls file as .xlsx first." },
  export: { max: 50 * MB, types: [XLSX, "application/pdf"], say: "Only Excel and PDF files are produced." },
};

/** A file name that is safe to show and to offer as a download name. */
export function tidyFileName(name: string): string {
  const base = name.replace(/^.*[\\/]/, "").replace(/[\u0000-\u001f\u007f"<>|:*?\\/]/g, "_").trim();
  return (base || "file").slice(-120);
}

// User uploads are runtime data, never deployment dependencies. Without this hint a dynamic
// LR3_FILES_DIR makes the packager trace the entire checkout (including private local files).
const diskPath = (sha256: string) => path.join(/* turbopackIgnore: true */ filesDir(), sha256.slice(0, 2), sha256);

/**
 * Where the bytes of a file are kept, by their SHA-256. Records about files are always in the database; only
 * the bytes go through here. They are kept on this computer's disk; another implementation could keep them
 * elsewhere without anything that calls storeFile or fileBytes changing.
 */
export type FileStore = {
  name: string;
  /** True when bytes of exactly this size are already kept under this hash. */
  has: (sha256: string, size: number) => Promise<boolean>;
  /** Keeps the bytes. Keeping the same bytes again does no harm. */
  put: (sha256: string, bytes: Buffer) => Promise<void>;
  /** The bytes, or null when nothing is kept under this hash. */
  get: (sha256: string) => Promise<Buffer | null>;
};

export const diskStore: FileStore = {
  name: "disk",
  has: (sha256, size) => stat(diskPath(sha256)).then((found) => found.size === size, () => false),
  async put(sha256, bytes) {
    const target = diskPath(sha256);
    await mkdir(path.dirname(target), { recursive: true });
    // Written beside its final place and then renamed, so a half-written file is never found under a real name.
    const partial = `${target}.${randomUUID()}.part`;
    await writeFile(partial, bytes, { flag: "wx" });
    await rename(partial, target);
  },
  get: (sha256) => readFile(diskPath(sha256)).catch(() => null),
};

/** Keeps a file. The same bytes are stored once however many times they are sent. */
export async function storeFile(tx: Tx, actor: Actor, input: { name: string; bytes: Buffer; purpose: Purpose; labId?: string | null }): Promise<StoredFile> {
  const rule = RULES[input.purpose];
  const name = tidyFileName(input.name);
  if (input.bytes.length === 0) throw validation([{ path: "file", message: "That file is empty." }]);
  if (input.bytes.length > rule.max) throw validation([{ path: "file", message: `That file is too large. The limit is ${rule.max / MB} MB.` }]);
  const mime = sniff(input.bytes, name);
  if (!mime || !rule.types.includes(mime)) throw validation([{ path: "file", message: rule.say }]);
  if (input.bytes.length > (rule.maxByType?.[mime] ?? rule.max)) throw validation([{ path: "file", message: rule.say }]);

  const sha256 = createHash("sha256").update(input.bytes).digest("hex");
  if (!(await diskStore.has(sha256, input.bytes.length))) await diskStore.put(sha256, input.bytes);
  return rows<StoredFile>(
    await tx.execute(sql`
      insert into files (sha256, name, mime, size, purpose, lab_id, created_by)
      values (${sha256}, ${name}, ${mime}, ${input.bytes.length}, ${input.purpose}, ${input.labId ?? null}, ${actor.id})
      returning id, name, mime, size, purpose`),
  )[0]!;
}

export type FileRow = StoredFile & { sha256: string; createdBy: string; labId: string | null };
export async function fileRow(tx: Tx, id: string): Promise<FileRow> {
  const found = rows<FileRow>(await tx.execute(sql`select id, name, mime, size, purpose, sha256, created_by as "createdBy", lab_id as "labId" from files where id = ${id}`))[0];
  if (!found) throw notFound("That file no longer exists.");
  return found;
}

/**
 * Finds a stored file by id so it can be opened. Standalone: any stored file, as the app answers on this computer
 * alone. Hosted: only a file of a site in `allowed`, checked at each download; a file of another site,
 * or of no site unless every site is allowed, answers as a missing one.
 */
export async function requireFileRead(tx: Tx, actor: Actor, id: string, allowed: LabScope = "all", hosted = false, finance:LabScope=[]): Promise<FileRow> {
  const file = await fileRow(tx, id);
  if(file.purpose==="fault") throw notFound("File unavailable.");
  if (!hosted && allowed !== "all" && !inScope(allowed, file.labId)) throw notFound("That file no longer exists.");
  if (hosted) {
    const links = rows<{ labId: string; active: boolean; restricted:boolean }>(await tx.execute(sql`
      select i.lab_id as "labId", a.removed_at is null as active, a.kind='document' and a.document_type is distinct from 'manual' as restricted
      from item_attachments a join items i on i.id = a.item_id where a.file_id = ${id}`));
    // A move changes who can see the record. Only legacy photos without a link use their original site.
    const visible=links.length ? file.purpose==="item" && links.some(link=>link.active && inScope(allowed,link.labId)
      && (!link.restricted || inScope(finance,link.labId))) :
      String(file.purpose)==="item_photo" && file.mime.startsWith("image/") && inScope(allowed,file.labId);
    if (!visible) {
      throw notFound("That file no longer exists.");
    }
  }
  return file;
}

/** The bytes of a stored file. Checks that what is on disk is still what was stored. */
export async function fileBytes(file: { sha256: string; size: number }): Promise<Buffer> {
  const bytes = await diskStore.get(file.sha256);
  if (!bytes || bytes.length !== file.size || createHash("sha256").update(bytes).digest("hex") !== file.sha256) {
    throw notFound("That file is missing from this computer's storage or has been damaged. Restore it from a backup.");
  }
  return bytes;
}
