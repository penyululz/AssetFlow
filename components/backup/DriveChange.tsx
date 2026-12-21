"use client";

import {useEffect,useRef,useState,type ReactNode} from "react";
import type {GoogleStatus} from "@/lib/server/backup/google-link";
import type {BackupReply} from "./BackupHistory";
import {BackupFrame,Facts,overview,settings} from "./BackupFrame";
import {Glyph} from "../ui/FlowUI";

type Props={
  data:GoogleStatus;busy:boolean;feedback:ReactNode;refresh:()=>Promise<void>;
  act:(body:Record<string,unknown>,done?:(reply:BackupReply)=>void)=>Promise<void>;
};

export function DriveChange({data,busy,act,refresh,feedback}:Props){
  const [opened]=useState(data.linked?.linkedAt);
  const [result,finish]=useState<{at:string;revoked?:boolean;reconnected?:boolean}>();
  const [requested,mark]=useState(false);
  const ref=useRef<HTMLDivElement>(null);
  const auth=data.signIn?.changing?data.signIn:null;
  const current=data.linked;
  const stale=!current||current.linkedAt!==(result?.at??opened);
  const page=stale?"stale":result?"done":auth?.outcome??"start";
  useEffect(()=>{
    ref.current?.querySelector("h1")?.focus({preventScroll:true});
    window.scrollTo(0,0);
  },[page]);
  const button=(name:string,click:()=>void,primary=false,disabled=false)=>
    <button type="button" className={primary?"button primary":"button"} onClick={click} disabled={busy||disabled}>{name}</button>;
  const cancel=button("Cancel",()=>void act({action:"cancel"}));
  function frame(title:string,subtitle:string,note:string,tip:string,heading:string,children:ReactNode){
    return <div ref={ref}>
      <BackupFrame {...{title,subtitle,note,tip}} related={null} warning={page==="review"||page==="failed"} success={page==="done"}>
        <section className="af-panel af-drive-content">
          <h2><span className="af-tile"><Glyph name="archive"/></span>{heading}</h2>
          {children}{feedback}
        </section>
      </BackupFrame>
    </div>;
  }
  if(!current||stale)return frame("Review the current destination","The account changed while this page was open.",
    "Check the connection","Review the current account before making another change.","Account unavailable",
    <div className="actions"><a href={overview} className="button">Back to overview</a></div>);
  if(result)return frame(result.reconnected?"Backup account reconnected":"Backup account changed",
    "New automatic backups will use the account shown below.","Keep your backup password",
    "The backup password has not changed. Older copies still need the password used to make them.","Account confirmed",<>
      <Facts rows={[["New account",current.email],["Files moved","None"],["Previous pending copies","Held for review"]]}/>
      {result.revoked===false&&<p role="alert">Remove AssetFlow access from the previous Google account when online.</p>}
      {requested&&<p role="status">Backup requested. Check history within a minute.</p>}
      <div className="actions">
        {data.automatic&&button("Back up now",()=>void act({action:"backupNow"},()=>mark(true)),true,requested)}
        <a className="button" href={settings}>Return to settings</a>
      </div>
    </>);
  if(auth?.outcome==="review")return frame("Review the new account","Confirm the destination for future encrypted backups.",
    "Check the address carefully","Confirm the new account belongs to your organisation. Existing copies stay in the old Drive.",
    "New Google account",<>
      <Facts rows={[["Previous account",current.email],["New account",auth.email],["Existing files to move","None"],["Pending uploads to transfer","None"]]}/>
      <div className="actions">{button("Confirm account change",()=>void act({action:"confirmChange",reviewId:auth.reviewId},reply=>{
        const account=reply.status.linked;
        if(account&&account.email===auth.email)finish({at:account.linkedAt,revoked:reply.revoked,reconnected:reply.reconnected});
      }),true,!auth.reviewId||!auth.email)}{cancel}</div>
    </>);
  if(auth)return frame(auth.outcome==="failed"?"Account change cancelled":"Finish connecting Google",
    "Your current backup account remains connected.","Check the sign-in window",
    "Complete sign-in in your browser and return here. Review the new account before confirming.","Current destination",<>
      <Facts rows={[["Account",current.email]]}/>
      {auth.message&&<p role="alert">{auth.message}</p>}
      <div className="actions">{auth.outcome==="waiting"&&button("Continue after sign-in",()=>void refresh(),true)}{cancel}</div>
    </>);
  return frame("Change backup account","Choose the new account on Google's sign-in page. The current account stays connected until you confirm.",
    "Changing the destination","Copies are not transferred between Google accounts. Your backup password and schedule stay the same.",
    "Current destination",<>
      <Facts rows={[["Account",current.email],["Old backups","Stay in the original Drive"],["Pending uploads","Hold for review"]]}/>
      <div className="actions">{button("Choose Google account",()=>void act({action:"change",linkedAt:opened},reply=>{
        if(reply.url)window.open(reply.url,"_blank","noopener");
      }),true)}<a className="button" href={overview}>Cancel</a></div>
    </>);
}
