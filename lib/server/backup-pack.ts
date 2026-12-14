/**
 * A backup folder locked with a password into one file, for keeping in Google Drive (owner's choice, 14 Dec 2026).
 *
 * The file is useless without the password: Google, or anyone who gets the file, sees only random bytes. It is
 * made of frames of at most 1 MiB, each sealed with AES-256-GCM under a key derived from the password by scrypt.
 * Each frame's number and whether it is the last are part of what is sealed, so a frame that is changed,
 * moved, dropped or cut off is refused. Unlocking writes into a new folder beside the target and renames it into
 * place only when every frame has been checked, so a failed unlock leaves nothing behind.
 *
 * Layout: MAGIC, salt (16), nonce prefix (8), then frames of [last (1)][length (4)][ciphertext][tag (16)].
 * The unlocked bytes are: index length (4), the index as JSON ({ files: [{ path, size }] }), then each file's bytes.
 */
import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCallback, type ScryptOptions } from "node:crypto";
import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, open, rename, rm, type FileHandle } from "node:fs/promises";
import path from "node:path";

const MAGIC = Buffer.from("ASSETFLOW-LOCKED-BACKUP-1\n");
const FRAME = 1024 * 1024;
const SCRYPT: ScryptOptions = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const BACKUP_FILE_EXTENSION = ".afbackup";

const deriveKey = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) => scryptCallback(password.normalize("NFC"), salt, 32, SCRYPT, (error, key) => (error ? reject(error) : resolve(key))));
const nonceOf = (prefix: Buffer, index: number) => {
  const nonce = Buffer.alloc(12);
  prefix.copy(nonce, 0);
  nonce.writeUInt32BE(index, 8);
  return nonce;
};
const aadOf = (index: number, last: boolean) => {
  const aad = Buffer.alloc(5);
  aad.writeUInt32BE(index, 0);
  aad[4] = last ? 1 : 0;
  return aad;
};

