import {mkdtempSync,rmSync,existsSync,writeFileSync} from "node:fs";
import {createHash} from "node:crypto";
import path from "node:path";
import {tmpdir} from "node:os";
import {afterEach,beforeEach,test,expect,vi} from "vitest";
import {autoBackupTick} from "../../engine/auto-backup";
import {changeJournal,readJournal} from "../../engine/backup-journal";
import {saveClient,writeLink,seal,useSealer,googleDir,removeLink} from "@/lib/server/backup/google-drive";
import {backupClock,makeBackup} from "../helpers/backup-doubles";

let root:string,reset:()=>void;
const email="test@example.invalid";
beforeEach(()=>{
  root=mkdtempSync(path.join(tmpdir(),"af-transfer-"));
  vi.stubEnv("AM_DATA_DIR",root);
  reset=useSealer({seal:s=>Buffer.from(s).toString("base64"),open:s=>Buffer.from(s,"base64").toString()});
  saveClient({clientId:"demo.apps.googleusercontent.com",clientSecret:"demo-client"});
  writeLink({email,subject:"person",folderId:"folder",linkedAt:"2026-01-01",password:seal("password"),refreshToken:seal("token")});
});
afterEach(()=>{reset();vi.unstubAllEnvs();rmSync(root,{recursive:true,force:true,maxRetries:4});});

function setup(mode:string){
  const clock=backupClock();
  const session="https://www.googleapis.com/upload/drive/v3/files?upload_id=private";
  const stats={mode,sent:0,started:0,calls:0,blob:Buffer.alloc(0),ranges:[] as string[]};
  const fetcher:typeof fetch=async(input,init)=>{
    stats.calls++;
    const url=new URL(String(input));
    if(stats.mode==="invalid") return Response.json({error:"invalid_grant"},{status:400});
    if(stats.mode==="temporary") return new Response(null,{status:503});
    if(url.pathname==="/token") return Response.json({access_token:"temporary"});
    if(url.pathname.endsWith("userinfo")) return Response.json({sub:stats.mode==="wrong"?"other":"person",email,email_verified:true});
    if(url.pathname.endsWith("/folder")) return stats.mode==="missing"?new Response(null,{status:404}):Response.json({id:"folder",trashed:false});
    if(url.pathname.endsWith("/generateIds")) return Response.json({ids:["copy"]});
    if(url.pathname.endsWith("/copy")) return !stats.blob.length ? new Response(null,{status:404}) :
      Response.json({id:"copy",parents:["folder"],trashed:false,size:stats.blob.length,
        sha256Checksum:stats.mode==="unknown"?undefined:stats.mode==="bad"?"changed":createHash("sha256").update(stats.blob).digest("hex")});
    if(init?.method==="POST"){
      stats.started++;
      if(stats.mode==="quota") return Response.json({error:{errors:[{reason:"storageQuotaExceeded"}]}},{status:403});
      if(stats.mode==="slow") return new Response(null,{status:429,headers:{"retry-after":"120"}});
      return new Response(null,{headers:{location:session}});
    }
    if(url.href===session){
      const range=new Headers(init?.headers).get("content-range")!;
      stats.ranges.push(range);
      if(range.startsWith("bytes */")){
        if(stats.mode==="expired"){stats.mode="ok";return new Response(null,{status:410});}
        if(stats.mode==="lost") return new Response(null,{status:404});
        return new Response(null,{status:308,headers:{range:"bytes=0-9"}});
      }
      stats.sent++;
      const piece=Buffer.from(init?.body as Uint8Array);
      if(stats.mode==="offline" || stats.mode==="expired"){
        stats.blob=piece.subarray(0,10);throw Error("private transport error");
      }
      stats.blob=Buffer.concat([stats.blob,piece]);
      if(stats.mode==="lost") throw Error("private lost reply");
      return Response.json({id:"copy"});
    }
    throw Error("Unexpected fake request");
  };
  const tick=()=>autoBackupTick({now:clock.now,makeBackup,fetcher,backupsDir:root});
  return {clock,stats,tick};
}
const copy=()=>readJournal().copies[0]!;
const artifact=()=>path.join(googleDir(),"queue",copy().id+".afbackup");

