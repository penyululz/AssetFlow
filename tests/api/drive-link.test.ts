import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {beforeEach,afterEach,expect,test,vi} from "vitest";
import {manageBackup} from "@/lib/server/backup/backup-management";
import {writeLink,backupNowAsked,googleDir,readLink,saveClient,useSealer} from "@/lib/server/backup/google-drive";
import {startAccountChange,confirmAccountChange,createConsent,confirmGoogleLink,cancelGoogleLink,googleStatus,startGoogleLink,useGoogleFetch} from "@/lib/server/backup/google-link";
import {changeJournal,destinationOf,readJournal} from "../../engine/backup-journal";
import {fakeProvider,backupClock} from "../helpers/backup-doubles";

const client={clientId:"test.apps.googleusercontent.com",clientSecret:"test-client-secret"};
const password="these copies are synthetic";
const config={password,confirm:password,saved:true,plan:{zone:"UTC",time:"12:00",weekdays:[1,3]}};
const provider=()=>fakeProvider(Response.json({access_token:"access",refresh_token:"refresh-private"}),
  Response.json({email:"operator@example.invalid",sub:"1234",email_verified:true}));
let dir:string,reset:()=>void;
beforeEach(()=>{
  dir=mkdtempSync(path.join(tmpdir(),"af-consent-"));
  vi.stubEnv("AM_DATA_DIR",dir);
  reset=useSealer({seal:s=>Buffer.from(s).toString("base64"),open:s=>Buffer.from(s,"base64").toString()});
  saveClient(client);
});
afterEach(()=>{cancelGoogleLink();reset();vi.unstubAllEnvs();rmSync(dir,{recursive:true,force:true});});

test("consent waits for review and preserves local settings on cancellation",async()=>{
  const service=provider();
  const restore=useGoogleFetch(service.fetcher);
  try{
    expect(readFileSync(path.join(googleDir(),"client.json"),"utf8")).not.toContain(client.clientSecret);
    await expect(startGoogleLink({...config,saved:false})).rejects.toThrow(/safe/);
    const auth=new URL((await startGoogleLink(config)).url);
    expect(service.calls).toEqual([]);
    const callback=auth.searchParams.get("redirect_uri")+"?state="+auth.searchParams.get("state")+"&code=demo";
    expect((await fetch(callback)).ok).toBe(true);
    expect(readLink()).toBeNull();
    const status=googleStatus();
    expect(status.signIn?.outcome).toBe("review");
    expect(JSON.stringify(status)).not.toMatch(/refresh-private|these copies|test-client-secret/);
    expect(()=>confirmGoogleLink("other")).toThrow();
    const policy=readJournal().policy;
    cancelGoogleLink();
    expect(()=>confirmGoogleLink(status.signIn?.reviewId)).toThrow();
    expect(readJournal().policy).toEqual(policy);
    expect(readLink()).toBeNull();
  }finally{restore();}
});

test("hosted consent binds the registered callback, operator, expiry and single use",async()=>{
  const clock=backupClock(),service=provider();
  const callback="https://host.example.invalid/oauth/drive";
  const consent=()=>createConsent({client,callback,operator:"admin",fetcher:service.fetcher,now:clock.now});
  const flow=consent();
  const state=new URL(flow.url).searchParams.get("state");
  const answer=callback+"?code=abc&state="+state;
  await expect(flow.exchange(answer,"other")).rejects.toThrow();
  await expect(flow.exchange(answer.replace("/oauth","/wrong"),"admin")).rejects.toThrow();
  expect(service.calls).toEqual([]);
  const first=flow.exchange(answer,"admin");
  await expect(flow.exchange(answer,"admin")).rejects.toThrow();
  expect(await first).toMatchObject({email:"operator@example.invalid",subject:"1234"});
  const later=consent();
  clock.advance(601000);
  await expect(later.exchange(callback+"?state="+new URL(later.url).searchParams.get("state")+"&code=x","admin")).rejects.toThrow(/expired/);
  expect(service.calls).toHaveLength(2);
});


