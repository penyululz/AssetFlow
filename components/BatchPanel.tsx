"use client";

import { useId, useRef, useState } from "react";
import { ApiError, NetworkError, newRequestId, write, type Issue } from "@/lib/client/api";
import { clearDraft, getDraft, setDraft } from "@/lib/client/drafts";
import { showsItFields } from "@/lib/client/item-kind";
import { useClassification } from "@/lib/client/reference";
import { missingRequired, requiredSummary } from "@/lib/client/required";
import { useEscape } from "@/lib/client/useEscape";
import type { ItemRow } from "@/lib/client/types";
import { useShell } from "./AppShell";
import { Icon } from "./Icon";
import { PlacementFields, Stepper, type DetailValues } from "./ItemFields";
import { RequiredMark } from "./PlaceField";

const FORM = "add-multiple";
const COLUMNS = [
  ["tag", "Tag"],
  ["serial", "Serial number"],
  ["ipAddress", "IP address"],
  ["anydeskId", "AnyDesk ID"],
] as const;
type Column = (typeof COLUMNS)[number][0];
type Row = Record<Column, string>;
type Draft = { labId: string; kind: "equipment" | "tool"; name: string; model: string; location: string; productTypeId: string; custom: Record<string, string>; placeId: string; count: number; rows: Row[]; step: 1 | 2 };

const blankRow = (): Row => ({ tag: "", serial: "", ipAddress: "", anydeskId: "" });
const resize = (rows: Row[], count: number) => Array.from({ length: count }, (_, index) => rows[index] ?? blankRow());