test("retry probes progress and sends the remaining bytes from the original sealed file",async()=>{
  const {clock,stats,tick}=setup("offline");
  await tick();
  expect(existsSync(artifact())).toBe(true);
  const digest=copy().encryptedDigest;
  expect(digest).toBeTruthy();
  expect(copy().session).toBeTruthy();
  expect(JSON.stringify(copy())).not.toContain("private");
  clock.advance(3600000);stats.mode="ok";
  expect((await tick()).uploaded).toBeTruthy();
  expect(copy()).toMatchObject({state:"verified",encryptedDigest:digest});
  expect(stats.ranges.at(-1)).toMatch(/^bytes 10-/);
  expect(existsSync(artifact())).toBe(false);
});

test("lost completion followed by session expiry finds the reserved file instead of resending",async()=>{
  const {clock,stats,tick}=setup("lost");
  await tick();clock.advance(3600000);
  await tick();
  expect(copy().state).toBe("verified");
  expect(stats.sent).toBe(1);
});
test("expired incomplete session can restart with the same file ID",async()=>{
  const {clock,stats,tick}=setup("expired");
  await tick();clock.advance(3600000);
  stats.blob=Buffer.alloc(0);
  await tick();
  expect(stats.started).toBe(2);
  expect(copy().reservedId).toBe("copy");
  expect(copy().state).toBe("verified");
});
test.each(["bad","unknown"])("unproven remote bytes remain pending (%s)",async mode=>{
  const {clock,stats,tick}=setup(mode);
  await tick();
  expect(copy().state).toBe("checking");
  expect(existsSync(artifact())).toBe(true);
  clock.advance(3600000);stats.mode="ok";await tick();
  expect(copy().state).toBe("verified");
  expect(stats.sent).toBe(1);
});
test.each(["wrong","missing","quota","invalid"])("stop on %s until reviewed",async mode=>{
  const {clock,stats,tick}=setup(mode);
  await tick();clock.advance(3600000);
  const calls=stats.calls;await tick();
  expect(copy().state).toBe("failed");
  expect(stats.calls).toBe(calls);
  expect(stats.sent).toBe(0);
});
test("throttling waits, pause and disconnect stop retries",async()=>{
  const {clock,stats,tick}=setup("slow");
  await tick();
  expect(Date.parse(copy().retryAt!)-clock.now().getTime()).toBeGreaterThanOrEqual(120000);
  const calls=stats.calls;clock.advance(3600000);
  changeJournal(j=>{j.policy.pauseUntil="forever";});await tick();
  changeJournal(j=>{delete j.policy.pauseUntil;});removeLink();await tick();
  expect(stats.calls).toBe(calls);
});
test("changed encrypted data never resumes",async()=>{
  const {clock,stats,tick}=setup("offline");
  await tick();clock.advance(3600000);
  const calls=stats.calls;
  writeFileSync(artifact(),"changed");await tick();
  expect(stats.calls).toBe(calls);
  expect(copy().state).toBe("failed");
});


test("temporary failure backs off, then recovers with a fresh access token",async()=>{
  const {clock,stats,tick}=setup("temporary");
  await tick();
  const delay=Date.parse(copy().retryAt!)-clock.now().getTime();
  expect(delay).toBeGreaterThanOrEqual(240000);
  expect(delay).toBeLessThanOrEqual(300000);
  clock.advance(delay);await tick();
  const second=Date.parse(copy().retryAt!)-clock.now().getTime();
  expect(second).toBeGreaterThan(delay);
  stats.mode="ok";clock.advance(second);await tick();
  expect(copy().state).toBe("verified");
});
