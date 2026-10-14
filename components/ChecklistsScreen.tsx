"use client";

import { useCallback, useEffect, useState } from "react";
import { read } from "@/lib/client/api";
import { saveFailureText, useKept, useSaver, useSaveSettled } from "@/lib/client/save";
import type { ChecklistItem } from "@/lib/client/types";
import { useShell } from "./AppShell";
import { Icon } from "./Icon";

type Template = { id: string; name: string; labId: string | null; lab: string | null; version: number; items: ChecklistItem[] };
type Line = { text: string; required: boolean };

const failureText = saveFailureText;

/** Administrators set the weekly checklist: one shared list, and optionally a different one per lab. */
export function ChecklistsScreen() {
  const shell = useShell();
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

  return (
    <div className="stack-lg">
      <header className="page-head">
        <div>
          <h1>Checklists</h1>
          <p className="muted">The checks answered in step 3 of each weekly report. Saving makes a new version; weeks already answered keep the version they used.</p>
        </div>
        <button type="button" className="button primary" onClick={() => setEditing({ labId: "" })}>
          <Icon name="plus" /> New checklist
        </button>
      </header>
      {error && (
        <p className="notice" role="status">
          <Icon name="info" /> {error}
        </p>
      )}
      {editing && (
        <TemplateForm
          key={editing.from?.id ?? "new"}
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
      {templates === null ? (
        <div className="skeleton" role="status" aria-busy="true" aria-label="Loading checklists" />
      ) : templates.length === 0 ? (
        <div className="empty">
          <Icon name="check" size={32} />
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

function TemplateForm({ labs, labId, from, onCancel, onSaved }: { labs: { id: string; code: string; name: string }[]; labId: string; from?: Template; onCancel: () => void; onSaved: (version: number) => void }) {
  const shell = useShell();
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
    const outcome = await saver.save<{ template: { version: number } }>("checklist.saveTemplate", { name, labId: lab || null, items: lines.filter((line) => line.text.trim()) }, kept);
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
