import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test, expect, vi } from "vitest";
import { autoBackupTick } from "../../engine/auto-backup";
import { useSealer, saveClient, writeLink, writeStatus } from "@/lib/server/backup/google-drive";
import { backupClock, fakeProvider, makeBackup } from "../helpers/backup-doubles";

let root:string;
let reset:()=>void;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(),"af-journal-"));
  vi.stubEnv("AM_DATA_DIR",path.join(root,"data"));
  vi.stubEnv("AM_GOOGLE_CLIENT_ID","");
  vi.stubEnv("AM_GOOGLE_CLIENT_SECRET","");
  reset = useSealer({seal:x=>x,open:x=>x});
  saveClient({clientId:"fake.apps.googleusercontent.com",clientSecret:"test-only"});
  writeLink({email:"test@example.invalid",linkedAt:"2026-01-01",refreshToken:"fake",password:"fake"});
});
afterEach(() => { reset(); vi.unstubAllEnvs(); rmSync(root,{recursive:true,force:true,maxRetries:4}); });

test("two offline days retain both upload records after reopening",async()=>{
  const clock = backupClock();
  const deps = {makeBackup,backupsDir:root,now:clock.now,fetcher:fakeProvider().fetcher};
  const a = await autoBackupTick(deps);
  clock.advance(86400000);
  const b = await autoBackupTick(deps);
  const {readJournal} = await import("../../engine/backup-journal");
  const copies = readJournal().copies;
  expect(copies.map(c=>c.folder)).toEqual([a.made,b.made]);
  expect(copies.every(c=>c.state==="pending" && c.digest && existsSync(c.folder))).toBe(true);
  expect(readJournal().copies).toEqual(copies);
});

test("migration imports a known pending folder once and holds other old folders for review",async()=>{
  const old = path.join(root,"Automatic","Asset Management backup 2026-01-01-00-00-00");
  await makeBackup(old);
  await makeBackup(old.slice(0,-1)+"1");
  writeStatus({uploadPending:old,lastLocalFolder:old,lastLocalAt:"2026-01-01T00:00:00Z"});
  const {openJournal,readJournal} = await import("../../engine/backup-journal");
  await Promise.all([openJournal(root),openJournal(root)]);
  const j = readJournal();
  expect(j.copies.map(c=>c.state).sort()).toEqual(["held","pending"]);
  expect(new Set(j.copies.map(c=>c.id)).size).toBe(2);
  await openJournal(root);
  expect(readJournal()).toEqual(j);
});

test("an interrupted publication is reconciled once and failed journal writes roll back",async()=>{
  const {changeJournal,openJournal,readJournal} = await import("../../engine/backup-journal");
  await openJournal(root);
  const now=backupClock().now;
  const folder=path.join(root,"Automatic","Asset Management backup 2026-12-17-01-00-00");
  changeJournal(j=>{ j.creating={folder,madeAt:now().toISOString(),automatic:true,destination:null}; });
  await makeBackup(folder);
  expect(()=>changeJournal(j=>{j.migrated=false;throw Error("interrupted");})).toThrow("interrupted");
  expect(readJournal().migrated).toBe(true);
  const deps={makeBackup,backupsDir:root,now,fetcher:fakeProvider().fetcher};
  await autoBackupTick(deps);
  await autoBackupTick(deps);
  expect(readJournal().copies).toMatchObject([{folder,state:"local"}]);
  expect(readJournal().creating).toBeUndefined();
});