test("a confirmed desktop link belongs only to the same protected identity",async()=>{
  const restore=useGoogleFetch(provider().fetcher);
  try {
    const auth=new URL((await startGoogleLink(config)).url);
    const callback=auth.searchParams.get("redirect_uri")+"?state="+auth.searchParams.get("state")+"&code=demo";
    expect((await fetch(callback)).ok).toBe(true);
    confirmGoogleLink(googleStatus().signIn?.reviewId);
    expect(readJournal().policy).toMatchObject(config.plan);
    expect(googleStatus().linked?.email).toBe("operator@example.invalid");
    const changeUser=useSealer({seal:s=>s,open:()=>{throw Error("credential details");}});
    try {
      expect(googleStatus()).toMatchObject({linked:null,needsRelink:true});
      expect(JSON.stringify(googleStatus())).not.toContain("credential details");
    } finally {changeUser();}
  } finally {restore();}
});

test("account change needs the reviewed current destination and holds old uploads",async()=>{
  const previous={email:"owner@example.invalid",subject:"old",linkedAt:"2026-12-10",folderId:"folder",
    password:Buffer.from(password).toString("base64"),refreshToken:Buffer.from("old-refresh").toString("base64")};
  writeLink(previous);
  const destination=destinationOf(previous);
  changeJournal(j=>j.copies.push({id:"waiting",destination,folderId:"folder",attempts:0,madeAt:previous.linkedAt,
    digest:"test",bytes:16,folder:"test",owned:true,automatic:true,state:"pending",session:"private"}));
  const switchAccount=async()=>{
    const auth=new URL((await startAccountChange(previous.linkedAt)).url);
    const callback=auth.searchParams.get("redirect_uri")+"?state="+auth.searchParams.get("state")+"&code=demo";
    expect((await fetch(callback)).ok).toBe(true);
    return googleStatus().signIn!.reviewId!;
  };
  const restore=useGoogleFetch(async input=>{
    if(String(input).endsWith("userinfo"))return Response.json({email:"other@example.invalid",sub:"new",email_verified:true});
    if(String(input).endsWith("revoke"))return new Response(null,{status:503});
    return Response.json({access_token:"test",refresh_token:"new-refresh"});
  });
  try{
    await expect(startAccountChange("stale")).rejects.toThrow();
    const cancelled=await switchAccount();
    expect(readLink()).toEqual(previous);
    expect(googleStatus().signIn?.email).toBe("other@example.invalid");
    cancelGoogleLink();
    await expect(confirmAccountChange(cancelled)).rejects.toThrow();
    const id=await switchAccount();
    expect(()=>confirmGoogleLink(id)).toThrow();
    await expect(confirmAccountChange("other")).rejects.toThrow();
    changeJournal(j=>{j.lease={holder:"worker",generation:1,expires:Date.now()+60000};});
    await expect(confirmAccountChange(id)).rejects.toMatchObject({code:"BUSY"});
    changeJournal(j=>{delete j.lease;});
    expect(readLink()).toEqual(previous);
    expect(readJournal().copies[0]?.state).toBe("pending");
    expect(await confirmAccountChange(id)).toMatchObject({revoked:false});
    expect(readLink()).toMatchObject({subject:"new",password:previous.password});
    expect(readLink()?.folderId).toBeUndefined();
    expect(readJournal().copies[0]).toMatchObject({destination,state:"held"});
    expect(readJournal().copies[0]?.session).toBeUndefined();
    expect(()=>manageBackup({action:"retry",id:"waiting"})).toThrow();
    expect(backupNowAsked()).toBe(false);
    expect(JSON.stringify(googleStatus())).not.toMatch(/old-refresh|new-refresh|private|these copies/);
  }finally{restore();}
});
