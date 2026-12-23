"use client";

import { useCallback, useEffect, useState } from "react";
import { read } from "@/lib/client/api";
import { saveFailureText, useKept, useSaver, useSaveSettled } from "@/lib/client/save";
import type { ChecklistItem } from "@/lib/client/types";
import { useManagement } from "../shell/AppShell";
import {FlowRow,ModuleIndex} from "../ui/FlowUI";
import {Button,Confirm} from "../ui/WorkspaceUI";
import {useWorkspaceWrite} from "../shell/WorkspaceData";
import { Icon } from "../ui/Icon";

type Template = { id: string; name: string; labId: string | null; lab: string | null; version: number; items: ChecklistItem[] };
type Line = { text: string; required: boolean };

const failureText = saveFailureText;

/** The weekly checklist is set here: one shared list, and optionally a different one per lab. */
export function ChecklistsScreen({home,close}:{home?:SiteOptions;close?:()=>void}={}) {
  const [all,manageAll]=useState(false);
  const [line,focusLine]=useState<number>();
  const shell = useManagement();
  const [templates, setTemplates] = useState<Template[] | null>(null);
  // The open editor and what has been typed in it are kept, so leaving this page does not lose an unsaved checklist.
  const editingKept = useKept<{ labId: string; from?: Template } | null>(shell.user.id, "checklists:editing", null);
  const editing = editingKept.value;
  const setEditing = (next: { labId: string; from?: Template } | null) => (next ? editingKept.set(next) : editingKept.clear());
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setTemplates((await read<{ templates: Template[] }>("/api/checklists")).templates);
      setError(null);
    } catch (failure) {
      setError(failureText(failure));
      setTemplates((current) => current ?? []);
    }
  }, []);
  useEffect(() => void load(), [load]);
  // A save that finished after its form was closed and opened again still shows up here.
  useSaveSettled(load);
  useEffect(()=>{
    if(!home)return;
    window.scrollTo(0,0);
    if(editing&&line!==undefined)document.getElementById("check-text-"+line)?.focus();
  },[home,editing,line,all]);

  if(home&&!all&&!editing&&!error){
    if(!templates)return <p role="status" aria-busy="true">Loading checklist templates…</p>;
    const site=home.site;
    const template=templates.find(t=>t.labId===site?.id)??templates.find(t=>!t.labId);
    const items=template?.items??[];
    function edit(index?:number){
      focusLine(index);
      setEditing({labId:template?template.labId??"":site?.id??"",from:template});
    }
    const inspection=home.inspectionSites.find(s=>s.id===site?.id);
    return <ModuleIndex group="Settings" site={site?.name??"Workspace"} title="Checklist templates"
      subtitle={(template?.name??"No template yet")+" · Weekly inspection."} primary={template?"Edit defaults":"New checklist"}
      run={()=>edit()} list="Inspection template" count={items.length} related={<>
        {inspection&&<FlowRow title="Open inspection" detail="Use this checklist" icon="clipboard" href={"/inspections?lab="+inspection.id}/>}
        <FlowRow title="All templates" detail="Shared defaults and site versions" icon="stack" onClick={()=>{focusLine(undefined);manageAll(true);}}/>
        <FlowRow title="Settings" detail="Back to all categories" icon="gear" onClick={close}/>
      </>}>
      {items.map((item,i)=><FlowRow key={item.key} title={item.text} icon={i===1?"building":i===2?"monitor":"check"}
        detail={item.required?"Required":"Optional"} onClick={()=>edit(i)}/>)}
      {!items.length&&<p>Add checks to use in future inspections.</p>}
    </ModuleIndex>;
  }

  return (
    <div className="stack-lg">
      {home&&all&&!editing&&<Button onClick={()=>manageAll(false)}>Checklist templates</Button>}
      <header className="page-head">
        <div>
          <h1>Checklists</h1>
          <p className="muted">The checks answered in step 3 of each weekly report. Saving makes a new version; weeks already answered keep the version they used.</p>
        </div>
        {(!home||!editing)&&<button type="button" className="button primary" onClick={() => setEditing({ labId: "" })}>
          <Icon name="plus" /> New checklist
        </button>}
      </header>
      {error && (
        <p className="notice" role="status">
          <Icon name="info" /> {error}
        </p>
      )}
      {editing && (
        <TemplateForm
          key={editing.from?.id ?? "new"}
          templates={templates ?? []}
          labs={shell.summary.labs}
          labId={editing.labId}
          from={editing.from}
          onCancel={() => setEditing(null)}
          onSaved={async (version) => {
            setEditing(null);
            shell.toast({ message: `Saved as version ${version}. It applies from the next week that has not started its checklist.` });
            await load();
          }}
        />
      )}
      {home&&editing?null:templates === null ? (
        <div className="skeleton" role="status" aria-busy="true" aria-label="Loading checklists" />
      ) : error && templates.length === 0 ? null : templates.length === 0 ? (
        <div className="empty">
          <Icon name="list" size={32} />
          <p>No checklist yet. Without one, step 3 of the weekly report has nothing to answer.</p>
        </div>
      ) : (
        <ul className="work-list" data-testid="checklists">
          {templates.map((template) => (
            <li key={template.id} className="card stack">
              <div className="section-head">
                <h2>
                  {template.name} <span className="muted">version {template.version}</span>
                </h2>
                <button type="button" className="button small" onClick={() => setEditing({ labId: template.labId ?? "", from: template })} aria-label={`Edit ${template.name}`}>
                  <Icon name="pencil" size={16} /> Edit as a new version
                </button>
              </div>
              <RetireChecklist template={template} shared={templates.some((entry) => !entry.labId)} onRetired={() => {
                shell.toast({ message: `${template.name} is retired. Answered weeks keep it.` });
                void load();
              }} />
              <p className="muted">{template.lab ? `Used by ${template.lab}` : "Used by every site that has no checklist of its own"}</p>
              <ol className="bullets numbered">
                {template.items.map((item) => (
                  <li key={item.key}>
                    {item.text} {!item.required && <span className="muted">(optional)</span>}
                  </li>
                ))}
              </ol>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Stops using a checklist without replacing it. Nothing already answered is changed. */
function RetireChecklist({ template, shared, onRetired }: { template: Template; shared: boolean; onRetired: () => void }) {
  const { save, busy, feedback } = useWorkspaceWrite();
  return (
    <div>
      <Confirm title="Retire checklist" disabled={busy} accept={() => save("checklist.retire", { id: template.id, expectedVersion: template.version }, onRetired)}>
        <p>
          Stop using {template.name}? {template.lab && shared ? `${template.lab} will use the shared checklist instead.` : `${template.lab ?? "Sites without their own checklist"} will have no checklist to answer in the weekly inspection until you add one.`} Weeks already answered keep their answers.
        </p>
      </Confirm>
      {feedback}
    </div>
  );
}

function TemplateForm({ templates, labs, labId, from, onCancel, onSaved }: { templates:Template[]; labs: { id: string; code: string; name: string }[]; labId: string; from?: Template; onCancel: () => void; onSaved: (version: number) => void }) {
  const shell = useManagement();
  const key = `checklist:${from?.id ?? "new"}`;
  const kept = useKept(shell.user.id, key, {
    name: from?.name ?? "Weekly site checklist",
    lab: labId,
    lines: (from ? from.items.map((item) => ({ text: item.text, required: item.required })) : [{ text: "", required: true }]) as Line[],
  });
  const saver = useSaver(shell.user.id, key);
  const { name, lab, lines } = kept.value;
  const { busy, problem } = saver;
  const setName = (value: string) => kept.set({ ...kept.value, name: value });
  const setLab = (value: string) => kept.set({ ...kept.value, lab: value });
  const setLines = (value: Line[]) => kept.set({ ...kept.value, lines: value });
  const patch = (index: number, change: Partial<Line>) => setLines(lines.map((line, i) => (i === index ? { ...line, ...change } : line)));
  const cancel = () => {
    // Entries are dropped unless a save is unsettled; then they are kept and the editor can be opened again.
    if (!saver.discard(kept)) shell.toast({ message: "A save of this checklist has not been confirmed yet, so what you entered is kept." });
    onCancel();
  };

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const outcome = await saver.save<{ template: { version: number } }>("checklist.saveTemplate", { name, labId: lab || null, expectedVersion:from?.version??templates.find(t=>t.labId===(lab||null))?.version ?? 0, items: lines.filter((line) => line.text.trim()) }, kept);
    if (!outcome.ok) return;
    if (outcome.keptNewer) shell.toast({ message: `Saved as version ${outcome.result.template.version}. What you changed after pressing Save is still here and has not been saved.` });
    else onSaved(outcome.result.template.version);
  }

  return (
    <form onSubmit={submit} className="card stack" noValidate>
      <h2>{from ? `New version of ${from.name}` : "New checklist"}</h2>
      <div className="form-grid">
        <div className="field">
          <label className="label" htmlFor="checklist-name">
            Name
          </label>
          <input id="checklist-name" type="text" value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" />
        </div>
        <div className="field">
          <label className="label" htmlFor="checklist-lab">
            Used by
          </label>
          <select id="checklist-lab" value={lab} onChange={(event) => setLab(event.target.value)} disabled={Boolean(from)}>
            <option value="">Every site without its own checklist</option>
            {labs.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.code} – {entry.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <fieldset className="field">
        <legend className="label">Checks</legend>
        <ul className="check-edit">
          {lines.map((line, index) => (
            <li key={index}>
              <label className="visually-hidden" htmlFor={`check-text-${index}`}>
                Check {index + 1}
              </label>
              <input id={`check-text-${index}`} type="text" value={line.text} onChange={(event) => patch(index, { text: event.target.value })} placeholder="For example: Fire extinguisher present and in date" autoComplete="off" />
              <label className="choice">
                <input type="checkbox" checked={line.required} onChange={(event) => patch(index, { required: event.target.checked })} />
                Must be answered
              </label>
              <button type="button" className="button quiet small" onClick={() => setLines(lines.filter((_, i) => i !== index))} disabled={lines.length === 1} aria-label={`Remove check ${index + 1}`}>
                Remove
              </button>
            </li>
          ))}
        </ul>
        {lines.length === 1 && <p className="hint">A checklist needs at least one check.{from ? " To stop using this checklist, open All templates and choose Retire checklist." : ""}</p>}
        <button type="button" className="button small start" onClick={() => setLines([...lines, { text: "", required: true }])} disabled={lines.length >= 100}>
          <Icon name="plus" size={16} /> Add a check
        </button>
      </fieldset>
      {problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? "Saving…" : "Save as a new version"}
        </button>
        <button type="button" className="button quiet" onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

type SiteOptions = { site: { id: string; name: string } | null; inspectionSites: { id: string }[] };