/** Every file under `folder`, as paths with forward slashes, in a fixed order. */
function listFiles(folder: string, under = ""): { path: string; size: number }[] {
  const found: { path: string; size: number }[] = [];
  for (const entry of readdirSync(path.join(folder, under), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const relative = under ? `${under}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...listFiles(folder, relative));
    else if (entry.isFile()) found.push({ path: relative, size: statSync(path.join(folder, relative)).size });
  }
  return found;
}

/** Locks the backup in `folder` into the new file `out` with `password`. */
export async function packBackup(folder: string, out: string, password: string): Promise<{ bytes: number }> {
  const salt = randomBytes(16);
  const prefix = randomBytes(8);
  const key = await deriveKey(password, salt);
  const partial = `${out}.partial`;
  const handle = await open(partial, "wx");
  let written = 0;
  let index = 0;
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  const put = async (bytes: Buffer) => {
    await handle.write(bytes);
    written += bytes.length;
  };
  const seal = async (plain: Buffer, last: boolean) => {
    const cipher = createCipheriv("aes-256-gcm", key, nonceOf(prefix, index));
    cipher.setAAD(aadOf(index, last));
    const sealed = Buffer.concat([cipher.update(plain), cipher.final()]);
    const head = Buffer.alloc(5);
    head[0] = last ? 1 : 0;
    head.writeUInt32BE(sealed.length, 1);
    await put(Buffer.concat([head, sealed, cipher.getAuthTag()]));
    index++;
  };
  const push = async (bytes: Buffer) => {
    pending.push(bytes);
    pendingBytes += bytes.length;
    while (pendingBytes >= FRAME) {
      const all = Buffer.concat(pending);
      // A full frame is never the last: the last one is sealed by finish(), even when it is empty.
      await seal(all.subarray(0, FRAME), false);
      pending = [all.subarray(FRAME)];
      pendingBytes = all.length - FRAME;
    }
  };
  try {
    await put(Buffer.concat([MAGIC, salt, prefix]));
    const files = listFiles(folder);
    const indexJson = Buffer.from(JSON.stringify({ files }), "utf8");
    const length = Buffer.alloc(4);
    length.writeUInt32BE(indexJson.length, 0);
    await push(Buffer.concat([length, indexJson]));
    for (const file of files) {
      let seen = 0;
      for await (const chunk of createReadStream(path.join(folder, file.path))) {
        seen += (chunk as Buffer).length;
        await push(chunk as Buffer);
      }
      if (seen !== file.size) throw new Error(`${file.path} changed while the backup was being locked.`);
    }
    await seal(Buffer.concat(pending), true);
    await handle.close();
    await rename(partial, out);
    return { bytes: written };
  } catch (error) {
    await handle.close().catch(() => undefined);
    await rm(partial, { force: true });
    throw error;
  }
}

async function readExactly(handle: FileHandle, length: number): Promise<Buffer | null> {
  const buffer = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await handle.read(buffer, filled, length - filled, null);
    if (bytesRead === 0) return filled === 0 ? null : buffer.subarray(0, filled);
    filled += bytesRead;
  }
  return buffer;
}

const DAMAGED = "The password is wrong, or the file is damaged. Nothing was unlocked.";

/** A path from the index, refused if it would land outside the folder being written. */
function safePath(root: string, relative: unknown): string {
  if (typeof relative !== "string" || !relative || relative.includes("\\") || relative.split("/").some((part) => part === "" || part === "." || part === "..")) throw new Error(DAMAGED);
  const target = path.resolve(root, ...relative.split("/"));
  if (!target.startsWith(path.resolve(root) + path.sep)) throw new Error(DAMAGED);
  return target;
}

/** Unlocks `file` into the new folder `out`. Nothing is left behind if the password is wrong or the file damaged. */
export async function unpackBackup(file: string, out: string, password: string): Promise<{ files: number }> {
  if (existsSync(out)) throw new Error(`${out} already exists. Choose a new folder.`);
  const handle = await open(file, "r");
  const partial = `${out}.partial`;
  let outFile: FileHandle | null = null;
  try {
    const head = await readExactly(handle, MAGIC.length + 24);
    if (!head || head.length < MAGIC.length + 24 || !head.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("This is not a locked AssetFlow backup.");
    const salt = head.subarray(MAGIC.length, MAGIC.length + 16);
    const prefix = head.subarray(MAGIC.length + 16, MAGIC.length + 24);
    const key = await deriveKey(password, salt);
    await rm(partial, { recursive: true, force: true });
    await mkdir(partial, { recursive: true });

    // The unlocked bytes are read as a stream: first the index, then each file in turn.
    let buffered: Buffer = Buffer.alloc(0);
    let files: { path: string; size: number }[] | null = null;
    let current = 0;
    let left = 0;
    const openNext = async () => {
      while (files && current < files.length) {
        const entry = files[current]!;
        const target = safePath(partial, entry.path);
        await mkdir(path.dirname(target), { recursive: true });
        outFile = await open(target, "wx");
        left = entry.size;
        if (left > 0) return;
        await outFile.close();
        outFile = null;
        current++;
      }
    };
    const take = async (plain: Buffer) => {
      buffered = buffered.length ? Buffer.concat([buffered, plain]) : plain;
      if (!files) {
        if (buffered.length < 4) return;
        const length = buffered.readUInt32BE(0);
        if (length > 64 * 1024 * 1024) throw new Error(DAMAGED);
        if (buffered.length < 4 + length) return;
        const parsed = JSON.parse(buffered.subarray(4, 4 + length).toString("utf8")) as { files?: unknown };
        if (!Array.isArray(parsed.files) || parsed.files.some((entry) => !Number.isSafeInteger((entry as { size?: unknown }).size) || (entry as { size: number }).size < 0)) throw new Error(DAMAGED);
        files = parsed.files as { path: string; size: number }[];
        for (const entry of files) safePath(partial, entry.path);
        buffered = buffered.subarray(4 + length);
        await openNext();
      }
      while (buffered.length && files) {
        if (current >= files.length) throw new Error(DAMAGED); // bytes beyond the last file
        const piece = buffered.subarray(0, left);
        await outFile!.write(piece);
        left -= piece.length;
        buffered = buffered.subarray(piece.length);
        if (left === 0) {
          await outFile!.close();
          outFile = null;
          current++;
          await openNext();
        }
      }
    };

    for (let index = 0; ; index++) {
      const frameHead = await readExactly(handle, 5);
      if (!frameHead || frameHead.length < 5) throw new Error(DAMAGED); // ended before the last frame
      const last = frameHead[0] === 1;
      const length = frameHead.readUInt32BE(1);
      if (length > FRAME) throw new Error(DAMAGED);
      const body = await readExactly(handle, length + 16);
      if (!body || body.length < length + 16) throw new Error(DAMAGED);
      let plain: Buffer;
      try {
        const decipher = createDecipheriv("aes-256-gcm", key, nonceOf(prefix, index));
        decipher.setAAD(aadOf(index, last));
        decipher.setAuthTag(body.subarray(length));
        plain = Buffer.concat([decipher.update(body.subarray(0, length)), decipher.final()]);
      } catch {
        throw new Error(DAMAGED);
      }
      await take(plain);
      if (last) {
        if ((await readExactly(handle, 1)) !== null) throw new Error(DAMAGED); // something after the last frame
        break;
      }
    }
    if (!files || current < (files as { path: string }[]).length || buffered.length) throw new Error(DAMAGED);
    await rename(partial, out);
    return { files: (files as { path: string }[]).length };
  } catch (error) {
    await (outFile as FileHandle | null)?.close().catch(() => undefined);
    await rm(partial, { recursive: true, force: true });
    throw error;
  } finally {
    await handle.close();
  }
}
