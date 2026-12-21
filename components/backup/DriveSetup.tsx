"use client";

import {useEffect,useRef,useState,type ReactNode} from "react";
import type {GoogleStatus} from "@/lib/server/backup/google-link";
import {BackupSchedule,days,defaultPlan} from "./BackupSchedule";
import type {BackupReply} from "./BackupHistory";
import {FlowPanel,FlowRow,Glyph,type GlyphName} from "../ui/FlowUI";
import {BackupFrame,Facts,settings,historyURL,overview} from "./BackupFrame";

type Props={
  status:GoogleStatus;
  busy:boolean;
  refresh:()=>Promise<void>;
  act:(body:Record<string,unknown>,done?:(reply:BackupReply)=>void)=>Promise<void>;
  feedback:ReactNode;
};
const emptyKey={clientId:"",clientSecret:""};
const emptyPassword={password:"",confirm:""};

export function DriveSetup({status,busy,act,refresh,feedback}:Props){
  const [stage,go]=useState<"intro"|"connect"|"plan">("intro");
  const [client,setClient]=useState(emptyKey);
  const [password,setPassword]=useState(emptyPassword);
  const [plan,setPlan]=useState(()=>defaultPlan(status.policy));
  const [help,explain]=useState(false);
  const [saved,acknowledge]=useState(false);
  const ref=useRef<HTMLDivElement>(null);
  const auth=status.signIn;
  const page=auth?.outcome??(stage==="intro"?"intro":!status.client?"client":stage==="plan"?"plan":"key");
  const ready=password.password.trim().length>=10&&password.password.length<=1024&&password.password===password.confirm;
  useEffect(()=>{
    ref.current?.querySelector("h1")?.focus({preventScroll:true});
    window.scrollTo(0,0);
    explain(false);
  },[page]);

  function reset(){
    setPassword(emptyPassword);
    setClient(emptyKey);
    setPlan(defaultPlan(status.policy));
    acknowledge(false);
    go("intro");
  }
  function cancel(){
    if(busy)return;
    if(auth)void act({action:"cancel"},reset);
    else reset();
  }
  const stop=<FlowRow title="Cancel setup" icon="warning" detail="No upload will start" onClick={cancel}/>;
  const action=(text:string,onClick:()=>void,primary=false,disabled=false)=>
    <button type="button" className={primary?"button primary":"button"} disabled={busy||disabled} onClick={onClick}>{text}</button>;
  const link=(text:string,href:string)=><a className="button" href={href}>{text}</a>;
  function render(title:string,subtitle:string,icon:GlyphName,heading:string,note:string,tip:string,
    body:ReactNode,related:ReactNode,step=0){
    return <div ref={ref}>
      <BackupFrame {...{title,subtitle,step,note,tip}} warning={page==="key"}
        related={related&&<FlowPanel title="Related actions">{related}</FlowPanel>}>
        <section className="af-panel af-drive-content" aria-busy={busy}>
          <h2><span className="af-tile"><Glyph name={icon}/></span>{heading}</h2>
          {body}
          {feedback}
        </section>
      </BackupFrame>
    </div>;
  }

  if(page==="waiting")return render("Finish connecting Google","Complete sign-in in your browser, then return to AssetFlow.",
    "archive","Waiting for Google","Sign in with Google","Enter your Google password only on Google’s sign-in page. AssetFlow does not need it.",<>
      <Facts rows={[["Google account","Choose in your browser"],["Access requested","Files used with AssetFlow"],["Upload","Waiting for confirmation"]]}/>
      <div className="actions">{action("Continue after sign-in",()=>void refresh(),true)}{action("Cancel",cancel)}</div>
    </>,<>
      <FlowRow icon="monitor" title="Browser did not open" detail="Check sign-in settings" onClick={()=>explain(!help)}/>
      {help&&<p>Cancel, allow the sign-in window and start again. Check the desktop client details with your administrator.</p>}
    </>,3);
  if(page==="failed")return render("Connection cancelled","No files were uploaded. Your local backup schedule has not changed.",
    "archive","Google Drive is off","Need permission?","If your organisation blocks Google Drive, contact your administrator. You can continue using local backups.",<>
      <Facts rows={[["Google access","Not granted"],["Upload queue","Not started"]]}/>
      <p role="alert">{auth?.message}</p>
      <div className="actions">{action("Try again",()=>void act({action:"cancel"},()=>{reset();go("connect");}),true)}
        {action("Use local backups",cancel)}</div>
    </>,null);
  if(page==="review"&&auth)return render("Review automatic backups","Check the destination before the first encrypted copy leaves this computer.",
    "archive","Ready to back up","First backup","AssetFlow will create a local copy, encrypt it, upload it and check the upload. Keep your backup password safe.",<>
      <Facts rows={[["Account",auth.email],["Folder",status.folder],["Contents","Database, photos and files"],
        ["Schedule",auth.plan.weekdays.map(d=>days[d]).join(", ")+" · "+auth.plan.time+" "+auth.plan.zone],
        ["Copies kept",status.policy.localKeep+" local · "+status.policy.driveKeep+" in Drive"],["Encryption","On"]]}/>
      <div className="actions">{action("Enable and back up now",()=>void act({action:"confirm",reviewId:auth.reviewId},reset),true,!auth.reviewId)}
        {action("Change schedule",()=>void act({action:"cancel"},()=>{setPlan(auth.plan);go("connect");}))}</div>
    </>,<>
      <FlowRow icon="people" title="Choose another account" detail="Restart the connection" onClick={cancel}/>
      {stop}
    </>,4);
  if(page==="client")return render("Google sign-in setup","Advanced settings for a host without a configured Google sign-in application.",
    "archive","Google application","For the host administrator","Use an authorised desktop OAuth client for this installation. See the Google Drive setup guide in the project documentation.",<>
      <Facts rows={[["Installed build","Sign-in details required"]]}/>
      <form onSubmit={e=>{
        e.preventDefault();
        if(!busy)void act({action:"client",...client},()=>setClient(emptyKey));
      }}>
        <label className="field">Client ID<input autoComplete="off" required spellCheck={false} value={client.clientId}
          onChange={e=>setClient({...client,clientId:e.target.value})}/></label>
        <label className="field">Client secret<input type="password" autoComplete="off" required value={client.clientSecret}
          onChange={e=>setClient({...client,clientSecret:e.target.value})}/></label>
        <div className="actions"><button type="submit" className="button primary" disabled={busy}>Save and connect</button>{action("Back",cancel)}</div>
      </form>
    </>,stop);
  if(page==="key")return render("Protect your backups","This password will unlock the backup on a new computer. Keep it somewhere safe.",
    "archive","Encrypt before upload","Keep a separate copy","This is different from your Google password. Without it you cannot open an encrypted copy on a new device.",<>
      <Facts rows={[["Account","Choose at sign-in"],["Google Drive folder",status.folder]]}/>
      <form onSubmit={e=>{e.preventDefault();if(ready&&!busy){acknowledge(true);go("plan");}}}>
        <label className="field">Backup password<input type="password" required minLength={10} maxLength={1024} autoComplete="new-password" aria-describedby="drive-hint"
          value={password.password} onChange={e=>setPassword({...password,password:e.target.value})}/></label>
        <small id="drive-hint">Use at least 10 characters. Keep older passwords for older copies.</small>
        <label className="field">Confirm backup password<input type="password" required maxLength={1024} autoComplete="new-password"
          value={password.confirm} onChange={e=>setPassword({...password,confirm:e.target.value})}/></label>
        {password.confirm&&password.password!==password.confirm&&<p role="alert">The passwords do not match.</p>}
        <div className="actions"><button type="submit" className="button primary" disabled={busy||!ready}>I saved my password</button>{action("Back",cancel)}</div>
      </form>
    </>,<>{stop}{status.client?.from==="settings"&&<FlowRow icon="key" title="Change the sign-in key"
      onClick={()=>{if(!busy&&window.confirm("Remove this sign-in key and enter a replacement?"))void act({action:"forgetClient"},reset);}}/>}</>,1);
  if(page==="plan")return render("Choose a backup schedule","Choose when AssetFlow makes local copies and sends an encrypted copy to Drive.",
    "archive","Automatic backups","If the host is offline","Missed runs are checked at startup. No upload starts until you confirm the Google account and schedule.",<>
      <BackupSchedule plan={plan} setPlan={setPlan}/>
      <Facts rows={[["Automatic copies kept on this host",status.policy.localKeep],["Automatic copies kept in Drive",status.policy.driveKeep]]}/>
      <div className="actions">{action("Sign in with Google",()=>{
        if(!saved||!ready)return;
        void act({action:"start",...password,saved,plan},result=>{
          setPassword(emptyPassword);
          if(result.url)window.open(result.url,"_blank","noopener");
        });
      },true,!saved||!ready||!plan.time||!plan.weekdays.length)}
        {action("Back",()=>{acknowledge(false);go("connect");})}</div>
    </>,stop,2);
  const weekdays=defaultPlan(status.policy).weekdays;
  return render("Set up Google Drive","Keep a second, encrypted copy of your records in a Google account you control.",
    "upload","Add a backup destination","Private by default","Nothing is uploaded until you approve access and confirm the first backup. Local backups continue without internet.",<>
      <ol><li>Choose a separate backup password</li><li>Set a schedule and connect your Google account</li><li>Review the destination and start the first copy</li></ol>
      <Facts rows={[["Local backups",(weekdays.length===7?"Daily":weekdays.map(d=>days[d]).join(", "))+" · "+status.policy.localKeep+" automatic copies"],
        ["Google Drive","Not connected"]]}/>
      <div className="actions">{action("Connect Google Drive",()=>{reset();go("connect");},true)}{link("Keep local only",settings)}</div>
    </>,<>
      <FlowRow icon="check" title="Already connected?" detail="View your backup status" href={overview}/>
      <FlowRow icon="undo" title="Restore from a file" detail="View recovery instructions" href={historyURL}/>
      <FlowRow icon="info" title="Sign-in unavailable?" detail="One-time host configuration" onClick={()=>explain(!help)}/>
      {help&&<p>Use a Google desktop client for this installation. Connect Google Drive will ask for its details if none are installed.</p>}
    </>);
}
