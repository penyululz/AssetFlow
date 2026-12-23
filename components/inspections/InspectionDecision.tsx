"use client";
import {useContext,useEffect,useRef,useState,type ReactNode} from "react";
import type {RevisionMeta,WeekReport} from "@/lib/client/types";
import {formatDate,formatDateTime} from "@/lib/client/format";
import {FlowHeading,Glyph} from "../ui/FlowUI";
import {WorkspaceHelp} from "../shell/WorkspaceNav";

type Props={
  meta:RevisionMeta;report:WeekReport;waiting:boolean;busy:boolean;comment:string;change:(value:string)=>void;
  problem:ReactNode;decide:(decision:"approved"|"returned")=>Promise<void>;children:ReactNode;
};
export function InspectionDecision({meta,report,waiting,busy,comment,change,problem,decide,children}:Props){
  const help=useContext(WorkspaceHelp);
  const [correction,show]=useState(false);
  const [writing,write]=useState(!!comment);
  const root=useRef<HTMLDivElement>(null);
  const body=useRef<HTMLDivElement>(null);
  const returning=waiting&&correction;
  const title=returning?"Return for correction":waiting?"Review submission":meta.decision==="returned"?"Report returned":"Report approved";
  useEffect(()=>{
    window.scrollTo(0,0);
    root.current?.querySelector("h1")?.focus({preventScroll:true});
  },[title]);
  function readReport(){
    const evidence=body.current?.querySelector<HTMLElement>(".report");
    evidence?.focus({preventScroll:true});
    evidence?.scrollIntoView({block:"start"});
  }
  const a=report.availability;
  const message=returning?"The technician receives the comment and can submit a corrected revision. The first report remains available.":
    waiting?"The submitter cannot approve their own work on the shared workspace. Review the evidence before confirming.":
    meta.decision==="returned"?meta.submittedBy+" sees your comment in the weekly inspection, corrects the results and submits again. The new revision then appears in Reviews.":
    "The approved revision stays unchanged when equipment details are edited later.";
  return <div className="af-inspection-decision" ref={root}>
    <div className="af-wizard af-week af-review-state">
    <FlowHeading kicker={"Inspections  /  "+meta.lab} title={title}
      subtitle={returning?"Review report":waiting?undefined:"2/2  Review complete"}
      action={waiting&&!returning&&<a className="ws-action" href={"/reports?lab="+meta.labId+"&review=1"}>Back to reviews</a>}/>
    {waiting&&!returning&&<div className="af-meter">
      <strong>Inspection review</strong><span>Step 1 of 2</span><div><i data-done="true"/><i/></div>
    </div>}
    <div className="af-panels">
      {!waiting?<section className="af-panel af-receipt" data-testid="decision" role="status">
        <span className="af-tile"><Glyph name="check26"/></span>
        <h2>{meta.decision==="returned"?"Sent back for correction":"Weekly report approved"}</h2>
        <dl><div><dt>Reference</dt><dd>{meta.ref}</dd></div>
          <div><dt>Reviewer</dt><dd>{meta.reviewer}</dd></div>
          <div><dt>Revision</dt><dd>{meta.revision}</dd></div></dl>

        <div className="actions">
          <button type="button" className="af-primary" onClick={readReport}>View report</button>
          <a className="button" href={"/reports?lab="+meta.labId+"&review=1"}>Back to reviews</a>
        </div>
      </section>:<section className="af-panel">
        <h2>{returning?"What needs correcting?":"Check the submitted results"}</h2>
        {returning?<dl><div><dt>Reference</dt><dd>{meta.ref}</dd></div></dl>:<>
          <dl>
            <div><dt>Submitted by</dt><dd>{meta.submittedBy}</dd></div>
            <div><dt>Week ending</dt><dd>{formatDate(meta.weekEnding)}</dd></div>
            <div><dt>Checked</dt><dd>{a.checkedUnits} of {a.eligibleUnits}</dd></div>
            <div><dt>Carried forward</dt><dd>{a.carriedUnits??0}</dd></div>
          </dl>
          <div className="af-advice"><Glyph name="info"/><span><strong>Review the exceptions</strong>
            {report.summary.headline}</span></div>
          <div className="ws-row af-review-links">
            <button type="button" className="af-text" onClick={readReport}>Open full report</button>
            {!writing&&!comment&&<button className="af-text" type="button" onClick={()=>write(true)}>Add a comment</button>}
          </div>
        </>}
        {(returning||writing||comment)&&<div className="ws-field af-review-comment">
          <label className="label" htmlFor="review-comment">Comment</label>
          <textarea id="review-comment" value={comment} rows={1} disabled={busy}
            onChange={e=>change(e.target.value)} aria-describedby="comment-hint"/>
          <span className={returning&&comment.trim()?"visually-hidden":"hint"} id="comment-hint">{returning?"Say what needs changing.":"Optional. This comment will be sent with your decision."}</span>
        </div>}
        {returning&&<dl><div><dt>Return to</dt><dd>{meta.submittedBy}</dd></div></dl>}
        {problem}
        <div className="actions">
          {returning?<><button type="button" className="af-primary" disabled={busy||!comment.trim()} onClick={()=>void decide("returned")}>
            Return to technician</button>
            <button type="button" className="button" disabled={busy} onClick={()=>show(false)}>Cancel</button></>:
            <><button type="button" className="af-primary" disabled={busy} onClick={()=>void decide("approved")}>Approve report</button>
              <button type="button" className="button" disabled={busy} onClick={()=>show(true)}>Return for correction</button></>}
        </div>
      </section>}
      <aside className="af-panel"><Glyph name={waiting?"info24":"clipboard24"}/><h2>{waiting?"Good to know":"What happens next"}</h2>
        <p>{message}</p>
        {!waiting&&<p>{meta.decision==="returned"?"Returned":"Approved"} {meta.reviewedAt&&formatDateTime(meta.reviewedAt)}{meta.comment&&" · "+meta.comment}</p>}
        <button type="button" className="af-text af-wide" onClick={help}>Help centre</button>
      </aside>
    </div>
    </div>
    <div ref={body} tabIndex={-1} className="af-revision-body">{children}</div>
  </div>;
}
