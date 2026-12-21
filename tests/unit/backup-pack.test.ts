import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, test } from "vitest";
import { packBackup, unpackBackup } from "@/lib/server/backup/backup-pack";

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

test("a locked 3.3 backup made on Node 24 opens without repacking", async () => {
  // Fixed synthetic data from packBackup at 33b1e42, Node 24.14.0. The dump is six test bytes.
  // Keep the original ciphertext so a future change to both writer and reader cannot mask a regression.
  const fixture = readFileSync(new URL("../fixtures/backup-3.3-node24.base64", import.meta.url), "ascii");
  const file = path.join(root, "legacy.afbackup");
  const out = path.join(root, "unlocked");
  writeFileSync(file, Buffer.from(fixture, "base64"));
  // The writer used "Café" with a composed accent. The same text can arrive decomposed.
  expect(await unpackBackup(file, out, "Ujian-3.3-Cafe\u0301")).toEqual({ files: 4 });
  expect(readFileSync(path.join(out, "manifest.json"), "utf8")).toBe('{"version":2}');
  expect(readFileSync(path.join(out, "database.dump"))).toEqual(Buffer.from([0, 1, 127, 128, 254, 255]));
  expect(readFileSync(path.join(out, "files", "ab", "test"), "utf8")).toBe("Ujian 3.3");
  expect(statSync(path.join(out, "files", "empty")).size).toBe(0);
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


test("refuse archives over the configured limit, insufficient disk space and interrupted extraction", async()=>{
  const file=path.join(root,"test.afbackup");
  await packBackup(makeBackup(),file,"demo");
  const out=path.join(root,"restored");
  await expect(unpackBackup(file,out,"demo",{maxBytes:1024})).rejects.toThrow(/size/i);
  await expect(unpackBackup(file,out,"demo",{availableBytes:0})).rejects.toThrow(/space/i);
  const controller=new AbortController();
  let reads=0;
  await expect(unpackBackup(file,out,"demo",{get signal(){
    if(existsSync(out+".partial") && ++reads===2) controller.abort();
    return controller.signal;
  }})).rejects.toThrow();
  expect(existsSync(out+".partial")).toBe(false);
  expect(existsSync(out)).toBe(false);
  await unpackBackup(file,out,"demo");
});

test("do not seal unexpected host files or overwrite an existing archive",async()=>{
  const folder=makeBackup();
  const archive=path.join(root,"locked.afbackup");
  await packBackup(folder,archive,"demo");
  const original=readFileSync(archive);
  await expect(packBackup(folder,archive,"demo")).rejects.toThrow(/exists/);
  expect(readFileSync(archive).equals(original)).toBe(true);
  writeFileSync(path.join(folder,"host.json"),"synthetic");
  await expect(packBackup(folder,archive+"2","demo")).rejects.toThrow(/unexpected/i);
});
