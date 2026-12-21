"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, definitelyRejected, newRequestId, post, read, write } from "@/lib/client/api";
import { Button, LoadFailed, Problem } from "../ui/WorkspaceUI";

// Keep protected data in the mounted session only. Never show results from an earlier selection.
export function useWorkspaceData<T>(url:string) {
  const [result,set] = useState<{url:string;data?:T;error?:string}>();
  const generation = useRef(0);
  const refresh = useCallback(async (background=false) => {
    const id = ++generation.current;
    try {
      const data = await read<T>(url,{background});
      if (generation.current===id) set({url,data});
    } catch (error) {
      if (generation.current===id) set({url,error:error instanceof ApiError ? error.message : "Reconnect and try again."});
    }
  },[url]);
  useEffect(()=>{
    void refresh();
    return ()=>{ generation.current++; };
  },[refresh]);
  const current=result?.url===url ? result : undefined;
  return {data:current?.data, refresh, fallback:current?.error ?
    <LoadFailed message={current.error} retry={()=>void refresh()}/> :
    <p role="status">Loading…</p>};
}

type Attempt<T> = {action:string;payload:unknown;id:string;onSaved:(result:T)=>void};

// Retry the exact reviewed request after a lost response or expired password confirmation.
export function useWorkspaceWrite<T=Record<string,unknown>>(onConflict?:()=>void) {
  const active = useRef(false);
  const [busy,setBusy] = useState(false);
  const [message,report] = useState("");
  const [held,hold] = useState<Attempt<T>>();
  const [recheck,verify] = useState(false);
  const password = useRef<HTMLInputElement>(null);
  async function send(request:Attempt<T>,confirm=false) {
    if (active.current) return;
    active.current=true;
    setBusy(true);
    report("");
    try {
      if (confirm && password.current) {
        const value=password.current.value;
        password.current.value="";
        await post("/api/auth/reauth",{password:value});
        verify(false);
      }
      const result=await write<T>(request.action,request.payload,request.id);
      hold(undefined);
      request.onSaved(result);
    } catch(error) {
      if(error instanceof ApiError&&error.code==="VERSION_CONFLICT"&&onConflict)onConflict();
      const needsPassword=error instanceof ApiError && ["REAUTH_REQUIRED","REAUTH_FAILED"].includes(error.code);
      hold(needsPassword || !definitelyRejected(error) ? request : undefined);
      verify(needsPassword || (confirm && !(error instanceof ApiError)));
      report(error instanceof ApiError ? error.issues.map(i=>(i.row===undefined?"":"Row "+(i.row+1)+" · ")+i.message).join(" ") || error.message : "Save unconfirmed. Reconnect and retry.");
    } finally { active.current=false; setBusy(false); }
  }
  return {
    save:(action:string,payload:unknown,onSaved:(result:T)=>void)=>{if(!held) void send({action,payload,id:newRequestId(),onSaved});},
    busy:busy || !!held,
    clearMessage:()=>{if(!held&&!busy)report("");},
    feedback:<>
      <Problem message={message}/>
      {held && <div className="ws-row">
        {recheck && <label className="ws-field">Confirm your password<input ref={password} type="password" autoComplete="current-password"/></label>}
        <Button disabled={busy} onClick={()=>void send(held,recheck)}>{recheck?"Confirm and save":"Retry save"}</Button>
        {recheck && <Button disabled={busy} onClick={()=>{hold(undefined);verify(false);report("");}}>Cancel</Button>}
      </div>}
    </>
  };
}
