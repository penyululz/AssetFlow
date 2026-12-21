"use client";

import {HelpLink} from "../shell/WorkspaceNav";
import {useEffect,useRef,useState} from "react";
import type {Checkout} from "@/lib/server/movements/checkouts";
import {FlowHeading,Glyph} from "../ui/FlowUI";
import {Button,Confirm,Field} from "../ui/WorkspaceUI";
import {useWorkspaceWrite} from "../shell/WorkspaceData";

export type ReturnReceipt={loan:Checkout;quantity:number;action:"return"|"found"|"lost";damaged:boolean};
type Props={site:string;loan:Checkout;repair:boolean;loss:boolean;cancel:()=>void;
  reportLoss:()=>void;finish:(receipt:ReturnReceipt)=>void};

export function ReturnEquipment({site,loan:c,repair,loss,cancel,reportLoss,finish}:Props){
  const {save,feedback,busy}=useWorkspaceWrite<{checkout:Checkout}>();
  const [qty,edit]=useState(String(c.outstanding));
  const [note,describe]=useState("");
  const [place,locate]=useState("");
  const [damaged,mark]=useState(false);
  const [received,check]=useState(false);
  const [incomplete,flag]=useState(false);
  const quantity=Number(qty);
  const reason=loss?[note.trim(),place.trim()?"Last known place: "+place.trim():""].filter(Boolean).join(" · "):
    [note.trim(),c.included&&received?(c.included.length>200?"All listed accessories received":"Received: "+c.included):incomplete?"Accessories missing":""].filter(Boolean).join(" · ");
  const invalid=!Number.isInteger(quantity)||quantity<1||quantity>c.outstanding||reason.length>500;
  const all=quantity===c.outstanding;
  const missing=!!c.included&&all&&!received&&!(incomplete&&note.trim());
  const root=useRef<HTMLDivElement>(null);
  useEffect(()=>{root.current?.querySelector("h1")?.focus({preventScroll:true});window.scrollTo(0,0);},[]);
  const submit=(action:ReturnReceipt["action"])=>{
    const ref={id:c.id,expectedVersion:c.version,note:reason};
    const done=({checkout}:{checkout:Checkout})=>finish({loan:checkout,quantity,action,damaged});
    if(action==="return")save("checkout.return",{...ref,quantity,damaged},done);
    else save("checkout.recover",{...ref,disposition:action},done);
  };
  return <div ref={root} className="af-wizard af-handover af-return" data-loss={loss} data-testid="custody">
    <FlowHeading kicker={"Loans  /  "+site} title={loss?"Report a loss":"Return equipment"} subtitle={loss?"Attention required":"Equipment return"}/>
    <div className="af-panels">
      <section className="af-panel">
        {loss&&<span className="af-tile"><Glyph name="warning"/></span>}
        <h2>{loss?"Report a missing item":"Check the returned items"}</h2>
        <dl>
          {loss?<div><dt>Loan</dt><dd>{c.tag} · {c.ref}</dd></div>:<>
            <div><dt>Equipment</dt><dd>{c.itemName}</dd></div>
            <div><dt>Asset tag</dt><dd>{c.tag}</dd></div>
          </>}

        </dl>
        {c.acceptance==="declined"&&<p>Receipt disputed · {c.acceptanceNote}</p>}
        {loss?<><Field label="Units missing" type="number" value={c.outstanding} readOnly/>
          <Field label="Reason" required maxLength={500} value={note} onChange={e=>describe(e.target.value)}/>
          <Field label="Last known place" maxLength={160} value={place} onChange={e=>locate(e.target.value)}/>
        </>:<>
          <Field label="Quantity returned" type="number" min={1} max={c.outstanding} value={qty} onChange={e=>edit(e.target.value)}/>
          {repair&&<label className="ws-field">Condition
            <select value={damaged?"damaged":"working"} onChange={e=>mark(e.target.value==="damaged")}>
              <option value="working">Working</option><option value="damaged">Damaged</option>
            </select>
          </label>}
          {c.included&&<label className="af-choice"><input type="checkbox" checked={received} onChange={e=>{check(e.target.checked);flag(false);}}/>
            <span className="af-copy"><strong>{c.included} received</strong><small>Confirm all accessories before closing this loan.</small></span></label>}
          {c.included&&!received&&<label className="af-choice"><input type="checkbox" checked={incomplete} onChange={e=>flag(e.target.checked)}/>
            <span className="af-copy"><strong>Accessories missing</strong><small>List missing accessories in the note. Only report a loss if the equipment itself is missing.</small></span></label>}
          <Field label="Return or recovery note" required={damaged||incomplete} maxLength={500} value={note} onChange={e=>describe(e.target.value)}/>
          <button className="af-text" type="button" disabled={busy} onClick={reportLoss}>Report missing equipment</button>
        </>}
        {reason.length>500&&<p role="alert">Shorten the combined note to 500 characters.</p>}
        <div className="ws-row">
          {loss?<Confirm title="Record loss" disabled={busy||invalid||!note.trim()} accept={()=>submit("lost")}>
            <p>Write off all {c.outstanding} outstanding units of {c.tag}? This removes them from availability.</p>
          </Confirm>:<>
            <Confirm title="Record return" disabled={busy||invalid||missing||((damaged||incomplete)&&!note.trim())} accept={()=>submit("return")}>
              <p>Received {quantity} of {c.tag}? {damaged?"This opens a repair and pauses further loans.":""}</p>
            </Confirm>
            {(!damaged&&note.trim()||c.acceptance==="declined")&&<Confirm title="Record recovery"
              disabled={busy||invalid||missing||damaged||!all||!note.trim()} accept={()=>submit("found")}>
              <p>All {c.outstanding} units of {c.tag} were found and checked?</p>
            </Confirm>}
          </>}
          <Button disabled={busy} onClick={cancel}>Cancel</Button>
        </div>
        {feedback}
      </section>
      <aside className="af-panel"><Glyph name={loss?"clipboard":"info"}/><h2>{loss?"What happens next":"Good to know"}</h2>
        <p>{loss?"A loss writes off all outstanding units. Record any partial return first. This action stays in the audit history.":
          "For a partial return, enter only the units received. The remaining units stay on loan. For a recovery, note where the equipment was found and who checked it."}</p>
        <p>{c.recipient} · {c.outstanding} still out of {c.quantity} · {c.ref}</p>
        <HelpLink/>
      </aside>
    </div>
  </div>;
}

