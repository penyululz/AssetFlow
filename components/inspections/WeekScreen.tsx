"use client";

import {EquipmentEntry,type InspectionFocus} from "../assets/EquipmentEntry";
import {FlowHeading,Glyph,gaps} from "../ui/FlowUI";
import {WorkspaceHelp} from "../shell/WorkspaceNav";
import {WeeklyFinding} from "./WeeklyFinding";
import Link from "next/link";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useKept, useSaver, useSaveSettled } from "@/lib/client/save";
import { ApiError, newRequestId, read, write } from "@/lib/client/api";
import { formatDate, formatDateTime } from "@/lib/client/format";
import type { Condition, ObservedGroup, Presence, WeekRow, WeekView } from "@/lib/client/types";
import { rebalanceLoans } from "@/lib/domain/condition";
import { answered, blankGroup, choose, firstGroups, type ObservedDraft } from "@/lib/domain/observe";
import { locationLabel } from "@/lib/domain/whole-site";
import { nextFriday, previousFriday } from "@/lib/domain/weeks";
import { useManagement } from "../shell/AppShell";
import { Icon, type IconName } from "../ui/Icon";
import { Stepper } from "../assets/ItemFields";
import { ChecklistStep, MaintenanceStep, PreviewStep } from "./WeekSteps";

const STEPS = [
  [1, "Inspect"],
  [2, "Maintenance and incidents"],
  [3, "Checklists"],
  [4, "Preview and submit"],
] as const;

const PRESENCE: { value: Presence; label: string }[] = [
  { value: "present", label: "Present" },
  { value: "missing", label: "Missing" },
  { value: "loaned", label: "On loan" },
  { value: "under_repair", label: "Away for repair" },
];
const CONDITION: { value: Condition; label: string; icon: IconName; tone: string }[] = [
  { value: "working", label: "Working", icon: "check", tone: "good" },
  { value: "needs_repair", label: "Needs repair", icon: "wrench", tone: "warn" },
  { value: "not_working", label: "Not working", icon: "close", tone: "bad" },
  { value: "incomplete", label: "Incomplete", icon: "info", tone: "warn" },
  { value: "not_tested", label: "Not tested", icon: "clock", tone: "muted" },
];
const presenceLabel = (value: Presence) => PRESENCE.find((entry) => entry.value === value)!.label;
const conditionOf = (value: Condition) => CONDITION.find((entry) => entry.value === value)!;

const inspectionConditions = (["not_working","needs_repair","working","not_tested","incomplete"] as const).map(conditionOf);

type Draft = ObservedDraft;
const toDraft = (group: ObservedGroup) => ({ quantity: group.quantity, presence: group.presence, condition: group.condition, note: group.note ?? "" });

export function GroupSummary({ groups, total }: { groups: ObservedGroup[]; total: number }) {
  return (
    <span className="group-summary">
      {groups.map((group) => {
        const condition = conditionOf(group.condition);
        return (
          <span key={group.id} className="status-chip" data-tone={group.presence === "present" ? condition.tone : "warn"}>
            <Icon name={group.presence === "present" ? condition.icon : "warning"} size={16} />
            {total > 1 ? `${group.quantity} ` : ""}
            {group.presence === "present" ? condition.label : `${presenceLabel(group.presence)}${group.condition === "not_tested" ? "" : `, ${condition.label.toLowerCase()}`}`}
            {group.note ? `: ${group.note}` : ""}
          </span>
        );
      })}
    </span>
  );
}