/** Add 2 to 100 similar assets: shared details first, then one row of identifiers per unit. All are saved, or none. */
export function BatchPanel({ onClose }: { onClose: () => void }) {
  const shell = useShell();
  const { user, summary } = shell;
  const labs = summary.labs;
  const uid = useId();
  const [draft, setDraftState] = useState<Draft>(
    () =>
      getDraft<Draft>(user.id, FORM) ?? {
        labId: labs.length === 1 ? labs[0]!.id : (summary.lastUsed?.labId ?? ""),
        kind: "equipment",
        name: "",
        model: "",
        location: "",
        productTypeId: "",
        custom: {},
        placeId: "",
        count: 5,
        rows: resize([], 5),
        step: 1,
      },
  );
  const [busy, setBusy] = useState(false);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const requestId = useRef(newRequestId());
  const classification = useClassification();
  useEscape(onClose);
  // IP address and AnyDesk ID are columns for IT equipment only; anything already typed in them keeps them shown.
  const typedIt = draft.rows.some((row) => row.ipAddress.trim() || row.anydeskId.trim());
  const columns = showsItFields({ kind: draft.kind, name: draft.name, productTypeId: draft.productTypeId ?? "", stored: typedIt }, classification)
    ? COLUMNS
    : COLUMNS.filter(([key]) => key === "tag" || key === "serial");

  const update = (patch: Partial<Draft>) =>
    setDraftState((current) => {
      const next = { ...current, ...patch };
      setDraft(user.id, FORM, next);
      return next;
    });
  const setCell = (index: number, column: Column, value: string) => update({ rows: draft.rows.map((row, i) => (i === index ? { ...row, [column]: value } : row)) });

  /** Pasting a block copied from Excel fills the grid from the cell that has focus. */
  function onPaste(event: React.ClipboardEvent<HTMLInputElement>, rowIndex: number, column: Column) {
    const text = event.clipboardData.getData("text");
    if (!/[\t\n]/.test(text.trim())) return; // a single value pastes normally
    event.preventDefault();
    const lines = text.replace(/\r/g, "").split("\n").filter((line, i, all) => line !== "" || i < all.length - 1);
    const startColumn = columns.findIndex(([key]) => key === column);
    const count = Math.min(100, Math.max(draft.count, rowIndex + lines.length));
    const rows = resize(draft.rows, count).map((row) => ({ ...row }));
    lines.forEach((line, lineIndex) => {
      const target = rows[rowIndex + lineIndex];
      if (!target) return;
      line.split("\t").forEach((value, cellIndex) => {
        const key = columns[startColumn + cellIndex]?.[0];
        if (key) target[key] = value.trim();
      });
    });
    update({ rows, count });
    shell.toast({ message: `Pasted ${Math.min(lines.length, count - rowIndex)} rows.` });
  }

  function next(event: React.FormEvent) {
    event.preventDefault();
    // The same four the Add item form requires; the grid is not shown until they are filled in.
    const problems = missingRequired({ labId: draft.labId, name: draft.name, productTypeId: draft.productTypeId ?? "", placeId: draft.placeId ?? "" });
    setIssues(problems);
    setMessage(problems.length ? requiredSummary(problems) : null);
    if (problems.length === 0) update({ step: 2, rows: resize(draft.rows, draft.count) });
    else requestAnimationFrame(() => document.getElementById(`${uid}-required`)?.focus());
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setIssues([]);
    setMessage(null);
    try {
      const result = await write<{ items: ItemRow[] }>(
        "item.batchCreate",
        { labId: draft.labId, kind: draft.kind, name: draft.name, model: draft.model, location: draft.location, productTypeId: draft.productTypeId, custom: draft.custom, placeId: draft.placeId, rows: draft.rows.slice(0, draft.count) },
        requestId.current,
      );
      requestId.current = newRequestId();
      clearDraft(user.id, FORM);
      [...result.items].reverse().forEach(shell.announceItem);
      shell.rememberLastUsed({ labId: draft.labId, kind: draft.kind });
      const first = result.items[0]!;
      const last = result.items.at(-1)!;
      shell.toast({ message: `Saved ${result.items.length} × ${first.name}, tags ${first.tag} to ${last.tag}.` });
      onClose();
    } catch (error) {
      if (error instanceof ApiError) {
        const rowIssues = error.issues.filter((issue) => issue.row !== undefined);
        setIssues(error.issues);
        setMessage(rowIssues.length ? `${new Set(rowIssues.map((issue) => issue.row)).size} rows need attention. Nothing was saved.` : error.message);
        if (error.issues.some((issue) => issue.row === undefined && ["labId", "name", "kind", "model", "location", "productTypeId", "placeId"].includes(issue.path) || issue.path.startsWith("custom"))) update({ step: 1 });
      } else {
        setMessage(error instanceof NetworkError ? "AssetFlow did not answer. Your rows are kept. Try again." : "Something went wrong in this page. Your rows are kept. Try again.");
      }
      requestAnimationFrame(() => document.getElementById(`${uid}-errors`)?.focus());
    } finally {
      setBusy(false);
    }
  }

  const issueFor = (path: string) => issues.find((issue) => issue.row === undefined && issue.path === path)?.message;
  const cellIssue = (row: number, column: Column) => issues.find((issue) => issue.row === row && issue.path === column)?.message;
  const cellId = (row: number, column: Column) => `${uid}-r${row}-${column}`;
  const fieldId = (path: string) => (path === "labId" ? `${uid}-lab` : path === "name" ? `${uid}-name` : `${uid}-${path}`);

  return (
    <aside className="panel wide" role="dialog" aria-labelledby={`${uid}-title`}>
      <header className="panel-head">
        <div>
          <h2 id={`${uid}-title`}>Add multiple assets</h2>
          <p className="muted">Step {draft.step} of 2: {draft.step === 1 ? "details they share" : "tag and serial for each one"}</p>
        </div>
        <button type="button" className="button quiet icon-button" onClick={onClose} aria-label="Close Add multiple assets">
          <Icon name="close" />
        </button>
      </header>

      {draft.step === 1 ? (
        <form onSubmit={next} className="panel-form" noValidate>
          <div className="panel-body stack">
            {message && issues.length > 0 && issues.every((issue) => issue.row === undefined) && (
              <div className="error-summary" id={`${uid}-required`} tabIndex={-1} role="alert" data-testid="batch-required">
                <p>
                  <Icon name="warning" /> {message}
                </p>
                <ul>
                  {issues.map((issue) => (
                    <li key={issue.path}>
                      <a
                        href={`#${fieldId(issue.path)}`}
                        onClick={(event) => {
                          event.preventDefault();
                          document.getElementById(fieldId(issue.path))?.focus();
                        }}
                      >
                        {issue.message}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <fieldset className="segmented">
              <legend className="label">Kind</legend>
              {(["equipment", "tool"] as const).map((kind) => (
                <label key={kind}>
                  <input type="radio" name="kind" checked={draft.kind === kind} onChange={() => update({ kind })} />
                  <span>{kind === "equipment" ? "Equipment" : "Tool"}</span>
                </label>
              ))}
            </fieldset>
            {labs.length > 1 && (
              <div className="field">
                <label className="label" htmlFor={`${uid}-lab`}>
                  Site
                  <RequiredMark />
                </label>
                <select id={`${uid}-lab`} value={draft.labId} onChange={(event) => update({ labId: event.target.value })} aria-required="true" aria-invalid={Boolean(issueFor("labId"))}>
                  <option value="">Choose a site</option>
                  {labs.map((lab) => (
                    <option key={lab.id} value={lab.id}>
                      {lab.code} – {lab.name}
                    </option>
                  ))}
                </select>
                {issueFor("labId") && <span className="field-error">{issueFor("labId")}</span>}
              </div>
            )}
            <div className="field">
              <label className="label" htmlFor={`${uid}-name`}>
                Item name
                <RequiredMark />
              </label>
              <input id={`${uid}-name`} type="text" value={draft.name} onChange={(event) => update({ name: event.target.value })} autoComplete="off" autoFocus aria-required="true" aria-invalid={Boolean(issueFor("name"))} />
              {issueFor("name") && <span className="field-error">{issueFor("name")}</span>}
            </div>
            <div className="field">
              <label className="label" htmlFor={`${uid}-model`}>
                Model (optional)
              </label>
              <input id={`${uid}-model`} type="text" value={draft.model} onChange={(event) => update({ model: event.target.value })} autoComplete="off" />
            </div>
            <PlacementFields
              values={{ productTypeId: draft.productTypeId ?? "", custom: draft.custom ?? {}, placeId: draft.placeId ?? "", location: draft.location }}
              onChange={(patch: Partial<DetailValues>) => update(patch as Partial<Draft>)}
              labId={draft.labId}
              fieldId={fieldId}
              issueFor={issueFor}
              required
              canAddPlace={summary.canAddItems}
            />
            <div className="field">
              <label className="label" htmlFor={`${uid}-count`}>
                How many
              </label>
              <Stepper id={`${uid}-count`} value={draft.count} min={2} onChange={(count) => update({ count: Math.min(100, count) })} describedBy={`${uid}-count-hint`} />
              <span className="hint" id={`${uid}-count-hint`}>
                Between 2 and 100. Each becomes its own record with its own tag.
              </span>
            </div>
          </div>
          <footer className="panel-foot">
            <button type="submit" className="button primary">
              Next: tags and serials
            </button>
            <button type="button" className="button quiet" onClick={onClose}>
              Cancel
            </button>
          </footer>
        </form>
      ) : (
        <form onSubmit={save} className="panel-form" noValidate>
          <div className="panel-body stack">
            <p className="muted">
              Leave Tag blank to get the next tag. Leave Serial blank if you do not know it: none is made up. You can paste a block copied from Excel into any cell.
            </p>
            {message && (
              <div className="error-summary" id={`${uid}-errors`} tabIndex={-1} role="alert" data-testid="batch-errors">
                <p>
                  <Icon name="warning" /> {message}
                </p>
                <ul>
                  {issues
                    .filter((issue) => issue.row !== undefined)
                    .map((issue, index) => (
                      <li key={index}>
                        <a
                          href={`#${cellId(issue.row!, issue.path as Column)}`}
                          onClick={(event) => {
                            event.preventDefault();
                            document.getElementById(cellId(issue.row!, issue.path as Column))?.focus();
                          }}
                        >
                          Row {issue.row! + 1}: {issue.message}
                        </a>
                      </li>
                    ))}
                </ul>
              </div>
            )}
            <div className="grid-scroll">
              <table className="entry-grid" data-testid="batch-grid">
                <thead>
                  <tr>
                    <th scope="col">#</th>
                    {columns.map(([key, label]) => (
                      <th key={key} scope="col">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {draft.rows.slice(0, draft.count).map((row, index) => (
                    <tr key={index} data-invalid={issues.some((issue) => issue.row === index) || undefined}>
                      <th scope="row">{index + 1}</th>
                      {columns.map(([key, label]) => (
                        <td key={key}>
                          <input
                            id={cellId(index, key)}
                            type="text"
                            className={key === "tag" ? "mono" : undefined}
                            value={row[key]}
                            onChange={(event) => setCell(index, key, event.target.value)}
                            onPaste={(event) => onPaste(event, index, key)}
                            aria-label={`${label}, row ${index + 1}`}
                            aria-invalid={Boolean(cellIssue(index, key))}
                            title={cellIssue(index, key)}
                            autoComplete="off"
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <footer className="panel-foot">
            <span className="save-state">Saves all {draft.count} or none.</span>
            <button type="submit" className="button primary" disabled={busy}>
              {busy ? "Saving…" : `Save ${draft.count} assets`}
            </button>
            <button type="button" className="button" onClick={() => update({ step: 1 })}>
              Back to shared details
            </button>
            <button type="button" className="button quiet" onClick={onClose}>
              Cancel
            </button>
          </footer>
        </form>
      )}
    </aside>
  );
}
