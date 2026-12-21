import {expect,test,vi,beforeEach,afterEach} from "vitest";
import path from "node:path";
import {tmpdir} from "node:os";
import {mkdtempSync,rmSync} from "node:fs";
import {changeJournal,readJournal,destinationOf,type Copy} from "../../engine/backup-state";
import {history,manageBackup,retentionCandidates} from "@/lib/server/backup/backup-management";
import {removeLink,writeLink,saveClient,useSealer} from "@/lib/server/backup/google-drive";
import {trimRemote} from "../../engine/retention";
import {fakeProvider} from "../helpers/backup-doubles";

let root:string,reset:()=>void;
const link={email:"owner@example.invalid",linkedAt:"2026-01-01",subject:"subject",folderId:"folder",refreshToken:"token",password:"key"};
const destination=destinationOf(link)!;
const copy=(id:string,props:Partial<Copy>={}):Copy=>({id,folder:id,madeAt:"2026-12-"+id+"T00:00:00.000Z",
  digest:id,bytes:6,destination,folderId:"folder",owned:true,automatic:true,
  state:"verified",remoteId:id,attempts:1,encryptedBytes:8,encryptedDigest:"hash",...props});
beforeEach(()=>{
  root=mkdtempSync(path.join(tmpdir(),"af-retain-"));
  vi.stubEnv("AM_DATA_DIR",root);
  reset=useSealer({seal:x=>x,open:x=>x});
  saveClient({clientId:"demo",clientSecret:"fixture"});
  writeLink(link);
});
afterEach(()=>{reset();vi.unstubAllEnvs();rmSync(root,{recursive:true,force:true});});

test("progress belongs to the working copy only until the worker lease expires",()=>{
  const j=readJournal();
  j.copies=[copy("01",{state:"pending",acknowledged:4}),copy("02",{state:"pending"})];
  j.lease={holder:"worker",expires:Date.now()+60000,generation:2,copyId:"01"};
  const records=history(j).copies;
  expect(records.map(row=>row.working)).toEqual([false,true]);
  expect(records[1]).toMatchObject({progress:50,transferBytes:8,sentBytes:4});
  expect(JSON.stringify(records)).not.toContain("worker");
  j.lease.expires=Date.now()-1;
  expect(history(j).copies.some(row=>row.working)).toBe(false);
});

test("only the copy matching the most recent restore test shows its date",()=>{
  const j=readJournal();
  j.copies=[copy("01"),copy("02")];
  j.lastTest={digest:"01",at:"2026-12-05T12:00:00.000Z"};
  const records=history(j).copies;
  expect(records.map(row=>[row.id,row.testedAt])).toEqual([["02",undefined],["01",j.lastTest.at]]);
  for(const row of records){
    expect(row).not.toHaveProperty("digest");
    expect(row).not.toHaveProperty("folder");
    expect(row).not.toHaveProperty("accountKey");
  }
});

test("keep manual, unowned, pending, failed, held and last good copies across machines",()=>{
  const j=readJournal();
  j.copies=[copy("01"),copy("02"),copy("03",{automatic:false}),copy("04",{owned:false}),
    copy("05",{state:"pending"}),copy("06",{state:"failed"}),copy("07",{state:"held"}),
    copy("08",{destination:"other",folderId:"shared"}),copy("09",{state:"checking"})];
  const plan=retentionCandidates(j,1,1,link);
  expect(plan.remote.map(c=>c.id)).toEqual(["01"]);
  expect(plan.local.map(c=>c.id)).toEqual(["01"]);
  expect(retentionCandidates(j,14,14,link)).toEqual({local:[],remote:[]});
});

test("remote cleanup verifies ownership again and a failure never undoes upload proof",async()=>{
  changeJournal(j=>{j.policy.driveKeep=1;j.copies=[copy("01"),copy("02")];});
  const stored=(id:string)=>Response.json({id,parents:["folder"],trashed:false,size:8,sha256Checksum:"hash"});
  const provider=fakeProvider(stored("02"),stored("01"),new Response(null,{status:503}));
  await trimRemote(provider.fetcher,"fake",link);
  expect(provider.calls.map(c=>c.method)).toEqual(["GET","GET","PATCH"]);
  expect(readJournal().warnings.length).toBeGreaterThan(0);
  expect(readJournal().copies.every(c=>!c.remoteRemoved && c.state==="verified")).toBe(true);
  const changed=fakeProvider(stored("02"),stored("other"));
  await trimRemote(changed.fetcher,"fake",link);
  expect(changed.calls.some(c=>c.method==="PATCH")).toBe(false);
});

test("preview changes before saving, reject stale policy and hold unresolved copies across disconnect",()=>{
  const config={revision:1,zone:"UTC",weekdays:[1,3],time:"08:30",localKeep:1,driveKeep:1};
  changeJournal(j=>{j.copies=[copy("01"),copy("02"),copy("03",{state:"pending"})];});
  const preview=manageBackup({action:"preview",...config});
  expect(preview).toMatchObject({local:1,remote:1});
  expect(readJournal().policy.localKeep).toBe(14);
  expect(()=>manageBackup({action:"save",...config})).toThrow();
  manageBackup({action:"save",...config,proof:preview?.proof});
  expect(()=>manageBackup({action:"save",...config,proof:preview?.proof})).toThrow();
  manageBackup({action:"pause",duration:"hour"});
  expect(Date.parse(readJournal().policy.pauseUntil!)).toBeGreaterThan(Date.now());
  manageBackup({action:"resume"});
  expect(readJournal().policy.pauseUntil).toBeUndefined();
  manageBackup({action:"hold"});
  removeLink();
  expect(readJournal().copies.at(-1)?.state).toBe("held");
  writeLink({...link,subject:"another"});
  expect(()=>manageBackup({action:"retry",id:"03"})).toThrow();
  manageBackup({action:"keep",id:"03"});
  expect(readJournal().copies.at(-1)).toMatchObject({state:"local",automatic:false});
});


test("reconnection requires the same provider identity and original folder, offline revocation is reported",async()=>{
  const {unlinkGoogle,useGoogleFetch}=await import("@/lib/server/backup/google-link");
  const service=fakeProvider(new Error("offline"));
  const restore=useGoogleFetch(service.fetcher);
  try{
    changeJournal(j=>{j.copies=[copy("01",{state:"pending",remoteId:undefined})];});
    await expect(unlinkGoogle(undefined)).rejects.toMatchObject({code:"BACKUP_CHANGED"});
    await expect(unlinkGoogle(null)).rejects.toMatchObject({code:"BACKUP_CHANGED"});
    await expect(unlinkGoogle("older-link")).rejects.toMatchObject({code:"BACKUP_CHANGED"});
    expect(readJournal().copies[0]?.state).toBe("pending");
    expect(service.calls).toHaveLength(0);
    expect(await unlinkGoogle(link.linkedAt)).toEqual({revoked:false});
    expect(readJournal().copies[0]?.state).toBe("held");
    writeLink({...link,linkedAt:"2026-12-20",folderId:"wrong"});
    expect(()=>manageBackup({action:"retry",id:"01"})).toThrow();
    const next={...link,linkedAt:"2026-12-21"};
    writeLink(next);
    manageBackup({action:"retry",id:"01"});
    expect(readJournal().copies[0]).toMatchObject({state:"pending",destination:destinationOf(next),folderId:"folder"});
    expect(()=>manageBackup({action:"rotate",password:"new password",confirm:"new password",saved:false})).toThrow();
    expect(service.calls).toHaveLength(1);
  }finally{restore();}
});