export function WeekScreen({ labId, friday, initialStep=1, repairs=false, intake=false }: { intake?:boolean; repairs?:boolean; labId: string; friday: string; initialStep?:1|2|3|4 }) {
  const shell = useManagement();
  const canWrite = shell.summary.canAddItems;
  // Hosted, the week opens inside the workspace and back leads to the site's home.
  const weekHref = (week: string) => (shell.hosted ? `/inspections?lab=${labId}&week=${week}` : `/labs/${labId}/week/${week}`);
  const back = shell.hosted ? { href: `/?lab=${labId}`, label: "Home" } : { href: "/labs?view=inspections", label: "Inspections" };
  const [week, setWeek] = useState<WeekView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [onlyUnchecked, setOnlyUnchecked] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  useEffect(()=>{
    if(!shell.hosted||!week)return;
    const id=new URLSearchParams(location.search).get("item");
    if(!id)return;
    document.getElementById("inspect-"+id)?.focus();
  },[shell.hosted,!!week]);
  const [active,selectItem]=useState<string>();
  const [assessment,assess]=useState<string>();
  const returnTo=useRef<string|undefined>(undefined);
  useEffect(()=>{
    if(!assessment&&returnTo.current){
      document.getElementById("assessment-"+returnTo.current)?.focus();
      returnTo.current=undefined;
    }
  },[assessment]);
  const [step, setStep] = useState<1 | 2 | 3 | 4>(initialStep);
  const help=useContext(WorkspaceHelp);
  const root=useRef<HTMLDivElement>(null);
  const previousStep=useRef(step);
  const previousItem=useRef(active);
  useEffect(()=>{
    if(shell.hosted&&(previousStep.current!==step||previousItem.current!==active)){
      window.scrollTo(0,0);
      root.current?.querySelector("h1")?.focus({preventScroll:true});
    }
    previousStep.current=step;
    previousItem.current=active;
  },[step,active,shell.hosted]);
  const inspectionId = useRef<string | null>(null);

  const loads = useRef(0);
  const load = useCallback(async () => {
    // Only the newest answer is used: a slow one for another lab or week, or an older one for this week, is dropped.
    const mine = ++loads.current;
    try {
      const view = await read<WeekView>(`/api/labs/${labId}/week/${friday}`);
      if (mine !== loads.current) return;
      inspectionId.current = view.inspection?.id ?? null;
      setWeek(view);
      setError(null);
    } catch (failure) {
      if (mine !== loads.current) return;
      setError(failure instanceof ApiError ? (failure.issues[0]?.message ?? failure.message) : "AssetFlow did not answer.");
    }
  }, [labId, friday]);
  useEffect(() => void load(), [load]);
  // A result saved by a form that was closed and opened again while it was saving still shows up here.
  useSaveSettled(load);

  /** The week's inspection record is created the first time something is recorded; no separate "start" step. */
  const ensureInspection = useCallback(async () => {
    if (inspectionId.current) return inspectionId.current;
    const opened = await write<{ inspection: { id: string } }>("inspection.open", { labId, weekEnding: friday }, newRequestId());
    inspectionId.current = opened.inspection.id;
    return opened.inspection.id;
  }, [labId, friday]);

  async function confirmSelected() {
    if (selected.size === 0 || confirming) return;
    setConfirming(true);
    try {
      // Each item goes with the result count this screen last saw, so a result someone else has just recorded is not replaced unseen.
      const items = [...selected].map((itemId) => {
        const row = week?.rows.find((entry) => entry.item.id === itemId);
        // The ids of the earlier result as it is shown on this screen: that result, and no other, is what gets confirmed.
        return { itemId, expectedRevision: row?.revision ?? 0, sourceObservationIds: (row?.previous?.groups ?? []).map((group) => group.id) };
      });
      await write("inspection.confirmUnchanged", { inspectionId: await ensureInspection(), items }, newRequestId());
      shell.toast({ message: `Confirmed ${selected.size} ${selected.size === 1 ? "item" : "items"} as unchanged.` });
      setSelected(new Set());
      await load();
    } catch (failure) {
      shell.toast({ message: failure instanceof ApiError ? failure.message : "Could not confirm whether that was saved. The list has been reloaded: check it before confirming again." });
      await load();
    } finally {
      setConfirming(false);
    }
  }

  if (error && !week) {
    return (
      <div className="stack-lg">
        <p className="notice">
          <Icon name="info" /> {error}
          <button type="button" className="button quiet" onClick={() => void load()}>
            Try again
          </button>
        </p>
        <Link href={back.href}>Back to {back.label}</Link>
      </div>
    );
  }
  if (!week) return <div className="skeleton" role="status" aria-busy="true" aria-label="Loading the week" />;

  const locked = week.inspection !== null && week.inspection.status !== "draft" && week.inspection.status !== "returned";
  const editable = canWrite && !locked;
  const eligible = week.rows.filter((row) => !row.departed && !row.current && row.previous?.canConfirm);
  const shown = onlyUnchecked ? week.rows.filter((row) => row.uncheckedQuantity > 0) : week.rows;
  const percent = week.progress.units ? Math.round((week.progress.checkedUnits / week.progress.units) * 100) : 0;

  const stepNav=<nav className="steps" aria-label="Steps of the weekly report">
    <ol>
      {STEPS.map(([number, label]) => (
        <li key={number}>
          <button type="button" aria-current={step === number ? "step" : undefined} onClick={() => setStep(number)}>
            <span className="step-number">{number}</span>
            <span>{label}</span>
          </button>
        </li>
      ))}
    </ol>
    <p className="muted">
      Step {step} of 4. Go through the steps in any order. Each result has its own Save button. Unsaved ones are marked and kept while you move between steps.
    </p>
  </nav>;
  const assessed=shell.hosted&&step===1&&assessment?week.rows.find(r=>r.item.id===assessment&&r.current&&!r.departed):undefined;
  if(assessed&&week.inspection)return <WeeklyFinding key={assessed.item.id} item={assessed.item} site={week.lab.name} lab={labId}
    inspection={week.inspection} editable={editable} refresh={load} close={()=>{returnTo.current=assessed.item.id;assess(undefined);}}/>;
  const entry=editable&&shell.hosted&&step===1&&active?week.rows.find(r=>r.item.id===active&&!r.departed):undefined;
  if(entry){
    const available=week.rows.filter(r=>!r.departed);
    const at=available.indexOf(entry);
    const next=[...available.slice(at+1),...available.slice(0,at)].find(r=>r.uncheckedQuantity>0&&!r.current);
    const focus:InspectionFocus={week,intake,step:setStep,select:id=>selectItem(current=>current===entry.item.id?id:current),next:next?.item.id,previous:available[at-1]?.item.id};
    return <div className="af-stack" ref={root}>
      <EquipmentEntry row={entry} focus={focus}>
        <ul className="af-entry-list" data-testid="inspect-list">
          <InspectRow labId={labId} key={entry.item.id} row={entry} inspection={week.inspection} weekKey={labId+":"+friday}
            editable selected={false} onSelect={()=>{}} ensureInspection={ensureInspection} onSaved={load} focus={focus}/>
        </ul>
      </EquipmentEntry>
      {entry.item.tracking==="group"&&<details><summary>All inspection steps</summary>{stepNav}</details>}
    </div>;
  }
  const stepProps={labId,friday,editable,ensureInspection,goTo:setStep,onChanged:()=>void load()};
  const form=step===2?<MaintenanceStep {...stepProps} repairs={repairs}/>:step===3?<ChecklistStep {...stepProps}/>:step===4?<PreviewStep {...stepProps}/>:null;
  if(shell.hosted&&step!==1){
    const sent=step===4&&week.inspection?.status==="submitted";
    const title=sent?"Inspection submitted":step===2?"Maintenance and incidents":step===3?"Site checklist":locked?"Inspection report":"Review inspection";
    const advice=step===2?"Only work that belongs to the reporting week appears in the saved report. Review open issues before proceeding.":
      step===3?"Record a reason for failed or inapplicable checks. Correct issues before submitting where possible.":
      "A submitted report saves an exact copy of these results. You can return to any earlier step before submitting.";
    return <div className="af-wizard af-week af-review-state" data-step={step} ref={root}>
      <FlowHeading title={title} kicker={"Inspections  /  "+week.lab.name} subtitle={sent?"Report submitted":undefined}/>
      {!sent&&stepNav}
      {locked&&step!==4&&<p className="notice plain">This report is locked. Open step 4 to see the submitted report.</p>}
      <div className="af-panels">
        <div className="af-stack">
          {form}

        </div>
        <aside className="af-panel">
          <Glyph name={sent?"clipboard24":"info24"}/><h2>{sent?"What happens next":"Good to know"}</h2>
          <p>{sent?"A different authorised person reviews the report. If they request a change, the next submission creates a new revision.":advice}</p>
          <button type="button" className="af-text af-wide" onClick={help}>Help centre</button>
        </aside>
      </div>
      {sent?<details><summary>Review inspection steps</summary>{stepNav}</details>:null}
    </div>;
  }
  return (
    <div className="stack-lg" ref={root}>
      {!shell.hosted&&<nav aria-label="Breadcrumb">
        <Link href={back.href} className="back-link">
          <Icon name="back" size={16} /> {back.label}
        </Link>
      </nav>}
      <header className="page-head">
        <div>
          {shell.hosted&&<p className="af-cap">{gaps("Inspections / "+week.lab.name)}</p>}
          <h1 tabIndex={-1}>Weekly inspection</h1>
          <p className="week-identity">
            <span className="tag plain">{week.ref}</span>
            <strong>
              {week.lab.code} – {week.lab.name}
            </strong>
            <span>Week ending Fri {formatDate(week.weekEnding)}</span>
          </p>
        </div>
        <div className="actions">
          <Link className="button small" href={weekHref(previousFriday(friday))}>
            <Icon name="back" size={16} /> Previous week
          </Link>
          <Link className="button small" href={weekHref(nextFriday(friday))}>
            Next week
          </Link>
        </div>
      </header>

      {locked && (
        <p className="notice plain">
          <Icon name="info" /> This week has been {week.inspection?.status === "approved" ? "approved" : "submitted"} and can no longer be changed here. See step 4 for the report.
        </p>
      )}

      {stepNav}
      {form}
      {step === 1 && (
      <>
      <section className="card progress-card" aria-labelledby="progress-title">
        <h2 id="progress-title" className="visually-hidden">
          Progress
        </h2>
        <p className="progress-text" data-testid="progress">
          <strong>
            {week.progress.itemsChecked} of {week.progress.items}
          </strong>{" "}
          items checked
          {week.progress.units !== week.progress.items && ` (${week.progress.checkedUnits} of ${week.progress.units} units)`}
          {week.progress.withIssues > 0 && (
            <>
              , <strong>{week.progress.withIssues}</strong> with issues
            </>
          )}
        </p>
        <div className="progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label="Units checked this week">
          <span style={{ width: `${percent}%` }} />
        </div>
        <div className="progress-tools">
          <label className="choice">
            <input type="checkbox" checked={onlyUnchecked} onChange={(event) => setOnlyUnchecked(event.target.checked)} />
            Show unchecked only
          </label>
          {editable && eligible.length > 0 && (
            <>
              <button type="button" className="button small" onClick={() => setSelected(new Set(selected.size === eligible.length ? [] : eligible.map((row) => row.item.id)))}>
                {selected.size === eligible.length ? "Clear selection" : `Select all ${eligible.length} that can be confirmed`}
              </button>
              <button type="button" className="button primary small" onClick={confirmSelected} disabled={selected.size === 0 || confirming}>
                {confirming ? "Confirming…" : `Confirm ${selected.size || ""} unchanged`.replace("  ", " ")}
              </button>
            </>
          )}
        </div>
      </section>

      {week.rows.length === 0 ? (
        <div className="empty">
          <Icon name="box" size={32} />
          <p>This site has no equipment or tools to inspect yet.</p>
          <Link className="button" href={`/inventory?lab=${labId}`}>
            Open its inventory
          </Link>
        </div>
      ) : shown.length === 0 ? (
        <div className="empty">
          <Icon name="check" size={32} />
          <p>Everything has been checked this week.</p>
        </div>
      ) : (
        <ul className="inspect-list" data-testid="inspect-list">
          {shown.map((row) => (
            <InspectRow
              key={row.item.id}
              labId={labId} intake={intake} assess={shell.hosted?()=>assess(row.item.id):undefined}
              startEntry={shell.hosted?()=>selectItem(row.item.id):undefined}
              row={row}
              weekKey={`${labId}:${friday}`} inspection={week.inspection}
              editable={editable && !row.departed}
              selected={selected.has(row.item.id)}
              onSelect={(on) => {
                const next = new Set(selected);
                if (on) next.add(row.item.id);
                else next.delete(row.item.id);
                setSelected(next);
              }}
              ensureInspection={ensureInspection}
              onSaved={load}
            />
          ))}
        </ul>
      )}
      <div className="actions">
        <button type="button" className="button primary" onClick={() => setStep(2)}>
          Next: maintenance and incidents
        </button>
      </div>
      </>
      )}
    </div>
  );
}