export function ReturnRecorded({receipt,site,close,next}:{receipt:ReturnReceipt;site:string;close:()=>void;next:()=>void}){
  const {loan,quantity,action,damaged}=receipt;
  const lost=action==="lost";
  const root=useRef<HTMLDivElement>(null);
  useEffect(()=>{root.current?.querySelector("h1")?.focus({preventScroll:true});window.scrollTo(0,0);},[]);
  return <div ref={root} className="af-wizard af-handover" data-testid="custody">
    <FlowHeading kicker={"Loans  /  "+site} title={lost?"Loss recorded":action==="found"?"Recovery recorded":"Return recorded"}
      subtitle={loan.outstanding?"Partial return":lost?"Loan closed":"Return complete"}/>
    <div className="af-panels">
      <section className="af-panel">
        <span className="af-tile"><Glyph name="check"/></span>
        <h2>{loan.itemName} {lost?"written off":action==="found"?"recovered":"returned"}</h2>
        <dl>
          <div><dt>Equipment</dt><dd>{loan.tag}</dd></div>
          <div><dt>{lost?"Lost":"Received"}</dt><dd>{quantity} of {loan.quantity}</dd></div>
          <div><dt>Outstanding</dt><dd>{loan.outstanding} still out</dd></div>
          {!lost&&<div><dt>Condition</dt><dd>{damaged?"Damage reported":"No damage reported"}</dd></div>}
        </dl>
        <div className="ws-row"><Button primary onClick={close}>Back to loans</Button><Button onClick={next}>Next return</Button></div>
      </section>
      <aside className="af-panel"><Glyph name="clipboard"/><h2>What happens next</h2>
        <p>{loan.outstanding?"Keep the remaining units on loan.":lost?"These units are no longer available.":damaged?"Follow the repair before lending the equipment again.":"This loan is closed. Check availability before lending the equipment again."}</p>
        <HelpLink/>
      </aside>
    </div>
  </div>;
}
