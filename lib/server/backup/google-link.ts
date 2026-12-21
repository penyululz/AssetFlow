/**
 * Linking this computer to a Google account: Google's sign-in for installed programs, with PKCE and an answer
 * address on this computer (http://127.0.0.1:<port>/callback) that exists only while a sign-in is in progress.
 *
 * The person signs in in the computer's own browser, never inside AssetFlow, so AssetFlow never sees their
 * Google password. Google then gives a long-lived key, which is sealed with DPAPI together with the backup
 * password and kept in the records folder.
 */
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import { conflict, validation } from "../errors";
import { DRIVE_FOLDER, readClient, readLink, readStatus, removeLink, revokeLink, SCOPES, seal, writeLink, type Fetch } from "./google-drive";

export const MIN_PASSWORD = 10;
const WAIT_MINUTES = 10;

import {randomUUID} from "node:crypto";
import {z} from "zod";
import {schedule} from "../../../engine/backup-schedule";
import {changeJournal,readJournal} from "../../../engine/backup-state";
import {askForBackupNow,usableLink,type GoogleClient,type GoogleLink} from "./google-drive";
import {scheduleInput,history,manageBackup,holdUploads} from "./backup-management";
type Plan=z.infer<typeof scheduleInput>;
type Pending={outcome:"waiting"|"review"|"failed";message?:string;close:()=>void;plan:Plan;
  expires:number;revision:number;previousAt?:string;candidate?:GoogleLink};
let pending:Pending|null=null;
let fetcher:Fetch=(...args)=>fetch(...args);
export function useGoogleFetch(next:Fetch){
  const previous=fetcher;
  fetcher=next;
  return ()=>void(fetcher=previous);
}

const problem=()=>conflict("CONSENT_INVALID","The sign-in expired or was cancelled. Start again.");

/** The callback and operator come from the local launcher, never a browser-supplied redirect. */
export function createConsent(options:{client:GoogleClient;callback:string;operator:string;fetcher:Fetch;now:()=>Date}){
  const {callback,client,operator,now}=options;
  const target=new URL(callback);
  if(!operator || target.search || target.hash || target.username || target.password ||
    (target.protocol!=="https:" && !(target.protocol==="http:" && target.hostname==="127.0.0.1" && target.pathname==="/callback"))) throw problem();
  const verifier=randomBytes(32).toString("base64url");
  const state=randomBytes(32).toString("base64url");
  const expires=now().getTime()+WAIT_MINUTES*60000;
  let used=false;
  const url=new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search=new URLSearchParams({client_id:client.clientId,redirect_uri:callback,response_type:"code",
    scope:SCOPES.join(" "),code_challenge:createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method:"S256",state,access_type:"offline",prompt:"consent select_account"}).toString();
  const valid=(answer:URL,actor:string)=>!used && now().getTime()<expires && actor===operator &&
    answer.origin===target.origin && answer.pathname===target.pathname && !answer.hash && !answer.username && !answer.password &&
    answer.searchParams.getAll("state").length===1 && answer.searchParams.get("state")===state;
  return {url:url.href,valid,async exchange(response:string,actor:string){
    const answer=new URL(response);
    if(!valid(answer,actor)) throw problem();
    used=true;
    const code=answer.searchParams.get("code");
    if(answer.searchParams.has("error") || !code || answer.searchParams.getAll("code").length!==1) throw problem();
    const result=await options.fetcher("https://oauth2.googleapis.com/token",{method:"POST",redirect:"error",
      signal:AbortSignal.timeout(30000),body:new URLSearchParams({code,client_id:client.clientId,
        client_secret:client.clientSecret,redirect_uri:callback,grant_type:"authorization_code",code_verifier:verifier})});
    if(!result.ok) throw problem();
    const {access_token,refresh_token}=z.object({access_token:z.string().min(1),refresh_token:z.string().min(1)}).parse(await result.json());
    const info=await options.fetcher("https://www.googleapis.com/oauth2/v3/userinfo",{redirect:"error",
      signal:AbortSignal.timeout(30000),headers:{authorization:"Bearer "+access_token}});
    if(!info.ok || now().getTime()>=expires) throw problem();
    const identity=z.object({email:z.string().email(),email_verified:z.literal(true),sub:z.string().min(1)}).parse(await info.json());
    return {email:identity.email,subject:identity.sub,refreshToken:seal(refresh_token)};
  }};
}

