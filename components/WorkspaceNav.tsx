"use client";
import { createContext, useContext, useEffect } from "react";

export const WorkspaceScanner=createContext<()=>void>(()=>{});
export const WorkspaceHelp=createContext<()=>void>(()=>{});

export type Section="inventory"|"maintenance"|"transfers";
export const WorkspaceSection=createContext<(section?:Section)=>void>(()=>{});
export function useWorkspaceSection(section?:Section){
  const select=useContext(WorkspaceSection);
  useEffect(()=>{
    if(!section)return;
    select(section);
    return ()=>select();
  },[section,select]);
}

/** The desktop help card link, 5:54 and 5:116. Phones open help from Menu. */
export function HelpLink(){
  const help=useContext(WorkspaceHelp);
  return <button type="button" className="af-text af-wide" onClick={help}>Help centre</button>;
}
