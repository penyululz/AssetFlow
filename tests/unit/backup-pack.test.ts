import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, test } from "vitest";
import { packBackup, unpackBackup } from "@/lib/server/backup-pack";

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "am-pack-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A backup folder like the real one: a manifest, a dump, and uploaded files in sub-folders, one of them larger than a chunk. */
function makeBackup() {
  const folder = path.join(root, "backup");
  mkdirSync(path.join(folder, "files", "ab"), { recursive: true });
  writeFileSync(path.join(folder, "manifest.json"), JSON.stringify({ version: 2 }));
  writeFileSync(path.join(folder, "database.dump"), randomBytes(3 * 1024 * 1024 + 17));
  writeFileSync(path.join(folder, "files", "ab", "abcdef"), "a photo");
  writeFileSync(path.join(folder, "files", "empty"), "");
  return folder;
}
const same = (a: string, b: string, file: string) => expect(readFileSync(path.join(b, file)).equals(readFileSync(path.join(a, file)))).toBe(true);

test("a packed backup comes back byte for byte with the right password", async () => {
  const folder = makeBackup();
  const file = path.join(root, "backup.afbackup");
  await packBackup(folder, file, "correct horse battery");
  // Nothing of the contents is readable in the locked file.
  expect(readFileSync(file).includes(Buffer.from("a photo"))).toBe(false);
  const out = path.join(root, "out");
  await unpackBackup(file, out, "correct horse battery");
  for (const name of ["manifest.json", "database.dump", path.join("files", "ab", "abcdef"), path.join("files", "empty")]) same(folder, out, name);
});

test("a wrong password is refused and leaves nothing behind", async () => {
  const file = path.join(root, "backup.afbackup");
  await packBackup(makeBackup(), file, "correct horse battery");
  const out = path.join(root, "out");
  await expect(unpackBackup(file, out, "wrong password here")).rejects.toThrow(/password is wrong|damaged/);
  expect(existsSync(out)).toBe(false);
  expect(existsSync(`${out}.partial`)).toBe(false);
});

test("a file that was changed or cut short is refused", async () => {
  const file = path.join(root, "backup.afbackup");
  await packBackup(makeBackup(), file, "correct horse battery");
  const bytes = readFileSync(file);
  const changed = Buffer.from(bytes);
  changed[changed.length - 100] = changed[changed.length - 100]! ^ 1;
  writeFileSync(path.join(root, "changed.afbackup"), changed);
  await expect(unpackBackup(path.join(root, "changed.afbackup"), path.join(root, "a"), "correct horse battery")).rejects.toThrow();
  // Cut at a frame boundary would still be caught: the last frame is marked as the last.
  writeFileSync(path.join(root, "short.afbackup"), bytes.subarray(0, Math.floor(bytes.length / 2)));
  await expect(unpackBackup(path.join(root, "short.afbackup"), path.join(root, "b"), "correct horse battery")).rejects.toThrow();
  expect(existsSync(path.join(root, "a"))).toBe(false);
  expect(existsSync(path.join(root, "b"))).toBe(false);
});

test("an existing folder is never written into", async () => {
  const file = path.join(root, "backup.afbackup");
  await packBackup(makeBackup(), file, "correct horse battery");
  const out = path.join(root, "taken");
  mkdirSync(out);
  await expect(unpackBackup(file, out, "correct horse battery")).rejects.toThrow(/already exists/);
});

test("a file that is not a locked backup is refused at once", async () => {
  writeFileSync(path.join(root, "other.afbackup"), "hello");
  await expect(unpackBackup(path.join(root, "other.afbackup"), path.join(root, "x"), "whatever password")).rejects.toThrow(/not a locked AssetFlow backup/);
  expect(statSync(path.join(root, "other.afbackup")).size).toBe(5);
});