type Split={working:string;repair:string;fault:string};
function InspectRow({ labId, row, inspection, weekKey, editable, selected, onSelect, ensureInspection, onSaved,focus,startEntry,assess,intake }: { intake?:boolean;labId:string;assess?:()=>void;focus?:InspectionFocus;startEntry?:()=>void;row: WeekRow; inspection:{id:string;version:number}|null; weekKey: string; editable: boolean; selected: boolean; onSelect: (on: boolean) => void; ensureInspection: () => Promise<string>; onSaved: () => Promise<void> }) {
  const shell = useManagement();
  const { item } = row;
  const isGroup = item.tracking === "group";
  const [moreConditions,showMore]=useState(false);
  const out = row.checkedOut;
  // Not checked this week: nothing is chosen for the person. Only what the loan records already say is filled in.
  const start = (): Draft[] => (row.current ? row.current.groups.map(toDraft) : firstGroups(item.quantity, out));
  // Copied in only when asked for, with the On loan units brought in line with what is checked out now.
  const last = (): Draft[] => rebalanceLoans((row.previous?.groups ?? []).map(toDraft), Math.min(out, item.quantity));
  // An open, unsaved result is kept under the week and the item, so it is still there after visiting another step or page.
  const draftKey = `observe:${weekKey}:${item.id}`;
  const form = useKept<{ groups: Draft[]; base: number; split?:Split; detailed?:boolean } | null>(shell.user.id, draftKey, null);
  const saver = useSaver(shell.user.id, draftKey);
  const open = focus!==undefined || (!startEntry&&form.value!==null);
  const original=form.value?.groups??(focus?start():[]);
  // Only present, uncomplicated groups can use the two-count editor without losing information.
  const simple=!!focus&&isGroup&&(!out||!!form.value?.split)&&!form.value?.detailed&&
    original.every(g=>!g.presence&&!g.condition||g.presence==="present"&&(g.condition==="needs_repair"||g.condition==="working"&&!g.note))&&
    new Set(original.map(g=>g.condition)).size===original.length;
  const working=original.find(g=>g.condition==="working"),repair=original.find(g=>g.condition==="needs_repair");
  const split=form.value?.split??{working:String(working?.quantity??(repair?0:"")),repair:String(repair?.quantity??(working?0:"")),fault:repair?.note??""};
  const setSplit=(change:Partial<Split>)=>form.set({groups:original,base:form.value?.base??row.revision,split:{...split,...change}});
  const splitGroups:Draft[]=[
    {quantity:Number(split.working),condition:"working",presence:"present",note:""},
    {quantity:Number(split.repair),condition:"needs_repair",presence:"present",note:split.fault}
  ];
  const groups=simple?splitGroups.filter(g=>g.quantity>0):original;
  const setGroups = (next: Draft[]) => form.set({ groups: next, base: form.value?.base ?? row.revision, detailed:true });
  // Closing drops what was entered, unless a save of it is unsettled: then the form stays, so nothing that may have been saved is lost sight of.
  const close = () => {if(saver.discard(form))focus?.select();};
  // Someone else recorded this item after this form was opened. Their result is shown above; nothing is replaced until this person chooses to.
  const overtaken = open && !!form.value && form.value.base !== row.revision;
  const state = saver.busy ? "saving" : "idle";
  const total = groups.reduce((sum, group) => sum + group.quantity, 0);
  const over = total > item.quantity;
  const invalidSplit=simple&&(!/^\d*$/.test(split.working)||!/^\d*$/.test(split.repair)||
    (Number(split.repair)===0&&!!split.fault.trim()));
  const unanswered=!simple&&!answered(groups);
  const incomplete=simple?invalidSplit||total!==item.quantity:unanswered;
  const advance=!!focus?.next&&!isGroup&&!overtaken&&!row.current;
  // Warnings only: a result that disagrees with the checkouts can still be saved.
  const presentTotal = groups.filter((group) => group.presence === "present").reduce((sum, group) => sum + group.quantity, 0);
  const loanedTotal = groups.filter((group) => group.presence === "loaned").reduce((sum, group) => sum + group.quantity, 0);
  const presentWarning = presentTotal > item.quantity - out && out > 0;
  const loanedWarning = loanedTotal > out;
  const id = `inspect-${item.id}`;

  const patch = (index: number, change: Partial<Draft>) =>
    setGroups(
      groups.map((group, i) => {
        if (i !== index) return group;
        return choose(group, change);
      }),
    );

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (saver.busy || over || incomplete) return;
    // What is being submitted. Anything changed while the save is on its way makes a newer draft, which is kept, with the form open.
    const submitted = form.raw();
    const outcome = await saver.save("inspection.observe", async () => ({ inspectionId: await ensureInspection(), itemId: item.id, expectedRevision: row.revision, groups }));
    if (outcome.ok) {
      await onSaved();
      if(form.clearIf(submitted))focus?.select(advance?focus.next:undefined);
      return;
    }
    const code = outcome.failure instanceof ApiError ? outcome.failure.code : "";
    if (code === "VERSION_CONFLICT" || code === "EARLIER_SAVE") await onSaved(); // show what is saved now; the unsaved result stays in the form
  }
  const warnings = (
    <>
              {presentWarning && (
                <p className="balance-preview" role="status" data-testid="group-loan-warning-present">
                  <Icon name="warning" /> {out === 1 ? "1 checked out. Record it as On loan, or record its return first." : `${out} checked out. Record them as On loan, or record their return first.`}
                </p>
              )}
              {loanedWarning && (
                <p className="balance-preview" role="status" data-testid="group-loan-warning-loaned">
                  <Icon name="warning" /> {out === 0 ? "None checked out. Record the checkout, or correct this result." : `Only ${out} checked out. Record the checkout, or correct this result.`}
                </p>
              )}
    </>
  );
  return (
    <li id={"inspect-"+item.id} tabIndex={-1} className={focus?"af-current-entry":"card inspect-row"} data-checked={(row.uncheckedQuantity === 0 && row.overQuantity === 0) || undefined} data-item={item.tag}>
      {!focus&&<div className="inspect-head">
        {editable && !row.current && row.previous?.canConfirm && (
          <input type="checkbox" className="inspect-select" checked={selected} onChange={(event) => onSelect(event.target.checked)} aria-label={`Select ${item.name} ${item.tag} to confirm unchanged`} />
        )}
        <span className="tag">{item.tag}</span>
        <div className="inspect-name">
          <strong>{item.name}</strong>
          <span className="muted">{[isGroup ? `${item.quantity} units` : null, item.model, locationLabel(item)].filter(Boolean).join(", ")}</span>
        </div>
        {editable && (
          <button type="button" className={row.current ? "button small" : "button primary small"} onClick={()=>{
            if(open){close();return;}
            if(!form.value)form.set({groups:start(),base:row.revision});
            startEntry?.();
          }} aria-expanded={startEntry?undefined:open} aria-controls={startEntry?undefined:`${id}-form`} aria-label={`${startEntry&&form.value?"Resume":row.current ? "Change the result for" : "Record"} ${item.name} ${item.tag}`}>
            {startEntry&&form.value?"Resume":row.current?"Change":"Record"}
          </button>
        )}
      </div>}

      {(!focus||overtaken||row.current||row.previous)&&(row.current ? (
        <p className="inspect-result" data-testid="result">
          <GroupSummary groups={row.current.groups} total={item.quantity} />
          <span className="muted">
            Checked {formatDateTime(row.current.checkedAt)} by {row.current.checkedBy}
            {row.current.autoCarried ? ", carried over when the week was submitted, not re-checked" : row.current.carried ? ", confirmed unchanged" : ""}
            {row.uncheckedQuantity > 0 ? `. ${row.uncheckedQuantity} not checked yet` : ""}
          </span>
          {row.overQuantity > 0 && (
            <span className="status-chip" data-tone="bad">
              <Icon name="warning" size={16} /> {item.quantity + row.overQuantity} units were recorded, but this record now holds {item.quantity}. Record what is there now.
            </span>
          )}
          {row.departed && (
            <span className="status-chip" data-tone="warn">
              <Icon name="info" size={16} /> This item {row.departed} since it was checked. Its result stays in the report but is not counted.
            </span>
          )}
        </p>
      ) : (
        <p className="inspect-result" data-testid="result">
          <span className="status-chip" data-tone="muted">
            <Icon name="clock" size={16} /> Not checked this week
          </span>
          {row.previous ? (
            <span className="muted carried">
              Last checked {formatDate(row.previous.checkedAt)} (week ending {formatDate(row.previous.weekEnding)}): <GroupSummary groups={row.previous.groups} total={item.quantity} />
              {row.previous.newerAssessment
                ? `. Assessment ${row.previous.newerAssessment.ref} on ${formatDate(row.previous.newerAssessment.at)} is newer than this result, so it cannot be confirmed unchanged. Record what you find now.`
                : row.previous.loanChanged && (row.previous.complete ?? row.previous.canConfirm)
                  ? ". The number checked out has changed since this result. Record what you find now."
                  : row.previous.canConfirm
                    ? ". If it is not checked before the week is submitted, this result is carried over and marked as not re-checked."
                    : ". It does not cover every unit, so it cannot be carried over: record what is there now."}
            </span>
          ) : (
            <span className="muted">No earlier result.</span>
          )}
        </p>
      ))}

      {assess&&row.current&&!row.departed&&inspection&&!open&&<button type="button" className="af-text" id={"assessment-"+item.id} onClick={assess}>Assessment and evidence</button>}
      {editable && row.current && row.current.groups.some((entry) => entry.condition !== "working" || entry.presence !== "present") && !open && (
        <p>
          <Link href={shell.hosted && intake ? `/maintenance?lab=${labId}&item=${item.id}&issue=1` : shell.hosted ? `/inventory/${item.id}?lab=${labId}` : `/inventory/${item.id}?tab=work`}>Report an issue or create work for {item.tag}</Link>
        </p>
      )}
      {open && (
        <form onSubmit={save} onReset={event=>{event.preventDefault();if(saver.canDiscard)close();}} className={focus?"af-observations":"stack inset"} id={`${id}-form`} noValidate>
          {!row.current&&row.previous&&<div><button type="button" className={focus?"af-text":"button small"}
            onClick={()=>form.set({groups:last(),base:form.value?.base??row.revision})}>Same as last time</button></div>}
          {simple?<div className="af-stack">
            <label className="ws-field">Working<input type="number" min={0} max={item.quantity} value={split.working} onChange={e=>setSplit({working:e.target.value})}/></label>
            <label className="ws-field">Needs repair<input type="number" min={0} max={item.quantity} value={split.repair} onChange={e=>setSplit({repair:e.target.value})}/></label>
            <label className="ws-field">Fault<input type="text" maxLength={500} value={split.fault} onChange={e=>setSplit({fault:e.target.value})}/></label>
            {incomplete&&<p role="status" className="notice">{invalidSplit?
              "Enter whole counts. Only add a fault for units that need repair.":
              total+" of "+item.quantity+" units entered. Account for every unit before saving."}</p>}
            <div className="af-review-links">
              <button type="button" className="af-text" disabled={invalidSplit||!groups.length||state==="saving"}
                onClick={()=>setGroups(groups)}>Record another issue</button>
              {focus.previous&&<button type="reset" className="af-text" disabled={!saver.canDiscard}>Cancel</button>}
            </div>
          </div>:groups.map((group, index) => (
            <fieldset key={index} className="observe-group">
              <legend className={focus&&!isGroup?"visually-hidden":"label"}>{isGroup ? `Group ${index + 1}` : "What did you find?"}</legend>
              {isGroup && (
                <div className="field">
                  <label className="label" htmlFor={`${id}-q${index}`}>
                    How many units
                  </label>
                  <Stepper id={`${id}-q${index}`} value={group.quantity} min={1} onChange={(quantity) => patch(index, { quantity })} invalid={over} />
                </div>
              )}
              <fieldset className="segmented">
                <legend className="label">{focus?"Where is the equipment?":"Is it here?"}</legend>
                {PRESENCE.map((entry) => (
                  <label key={entry.value}>
                    <input type="radio" name={`${id}-p${index}`} checked={group.presence === entry.value} onChange={() => patch(index, { presence: entry.value })} />
                    <span>{entry.label}</span>
                  </label>
                ))}
              </fieldset>
              <fieldset className="segmented" disabled={group.presence === "missing"}>
                <legend className="label">{focus?"How is it working?":"Condition"}
                  {focus&&!isGroup&&group.condition!=="incomplete"&&<button type="button" className="af-text"
                    disabled={group.presence==="missing"} aria-expanded={moreConditions} onClick={()=>showMore(!moreConditions)}>
                    {moreConditions?"Fewer conditions":"More conditions"}
                  </button>}
                </legend>
                {(focus?inspectionConditions:CONDITION).filter(entry=>!focus||isGroup||moreConditions||group.condition==="incomplete"||entry.value!=="incomplete").map((entry) => (
                  <label key={entry.value}>
                    <input type="radio" name={`${id}-c${index}`} checked={group.condition === entry.value} onChange={() => patch(index, { condition: entry.value })} />
                    <span>{entry.label}</span>
                  </label>
                ))}
              </fieldset>
              <div className="field">
                <label className="label" htmlFor={`${id}-n${index}`}>
                  Fault or note {group.condition === "working" && group.presence === "present" ? "(optional)" : ""}
                </label>
                <input id={`${id}-n${index}`} type="text" value={group.note} onChange={(event) => patch(index, { note: event.target.value })} autoComplete="off" />
              </div>
              {isGroup && groups.length > 1 && (
                <button type="button" className="button quiet small start" onClick={() => setGroups(groups.filter((_, i) => i !== index))}>
                  Remove this group
                </button>
              )}
            </fieldset>
          ))}
          {isGroup && !simple && (
            <>
              <button
                type="button"
                className="button small start"
                onClick={() => setGroups([...groups, blankGroup(Math.max(1, item.quantity - total))])}
                disabled={total >= item.quantity || groups.length >= 20}
              >
                <Icon name="plus" size={16} /> Add a group in a different condition
              </button>
              <p className={over ? "balance-preview bad" : "balance-preview"} role="status" data-testid="group-total">
                {over ? (
                  <>
                    <Icon name="warning" /> These groups add up to {total}, but there are only {item.quantity}.
                  </>
                ) : (
                  <>
                    {total} of {item.quantity} units accounted for{total < item.quantity ? `, ${item.quantity - total} left unchecked` : ""}
                  </>
                )}
              </p>
              {warnings}
            </>
          )}
          {(!isGroup||simple) && warnings}
          {overtaken && (
            <p className="notice" role="alert">
              <Icon name="info" /> Someone else recorded this item after you started. Their result is shown above. Yours is not saved: save it to replace theirs, or cancel.
            </p>
          )}
          {saver.problem}
          {unanswered&&<p className="hint" role="status">Choose where it is and how it is working, then save.</p>}
          <div className="actions">
            <button type="submit" className="button primary" disabled={state === "saving" || over || incomplete}>
              {state === "saving" ? "Saving…" : overtaken ? "Replace with my result" : simple?"Save "+item.quantity+(item.quantity===1?" result":" results"):advance?"Save and check next":"Save result"}
            </button>
            {focus?.intake&&!isGroup&&<a className="button" href={"/maintenance?lab="+labId+"&item="+item.id+"&issue=1"}
              target="_blank" rel="noopener" title="Review existing work or report an issue in a new tab">View issue</a>}
            {(!focus||isGroup&&(!simple||!focus.previous))&&<button type="button" className="button quiet" onClick={close} disabled={!saver.canDiscard}>
              Cancel
            </button>}
            {focus?.previous&&<button type="button" className="button" onClick={()=>focus.select(focus.previous)} disabled={state==="saving"}>Previous item</button>}
          </div>
        </form>
      )}
    </li>
  );
}
