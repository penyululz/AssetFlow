"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, newRequestId, read, write, type Issue } from "@/lib/client/api";
import type { LabRow } from "@/lib/client/types";
import { fridayOnOrAfter, todayIn } from "@/lib/domain/weeks";
import { useShell } from "./AppShell";
import { DeleteDialog } from "./DeleteDialog";
import { Icon } from "./Icon";

const failureText = (error: unknown) =>
  error instanceof ApiError ? error.message : "AssetFlow did not answer. Your changes are kept. Try again.";

type LabResult = { lab: Pick<LabRow, "id" | "code" | "name" | "location" | "capacity" | "version" | "archived"> };

export function LabsScreen() {
  const shell = useShell();
  const isAdmin = shell.user.role === "administrator";
  const [labs, setLabs] = useState<LabRow[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // An archived site being deleted: the confirmation is open while this is set.
  const [deleting, setDeleting] = useState<LabRow | null>(null);

  const load = useCallback(async () => {
    try {
      setLabs((await read<{ labs: LabRow[] }>("/api/labs")).labs);
      setLoadError(null);
    } catch (error) {
      setLoadError(failureText(error));
      setLabs((current) => current ?? []);
    }
  }, []);
  useEffect(() => void load(), [load]);
  // Arriving from the Create menu opens the form straight away.
  useEffect(() => {
    if (isAdmin && new URLSearchParams(window.location.search).get("new") === "1") setAdding(true);
  }, [isAdmin]);

  const apply = (result: LabResult) => {
    setLabs((current) => {
      const list = current ?? [];
      const merged = list.some((lab) => lab.id === result.lab.id)
        ? list.map((lab) => (lab.id === result.lab.id ? { ...lab, ...result.lab } : lab))
        : [...list, { ...result.lab, itemCount: 0, technicians: [] }];
      return merged;
    });
    if (result.lab.archived) shell.removeLab(result.lab.id);
    else shell.addLab(result.lab);
  };

  async function setArchived(lab: LabRow, archived: boolean, viaUndo = false) {
    try {
      const result = await write<LabResult>(archived ? "lab.archive" : "lab.restore", { id: lab.id }, newRequestId());
      apply(result);
      if (viaUndo) return;
      shell.toast(
        archived
          ? { message: `Archived ${lab.name}. Its items and history are kept.`, actionLabel: "Undo", onAction: () => void setArchived(lab, false, true) }
          : { message: `Restored ${lab.name}.` },
      );
    } catch (error) {
      shell.toast({ message: failureText(error) });
    }
  }

  return (
    <div className="stack-lg">
      <header className="page-head">
        <div>
          <h1>{shell.user.role === "technician" ? "My Sites" : "Sites"}</h1>
          <p className="muted">{isAdmin ? "Create sites, set their details and see who works in them." : "The sites you work in."}</p>
        </div>
        {isAdmin && (
          <button type="button" className="button primary" onClick={() => setAdding(true)} aria-expanded={adding}>
            <Icon name="plus" /> Add site
          </button>
        )}
      </header>

      {loadError && (
        <p className="notice" role="status">
          <Icon name="info" /> {loadError}
          <button type="button" className="button quiet" onClick={() => void load()}>
            Refresh
          </button>
        </p>
      )}

      {adding && (
        <LabForm
          title="Add site"
          onCancel={() => setAdding(false)}
          onSaved={(result) => {
            apply(result);
            setAdding(false);
            shell.toast({ message: `Created ${result.lab.name} with code ${result.lab.code}.` });
          }}
        />
      )}

      {labs === null ? (
        <div className="skeleton" role="status" aria-busy="true" aria-label="Loading sites" />
      ) : labs.length === 0 ? (
        <div className="empty">
          <Icon name="flask" size={32} />
          <p>{isAdmin ? "No sites yet." : `You have no site assigned. ${shell.summary.administrators.join(", ") || "An administrator"} can assign you.`}</p>
          {isAdmin && !adding && (
            <button type="button" className="button primary" onClick={() => setAdding(true)}>
              Create your first site
            </button>
          )}
        </div>
      ) : (
        <ul className="lab-cards" data-testid="labs">
          {labs.map((lab) => (
            <li key={lab.id} className="card lab-card" data-archived={lab.archived || undefined}>
              {editing === lab.id ? (
                <LabForm
                  title={`Edit ${lab.name}`}
                  lab={lab}
                  onCancel={() => setEditing(null)}
                  onSaved={(result) => {
                    apply(result);
                    setEditing(null);
                    shell.toast({ message: `Saved changes to ${result.lab.name}.` });
                  }}
                />
              ) : (
                <>
                  <div className="lab-card-head">
                    <span className="tag plain large">{lab.code}</span>
                    <div>
                      <h2>{lab.name}</h2>
                      <p className="muted">{[lab.location, lab.capacity ? `${lab.capacity} seats` : null].filter(Boolean).join(", ") || "Location not recorded"}</p>
                    </div>
                    {lab.archived && (
                      <span className="chip-status">
                        <Icon name="archive" size={16} /> Archived
                      </span>
                    )}
                  </div>
                  <dl className="lab-stats">
                    <div>
                      <dt>Items</dt>
                      <dd>{lab.itemCount}</dd>
                    </div>
                    <div>
                      <dt>Technicians</dt>
                      <dd className={lab.technicians.length ? undefined : "muted"}>{lab.technicians.join(", ") || "None assigned"}</dd>
                    </div>
                  </dl>
                  <div className="actions">
                    {!lab.archived && (
                      <>
                        <Link className="button small primary" href={`/labs/${lab.id}/week/${fridayOnOrAfter(todayIn())}`} aria-label={`Weekly inspection of ${lab.name}`}>
                          <Icon name="check" size={16} /> Weekly inspection
                        </Link>
                        <Link className="button small" href={`/inventory?lab=${lab.id}`}>
                          <Icon name="box" size={16} /> Open inventory
                        </Link>
                      </>
                    )}
                    {isAdmin && !lab.archived && (
                      <button type="button" className="button small" onClick={() => setEditing(lab.id)} aria-label={`Edit ${lab.name}`}>
                        <Icon name="pencil" size={16} /> Edit
                      </button>
                    )}
                    {isAdmin &&
                      (lab.archived ? (
                        <>
                          <button type="button" className="button small" onClick={() => void setArchived(lab, false)} aria-label={`Restore ${lab.name}`}>
                            <Icon name="undo" size={16} /> Restore
                          </button>
                          <button type="button" className="button small danger" onClick={() => setDeleting(lab)} aria-label={`Delete ${lab.name}`}>
                            <Icon name="trash" size={16} /> Delete
                          </button>
                        </>
                      ) : (
                        <button type="button" className="button small" onClick={() => void setArchived(lab, true)} aria-label={`Archive ${lab.name}`}>
                          <Icon name="archive" size={16} /> Archive
                        </button>
                      ))}
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {deleting && (
        <DeleteDialog kind="lab" id={deleting.id} version={deleting.version} onClose={() => setDeleting(null)} onDeleted={() => setLabs((current) => (current ?? []).filter((lab) => lab.id !== deleting.id))} />
      )}
    </div>
  );
}

function LabForm({ title, lab, onCancel, onSaved }: { title: string; lab?: LabRow; onCancel: () => void; onSaved: (result: LabResult) => void }) {
  const [form, setForm] = useState({ name: lab?.name ?? "", code: lab?.code ?? "", location: lab?.location ?? "", capacity: lab?.capacity?.toString() ?? "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const requestId = useRef(newRequestId());
  const issue = (path: string) => issues.find((entry) => entry.path === path)?.message;
  const id = lab ? `lab-${lab.id}` : "lab-new";

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setIssues([]);
    try {
      let result: LabResult;
      if (lab) {
        result = await write<LabResult>("lab.update", { id: lab.id, expectedVersion: lab.version, ...form }, requestId.current);
      } else {
        const created = await write<{ lab: { id: string; code: string; name: string } }>("lab.create", { name: form.name, location: form.location }, requestId.current);
        result = { lab: { ...created.lab, location: form.location.trim() || null, capacity: null, version: 1, archived: false } };
      }
      requestId.current = newRequestId();
      onSaved(result);
    } catch (failure) {
      setError(failure instanceof ApiError && failure.code === "VERSION_CONFLICT" ? "Someone else changed this site. Close this form to see the latest, then edit again." : failureText(failure));
      if (failure instanceof ApiError) setIssues(failure.issues);
    } finally {
      setBusy(false);
    }
  }

  const field = (path: keyof typeof form, label: string, hint?: string, mode?: "numeric") => (
    <div className="field">
      <label className="label" htmlFor={`${id}-${path}`}>
        {label}
      </label>
      <input
        id={`${id}-${path}`}
        type="text"
        inputMode={mode}
        value={form[path]}
        onChange={(event) => setForm({ ...form, [path]: event.target.value })}
        autoComplete="off"
        autoFocus={path === "name"}
        aria-invalid={Boolean(issue(path))}
        aria-describedby={`${id}-${path}-note`}
      />
      <span id={`${id}-${path}-note`} className={issue(path) ? "field-error" : "hint"}>
        {issue(path) ?? hint ?? ""}
      </span>
    </div>
  );

  return (
    <form onSubmit={submit} className={lab ? "stack" : "card stack"} noValidate>
      <h2>{title}</h2>
      {error && issues.length === 0 && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <div className="form-grid">
        {field("name", "Site name", "For example Main workshop.")}
        {lab && field("code", "Code", "Starts every new tag in this site. Existing tags do not change.")}
        {field("location", "Location", "Building, floor or room. Optional.")}
        {lab && field("capacity", "Seats", "How many people it holds. Optional.", "numeric")}
      </div>
      <div className="actions">
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? "Saving…" : lab ? "Save changes" : "Create site"}
        </button>
        <button type="button" className="button quiet" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