export function cancelGoogleLink(){
  pending?.close();
  pending=null;
}

export function confirmGoogleLink(reviewId:unknown){
  const saved=readLink();
  if(typeof reviewId==="string" && saved?.reviewId===reviewId) return;
  const current=pending;
  if(!current?.candidate || current.previousAt || current.outcome!=="review" || current.candidate.reviewId!==reviewId ||
    Date.now()>=current.expires || saved) throw problem();
  const link=current.candidate;
  changeJournal(j=>{
    if(j.policy.revision!==current.revision) throw problem();
    Object.assign(j.policy,current.plan,{revision:j.policy.revision+1});
    j.nextRun=schedule(j.policy,new Date(),j.lastOccurrence).next;
    writeLink(link);
  });
  askForBackupNow();
  cancelGoogleLink();
}

export async function startGoogleLink(input:{password:unknown;confirm:unknown;saved?:unknown;plan?:unknown}){
  const client=readClient();
  if(!client) throw conflict("GOOGLE_NOT_SET_UP","Enter the Google sign-in key first.");
  if(readLink()) throw conflict("GOOGLE_LINKED","Unlink the previous account first.");
  const password=typeof input.password==="string"?input.password:"";
  if(password.trim().length<MIN_PASSWORD || password.length>1024) throw validation([{path:"password",message:"Use 10 to 1024 characters."}]);
  if(input.confirm!==password) throw validation([{path:"confirm",message:"The two passwords are not the same."}]);
  if(input.saved!==true) throw validation([{path:"saved",message:"Confirm you have saved the password somewhere safe."}]);
  const {policy}=readJournal();
  const plan=scheduleInput.safeParse(input.plan ?? {zone:policy.zone??"Asia/Kuala_Lumpur",time:policy.time??"08:00",weekdays:policy.weekdays??[0,1,2,3,4,5,6]});
  if(!plan.success) throw validation([{path:"plan",message:"Choose a time, time zone and weekday."}]);
  return beginConsent(client,seal(password),plan.data,policy.revision);
}

/** Reuse the current backup password and schedule. Consent alone never switches accounts. */
export async function startAccountChange(linkedAt:unknown){
  const previous=usableLink();
  const client=readClient();
  if(!client||!previous?.linkedAt||previous.linkedAt!==linkedAt)throw problem();
  const {policy}=readJournal();
  const plan={zone:policy.zone??"Asia/Kuala_Lumpur",time:policy.time??"08:00",weekdays:policy.weekdays??[0,1,2,3,4,5,6]};
  return beginConsent(client,previous.password,plan,policy.revision,previous.linkedAt);
}

export async function confirmAccountChange(reviewId:unknown){
  const current=pending;
  const next=current?.candidate;
  if(!current?.previousAt||!next||current.outcome!=="review"||typeof reviewId!=="string"||
    next.reviewId!==reviewId||Date.now()>=current.expires)throw problem();
  const old=changeJournal(j=>{
    const previous=usableLink();
    if(!previous||previous.linkedAt!==current.previousAt||j.policy.revision!==current.revision||
       previous.password!==next.password||previous.linkedAt===next.linkedAt)throw problem();
    if(j.creating||(j.lease&&j.lease.expires>Date.now()))
      throw conflict("BUSY","Wait for the current backup to finish before changing accounts.");
    holdUploads(j,previous);
    j.policy.revision++;
    if(previous.subject===next.subject)next.folderId=previous.folderId;
    writeLink(next);
    return previous;
  });
  cancelGoogleLink();
  // Revoking the same Google grant could disconnect the newly reviewed credentials.
  if(old.subject===next.subject)return {reconnected:true};
  return {revoked:old.subject?await revokeLink(fetcher,old):false};
}

