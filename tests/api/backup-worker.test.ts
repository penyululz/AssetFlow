import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach,beforeEach,expect,test,vi} from "vitest";
import {autoBackupTick} from "../../engine/auto-backup";
import {changeJournal,readJournal,withWorker} from "../../engine/backup-journal";
import {askForBackupNow} from "@/lib/server/backup/google-drive";
import {backupClock,makeBackup} from "../helpers/backup-doubles";

let root:string;
beforeEach(()=>{root=mkdtempSync(path.join(tmpdir(),"af-worker-"));vi.stubEnv("AM_DATA_DIR",root);});
afterEach(()=>{vi.unstubAllEnvs();rmSync(root,{force:true,recursive:true,maxRetries:4});});

test("only one worker runs and missed days produce a single current copy",async()=>{
  const clock=backupClock();
  const deps={now:clock.now,makeBackup,backupsDir:root};
  const results=await Promise.all([autoBackupTick(deps),autoBackupTick(deps)]);
  expect(results.filter(r=>r.made)).toHaveLength(1);
  clock.advance(3*86400000);
  await autoBackupTick(deps);
  expect(readJournal().missed).toEqual(["2026-12-18","2026-12-19"]);
  expect(readJournal().copies).toHaveLength(2);
  askForBackupNow(); askForBackupNow();
  await autoBackupTick(deps);
  await autoBackupTick(deps);
  expect(readJournal().copies).toHaveLength(3);
});

test("lease expiry recovers a worker stopped before publication even when uploads are paused",async()=>{
  const clock=backupClock();
  changeJournal(j=>{
    j.lease={holder:"old",generation:1,expires:0};
    j.generation=1;
    j.creating={folder:path.join(root,"missing"),madeAt:clock.now().toISOString(),destination:null,automatic:true};
    j.policy.pauseUntil="forever";
  });
  expect((await autoBackupTick({now:clock.now,makeBackup,backupsDir:root})).made).toBeTruthy();
  expect(readJournal().generation).toBe(2);
  expect(readJournal().lease).toBeUndefined();
});


test("a superseded worker cannot publish even after the successor finishes",async()=>{
  const clock=backupClock();
  let release!:()=>void;
  const stale=withWorker(clock.now,async()=>{
    clock.advance(6*60000);
    await new Promise<void>(resolve=>{release=resolve;});
    changeJournal(j=>{j.policy.localKeep=1;});
  });
  await withWorker(clock.now,async()=>changeJournal(j=>{j.policy.localKeep=12;}));
  release();
  await expect(stale).rejects.toThrow(/expired/);
  expect(readJournal().policy.localKeep).toBe(12);
});
