"use client";

import type {ReactNode} from "react";
import {FlowBrand, FlowHeading, Glyph} from "../ui/FlowUI";

const pages=["drive","history","overview","details","options","pause","disconnect","upload","change"] as const;
export type BackupPage=typeof pages[number];
export const backupPage=(value:string|null)=>pages.find(page=>page===value);
export const uploadURL=(id?:string)=>"/settings?backups=upload"+(id?"&copy="+encodeURIComponent(id):"");
export const settings="/settings?view=local";
export const historyURL="/settings?backups=history";
export const overview="/settings?backups=overview";
export const options="/settings?backups=options";
const labels=["Protect","Schedule","Connect","Review"];

export function Facts({rows}:{rows:[string,ReactNode][]}){
  return <dl>{rows.map(([key,value])=><div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>;
}

export function BackupFrame({title,subtitle,note,tip,warning,success,related,children,step=0,privateView}:{
  title:string;subtitle:string;note:string;tip:string;warning?:boolean;success?:boolean;related:ReactNode;children:ReactNode;step?:number;
  privateView?:{controls:ReactNode;overview:()=>void;history:()=>void};
}){
  const back=privateView?"/settings":settings;
  return <div className="af-drive" data-testid={privateView?"backup-health":"settings-google"} data-private-view={!!privateView}>
    <header>
      <a href={back}><FlowBrand/></a>
      <nav aria-label="Backup centre">
        {privateView?<><button className="button" type="button" onClick={privateView.overview}>Drive overview</button>
          <button className="button" type="button" onClick={privateView.history}>View history</button>
          <a className="button" href={back}><Glyph name="gear"/>Settings</a></>:<>
        {title!=="Google Drive backups"&&<a href={overview}>Drive overview</a>}
        {title!=="Backup history"&&<a href={historyURL}>Backup history</a>}
        <a className="button" href={options}><Glyph name="gear"/>Backup settings</a></>}
      </nav>
      <a className="af-drive-settings" href={back}>Settings</a>
    </header>
    <main>
      <div>
        <FlowHeading title={title} subtitle={subtitle} kicker={privateView?"Backups  /  Status only":"Settings  /  Backups and recovery"}/>
        {step>0&&<div className="af-drive-steps">
          <strong>Step {step} of 4</strong>
          {labels.map((label,i)=><span key={label} data-done={i<step} aria-current={i+1===step?"step":undefined}>{label}</span>)}
          <progress value={step} max={4} aria-label="Backup setup"/>
        </div>}
      </div>
      <div className="af-panels">
        {children}
        <aside className="af-stack">
          <div className="af-local-info" data-warning={!!warning} data-success={!!success}>
            <Glyph name={warning?"warning":success?"check":"info"}/>
            <span className="af-copy"><strong>{note}</strong><small>{tip}</small></span>
          </div>
          {related}
        </aside>
      </div>
      {title!=="Google Drive backups"&&(privateView?<button className="button af-drive-overview" type="button" onClick={privateView.overview}>Drive overview</button>:
        <a className="button af-drive-overview" href={overview}>Drive overview</a>)}
      <footer><a href={back}>Back to settings</a>{privateView?<div className="actions">{privateView.controls}</div>:<span>AssetFlow  /  Backup centre  ·  This PC</span>}</footer>
    </main>
  </div>;
}