async function beginConsent(client:GoogleClient,protectedPassword:string,plan:Plan,revision:number,previousAt?:string){
  cancelGoogleLink();
  const server=http.createServer();
  const current:Pending={outcome:"waiting",plan,revision,previousAt,expires:Date.now()+WAIT_MINUTES*60000,
    close:()=>{clearTimeout(timer);server.close();}};
  pending=current;
  const timer=setTimeout(()=>{
    if(pending===current){
      current.outcome="failed";current.message="Sign-in expired. Start again.";delete current.candidate;
      server.close();
    }
  },WAIT_MINUTES*60000);
  timer.unref();
  await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  if(pending!==current){server.close();throw problem();}
  const callback="http://127.0.0.1:"+(server.address() as {port:number}).port+"/callback";
  const flow=createConsent({client,callback,operator:"desktop",fetcher,now:()=>new Date()});
  server.on("request",async(req,res)=>{
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Content-Type","text/plain; charset=utf-8");
    let url:URL;
    try {url=new URL(req.url??"/",callback);}catch{return res.writeHead(400).end();}
    if(req.method!=="GET" || req.headers.host!==url.host || !flow.valid(url,"desktop") || pending!==current)
      return res.writeHead(404).end();
    try{
      const account=await flow.exchange(url.href,"desktop");
      if(pending!==current || Date.now()>=current.expires) throw problem();
      current.candidate={...account,linkedAt:new Date().toISOString(),password:protectedPassword,reviewId:randomUUID()};
      current.outcome="review";
      res.end("Review the account and confirm in AssetFlow. You can close this tab.");
    }catch{
      current.outcome="failed";
      current.message=url.searchParams.get("error")==="access_denied" ? "Google was not given permission." : "Could not verify the account. Try again.";
      res.writeHead(400).end(current.message);
    }finally{server.close();}
  });
  return {url:flow.url};
}

/** Forgets the link and asks Google to cancel the key. Files already in Drive stay there. */
export async function unlinkGoogle(expectedLinkedAt:unknown): Promise<{ revoked: boolean }> {
  const link = readLink();
  if(typeof expectedLinkedAt!=="string" || expectedLinkedAt!==link?.linkedAt)
    throw conflict("BACKUP_CHANGED","The linked account changed. Review the current destination before disconnecting.");
  if (!link) return { revoked: false };
  cancelGoogleLink();
  const canRevoke=!!usableLink();
  manageBackup({action:"hold"});
  removeLink();
  const revoked = canRevoke ? await revokeLink(fetcher,link) : false;
  return { revoked };
}

/** What the Settings screen shows. */
export function googleStatus() {
  const client = readClient();
  const link = usableLink();
  const unavailable=link?null:readLink();
  const data=history();
  return {
    ...data,
    needsRelink:!!unavailable,
    unavailableSince:unavailable?.linkedAt,
    client: client ? { from: client.from, clientId: client.clientId } : null,
    linked: link ? { email: link.email, linkedAt: link.linkedAt } : null,
    signIn: pending ? { changing:!!pending.previousAt,outcome: pending.outcome, message: pending.message ?? null,reviewId:pending.candidate?.reviewId,
      email:pending.candidate?.email,plan:pending.plan } : null,
    backups: readStatus(),
    folder: DRIVE_FOLDER,
    kept: data.policy.localKeep,
    // Automatic backups are made by the desktop program's engine; a development server has none.
    automatic: !!process.env.AM_DATA_DIR,
  };
}
export type GoogleStatus = ReturnType<typeof googleStatus>;
