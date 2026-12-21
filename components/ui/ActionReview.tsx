"use client";
import {useContext,useEffect,useRef,type ReactNode} from "react";
import {WorkspaceHelp} from "../shell/WorkspaceNav";
import {FlowHeading,Glyph} from "./FlowUI";
import {Button} from "./WorkspaceUI";

export function ActionReview({kicker,title,question,children,summary,effect,next,action,keep,accept,cancel,busy,feedback}:{
  kicker:string;title:string;question:string;children:ReactNode;summary:string;effect:string;next:string;
  action:string;keep:string;accept:()=>void;cancel:()=>void;busy:boolean;feedback:ReactNode;
}){
  const help=useContext(WorkspaceHelp);
  const root=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    root.current?.querySelector("h1")?.focus({preventScroll:true});
    window.scrollTo(0,0);
  },[]);
  return <div ref={root} className="af-wizard af-decision">
    <FlowHeading kicker={kicker} title={title} subtitle="Attention required"/>
    <div className="af-panels">
      <section className="af-panel">
        <span className="af-tile"><Glyph name="warning"/></span>
        <h2>{question}</h2>
        <dl>{children}</dl>
        <div className="af-advice af-success"><Glyph name="check"/><span><strong>{summary}</strong>{effect}</span></div>
        {feedback}
        <div className="ws-row">
          <Button disabled={busy} className="af-danger" onClick={accept}>{action}</Button>
          <Button disabled={busy} onClick={cancel}>{keep}</Button>
        </div>
      </section>
      <aside className="af-panel"><Glyph name="clipboard"/><h2>What happens next</h2>
        <p>{next}</p><button type="button" className="af-text af-wide" onClick={help}>Help centre</button>
      </aside>
    </div>
  </div>;
}
