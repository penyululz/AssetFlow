"use client";

import { useCallback, useEffect, useState } from "react";
import { read } from "@/lib/client/api";
import { saveFailureText, useKept, useSaveSettled } from "@/lib/client/save";
import type { RefOption } from "@/lib/client/types";
import { useShell } from "./AppShell";
import { DeleteDialog } from "./DeleteDialog";
import { Icon } from "./Icon";
import { useForm } from "./useForm";

type Field = { id: string; scopeId: string; scope: string; scopeLevel: string; label: string; kind: Kind; choices: string[]; required: boolean; sortOrder: number; archived: boolean; version: number };
type Kind = "text" | "number" | "date" | "yes_no" | "choice";
const KINDS: [Kind, string][] = [
  ["text", "Text"],
  ["number", "Number"],
  ["date", "Date"],
  ["yes_no", "Yes or no"],
  ["choice", "One answer from a list"],
];
const kindLabel = (kind: Kind) => KINDS.find(([key]) => key === kind)![1];
const LEVEL: Record<string, string> = { product_group: "Group", product_category: "Category", product_type: "Type" };

/** Where an administrator defines the extra fields recorded for a kind of item. */
export function CustomFieldsScreen() {
  const shell = useShell();
  const admin = shell.user.role === "administrator";
  const [fields, setFields] = useState<Field[] | null>(null);
  // An archived field being deleted, with the answers stored under it.
  const [deleting, setDeleting] = useState<Field | null>(null);
  const [scopes, setScopes] = useState<{ id: string; label: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const openKept = useKept<{ id?: string } | null>(shell.user.id, "custom-fields:open", null);
  const open = openKept.value;

  const load = useCallback(async () => {
    try {
      const [listed, reference] = await Promise.all([
        read<{ fields: Field[] }>("/api/custom-fields?all=1"),
        read<{ options: RefOption[] }>("/api/reference?field=product_group,product_category,product_type"),
      ]);
      setFields(listed.fields);
      const byId = new Map(reference.options.map((option) => [option.id, option]));
      const path = (option: RefOption): string => {
        const parent = option.parentId ? byId.get(option.parentId) : undefined;
        return parent ? `${path(parent)} › ${option.label}` : option.label;
      };
      setScopes(
        reference.options
          .filter((option) => !option.archived)
          .map((option) => ({ id: option.id, label: `${path(option)} (${LEVEL[option.field] ?? option.field})` }))
          .sort((a, b) => a.label.localeCompare(b.label)),
      );
      setError(null);
    } catch (failure) {
      setError(saveFailureText(failure));
      setFields((current) => current ?? []);
    }
  }, []);
  useEffect(() => void load(), [load]);
  useSaveSettled(load);

  const done = (message: string) => {
    openKept.clear();
    shell.toast({ message });
    void load();
  };

  return (
    <div className="stack-lg">
      <header className="page-head">
        <div>
          <h1>Custom fields</h1>
          <p className="muted">Extra details for a kind of item, such as a projector&apos;s lamp hours. A field on a group or category applies to everything under it.</p>
        </div>
        {admin && !open && fields !== null && (
          <button type="button" className="button primary" onClick={() => openKept.set({})}>
            <Icon name="plus" size={16} /> Add a field
          </button>
        )}
      </header>
      {error && (
        <p className="notice" role="status">
          <Icon name="info" /> {error}
          <button type="button" className="button quiet" onClick={() => void load()}>
            Refresh
          </button>
        </p>
      )}
      {!admin && <p className="muted">Only an administrator can change these.</p>}
      {open && !open.id && <FieldForm scopes={scopes} onCancel={() => openKept.clear()} onStale={load} onSaved={(field) => done(`Added ${field.label}.`)} />}
      {fields === null ? (
        <div className="skeleton" role="status" aria-busy="true" aria-label="Loading custom fields" />
      ) : fields.length === 0 ? (
        <p className="muted">No custom fields yet. Items are recorded with the standard fields only.</p>
      ) : (
        <section className="card stack" aria-label="Custom fields">
          <ul className="resolution-list">
            {fields.map((field) => (
              <li key={field.id} className="stack" data-testid="custom-field">
                <span>
                  <strong>{field.label}</strong>{" "}
                  <span className="muted">
                    {kindLabel(field.kind)}
                    {field.required ? ", must be answered" : ""}. For {field.scope}.{field.archived ? " Archived: no longer asked for." : ""}
                    {field.kind === "choice" ? ` Answers: ${field.choices.join(", ")}.` : ""}
                  </span>
                </span>
                {open?.id === field.id ? (
                  <FieldForm scopes={scopes} field={field} onCancel={() => openKept.clear()} onStale={load} onSaved={(saved) => done(saved.archived !== field.archived ? (saved.archived ? `${saved.label} archived. Answers already recorded are kept.` : `${saved.label} restored.`) : `Saved ${saved.label}.`)} />
                ) : (
                  admin &&
                  !open && (
                    <span className="actions">
                      <button type="button" className="button small start" onClick={() => openKept.set({ id: field.id })} aria-label={`Edit ${field.label}`}>
                        <Icon name="pencil" size={16} /> Edit
                      </button>
                      {field.archived && (
                        <button type="button" className="button small danger" onClick={() => setDeleting(field)} aria-label={`Delete ${field.label}`}>
                          <Icon name="trash" size={16} /> Delete
                        </button>
                      )}
                    </span>
                  )
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {deleting && <DeleteDialog kind="customField" id={deleting.id} version={deleting.version} onClose={() => setDeleting(null)} onDeleted={() => void load()} />}
    </div>
  );
}

function FieldForm({ scopes, field, onCancel, onSaved, onStale }: { scopes: { id: string; label: string }[]; field?: Field; onCancel: () => void; onSaved: (field: Field) => void; onStale: () => void }) {
  const form = useForm(`custom-fields:form:${field?.id ?? "new"}`, { scopeId: field?.scopeId ?? "", label: field?.label ?? "", kind: (field?.kind ?? "text") as Kind, choices: field?.choices.join("\n") ?? "", required: field?.required ?? false });
  const archive = useForm(`custom-fields:archive:${field?.id ?? "none"}`, null);
  const [issues, setIssues] = useState<{ path: string; message: string }[]>([]);
  const value = form.value;
  const errorFor = (path: string) => issues.find((issue) => issue.path === path)?.message;
  const id = `custom-field-${field?.id ?? "new"}`;
  return (
    <div className="stack inset">
      <form
        className="stack"
        noValidate
        data-testid="custom-field-form"
        onSubmit={(event) => {
          event.preventDefault();
          setIssues([]);
          const body = { label: value.label, choices: value.choices, required: value.required };
          void form.save<{ field: Field }>(field ? "customField.update" : "customField.create", field ? { id: field.id, expectedVersion: field.version, sortOrder: field.sortOrder, ...body } : { scopeId: value.scopeId, kind: value.kind, ...body }, (saved) => onSaved(saved.field), onStale, (failure) => setIssues(failure.issues));
        }}
      >
        <div className="form-grid">
          <div className="field">
            <label className="label" htmlFor={`${id}-label`}>
              What the field is called
            </label>
            <input id={`${id}-label`} type="text" value={value.label} onChange={(event) => form.set({ ...value, label: event.target.value })} autoComplete="off" autoFocus aria-invalid={Boolean(errorFor("label")) || undefined} />
            {errorFor("label") && <span className="error-text">{errorFor("label")}</span>}
          </div>
          {!field && (
            <>
              <div className="field">
                <label className="label" htmlFor={`${id}-scope`}>
                  Asked for items classified as
                </label>
                <select id={`${id}-scope`} value={value.scopeId} onChange={(event) => form.set({ ...value, scopeId: event.target.value })} aria-invalid={Boolean(errorFor("scopeId")) || undefined}>
                  <option value="">Choose a group, category or type</option>
                  {scopes.map((scope) => (
                    <option key={scope.id} value={scope.id}>
                      {scope.label}
                    </option>
                  ))}
                </select>
                {errorFor("scopeId") && <span className="error-text">{errorFor("scopeId")}</span>}
              </div>
              <div className="field">
                <label className="label" htmlFor={`${id}-kind`}>
                  Kind of answer
                </label>
                <select id={`${id}-kind`} value={value.kind} onChange={(event) => form.set({ ...value, kind: event.target.value as Kind })} aria-describedby={`${id}-kind-hint`}>
                  {KINDS.map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
                <span className="hint" id={`${id}-kind-hint`}>
                  Cannot be changed later, as recorded answers depend on it.
                </span>
              </div>
            </>
          )}
          {value.kind === "choice" && (
            <div className="field">
              <label className="label" htmlFor={`${id}-choices`}>
                Answers, one on each line
              </label>
              <textarea id={`${id}-choices`} rows={4} value={value.choices} onChange={(event) => form.set({ ...value, choices: event.target.value })} aria-invalid={Boolean(errorFor("choices")) || undefined} />
              {errorFor("choices") && <span className="error-text">{errorFor("choices")}</span>}
            </div>
          )}
        </div>
        <label className="check">
          <input type="checkbox" checked={value.required} onChange={(event) => form.set({ ...value, required: event.target.checked })} /> Must be answered when an item is added or edited
        </label>
        {form.problem}
        <div className="actions">
          <button type="submit" className="button primary" disabled={form.busy}>
            {form.busy ? "Saving…" : field ? "Save field" : "Add field"}
          </button>
          <button
            type="button"
            className="button quiet"
            disabled={form.busy}
            onClick={() => {
              form.abandon();
              onCancel();
            }}
          >
            Cancel
          </button>
        </div>
      </form>
      {field && (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void archive.save<{ field: Field }>("customField.archive", { id: field.id, expectedVersion: field.version }, (saved) => onSaved(saved.field), onStale);
          }}
        >
          <button type="submit" className="button small quiet" disabled={archive.busy}>
            {field.archived ? "Restore this field" : "Archive this field"}
          </button>
          {archive.problem}
        </form>
      )}
    </div>
  );
}
