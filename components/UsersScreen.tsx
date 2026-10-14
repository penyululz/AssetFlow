"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, newRequestId, read, write, type Issue } from "@/lib/client/api";
import type { LabRef, UserRow } from "@/lib/client/types";
import { Icon } from "./Icon";

const failureText = (error: unknown) =>
  error instanceof ApiError ? error.message : "AssetFlow did not answer. Your changes are kept. Try again.";

export function UsersScreen() {
  const [users, setUsers] = useState<UserRow[] | null>(null);
  const [labs, setLabs] = useState<LabRef[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [assigning, setAssigning] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [resetting, setResetting] = useState<string | null>(null);
  const patch = (id: string, change: Partial<UserRow>) => setUsers((current) => (current ?? []).map((row) => (row.id === id ? { ...row, ...change } : row)));

  const load = useCallback(async () => {
    try {
      const result = await read<{ users: UserRow[]; labs: LabRef[] }>("/api/users");
      setUsers(result.users);
      setLabs(result.labs);
      setLoadError(null);
    } catch (error) {
      setLoadError(failureText(error));
      setUsers((current) => current ?? []);
    }
  }, []);
  useEffect(() => void load(), [load]);

  return (
    <div className="stack-lg">
      <header className="page-head">
        <h1>Users and permissions</h1>
      </header>
      {loadError && (
        <p className="notice" role="status">
          <Icon name="info" /> {loadError}
          <button type="button" className="button quiet" onClick={() => void load()}>
            Refresh
          </button>
        </p>
      )}

      <AddStaff
        onCreated={(user) => {
          setUsers((current) => [...(current ?? []), user].sort((a, b) => a.name.localeCompare(b.name)));
          if (user.role === "technician" || user.role === "requester") setAssigning(user.id);
        }}
      />

      {users === null ? (
        <div className="skeleton" role="status" aria-busy="true" aria-label="Loading staff" />
      ) : (
        <ul className="user-list" data-testid="users">
          {users.map((user) => (
            <li key={user.id} className="card">
              <div className="user-head">
                <div>
                  <strong>{user.name}</strong> <span className="muted">{user.login}</span>
                  <div className="muted">
                    {user.role}
                    {(user.role === "technician" || user.role === "requester") && user.labCodes.length > 0 && `: ${user.labCodes.join(", ")}`}
                    {user.mustChangePassword && ", temporary password not changed yet"}
                  </div>
                </div>
                <div className="actions">
                  {(user.role === "technician" || user.role === "requester") && user.active && (
                    <button type="button" className={user.needsLabs ? "button small primary" : "button small"} onClick={() => setAssigning(assigning === user.id ? null : user.id)} aria-expanded={assigning === user.id}>
                      Assign sites
                    </button>
                  )}
                  <button type="button" className="button small" onClick={() => setEditing(editing === user.id ? null : user.id)} aria-expanded={editing === user.id} aria-label={`Edit ${user.name}`}>
                    Edit
                  </button>
                  <button type="button" className="button small" onClick={() => setResetting(resetting === user.id ? null : user.id)} aria-expanded={resetting === user.id} aria-label={`Reset password for ${user.name}`}>
                    Reset password
                  </button>
                </div>
              </div>
              {!user.active && (
                <p className="flag" data-testid="deactivated">
                  <Icon name="info" size={16} /> Deactivated. This person cannot sign in.
                </p>
              )}
              {editing === user.id && (
                <EditUser
                  user={user}
                  onSaved={(change) => {
                    patch(user.id, { ...change, needsLabs: change.role === "technician" && change.active && user.labIds.length === 0 });
                    setEditing(null);
                  }}
                />
              )}
              {resetting === user.id && (
                <ResetPassword
                  user={user}
                  onDone={() => {
                    patch(user.id, { mustChangePassword: true });
                    setResetting(null);
                  }}
                />
              )}
              {user.needsLabs && (
                <p className="flag" data-testid="needs-labs">
                  <Icon name="warning" size={16} /> Technician has no sites. They cannot add items until a site is assigned.
                </p>
              )}
              {assigning === user.id && (
                <AssignLabs
                  user={user}
                  labs={labs}
                  onSaved={(labIds) => {
                    setUsers((current) =>
                      (current ?? []).map((row) =>
                        row.id === user.id
                          ? { ...row, labIds, labCodes: labs.filter((lab) => labIds.includes(lab.id)).map((lab) => lab.code), needsLabs: row.role === "technician" && labIds.length === 0 }
                          : row,
                      ),
                    );
                    setAssigning(null);
                  }}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AssignLabs({ user, labs, onSaved }: { user: UserRow; labs: LabRef[]; onSaved: (labIds: string[]) => void }) {
  const [chosen, setChosen] = useState<string[]>(user.labIds);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(newRequestId());

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await write("assignment.set", { userId: user.id, labIds: chosen }, requestId.current);
      requestId.current = newRequestId();
      onSaved(chosen);
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }

  if (labs.length === 0) return <p className="muted">There are no sites yet. Create one from Add item on Home, then assign it here.</p>;
  return (
    <form onSubmit={submit} className="stack">
      <fieldset className="field">
        <legend className="label">Sites for {user.name}</legend>
        {labs.map((lab) => (
          <label key={lab.id} className="choice">
            <input
              type="checkbox"
              checked={chosen.includes(lab.id)}
              onChange={(event) => setChosen((current) => (event.target.checked ? [...current, lab.id] : current.filter((id) => id !== lab.id)))}
            />
            {lab.code} – {lab.name}
          </label>
        ))}
      </fieldset>
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? "Saving…" : "Save sites"}
        </button>
      </div>
    </form>
  );
}

function AddStaff({ onCreated }: { onCreated: (user: UserRow) => void }) {
  const empty = { name: "", login: "", role: "technician", temporaryPassword: "" };
  const [form, setForm] = useState(empty);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const requestId = useRef(newRequestId());
  const issue = (path: string) => issues.find((entry) => entry.path === path)?.message;
  const detailsRef = useRef<HTMLDetailsElement>(null);
  // Arriving from the Create menu opens the form straight away.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("new") === "1" && detailsRef.current) detailsRef.current.open = true;
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setIssues([]);
    try {
      const result = await write<{ user: { id: string; name: string; login: string; role: UserRow["role"] } }>("user.create", form, requestId.current);
      requestId.current = newRequestId();
      setForm(empty);
      onCreated({ ...result.user, active: true, mustChangePassword: true, version: 1, labIds: [], labCodes: [], needsLabs: result.user.role === "technician" });
    } catch (failure) {
      setError(failureText(failure));
      if (failure instanceof ApiError) setIssues(failure.issues);
    } finally {
      setBusy(false);
    }
  }

  const field = (path: keyof typeof empty, label: string, type = "text", hint?: string) => (
    <div className="field">
      <label className="label" htmlFor={`staff-${path}`}>
        {label}
      </label>
      <input
        id={`staff-${path}`}
        type={type}
        value={form[path]}
        onChange={(event) => setForm({ ...form, [path]: event.target.value })}
        autoComplete="off"
        aria-invalid={Boolean(issue(path))}
        aria-describedby={`staff-${path}-note`}
      />
      <span id={`staff-${path}-note`} className={issue(path) ? "field-error" : "hint"}>
        {issue(path) ?? hint ?? ""}
      </span>
    </div>
  );

  return (
    <details className="card" ref={detailsRef}>
      <summary>Add a staff account</summary>
      <form onSubmit={submit} className="stack">
        {error && issues.length === 0 && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        {field("name", "Name")}
        {field("login", "Login", "text", "For example aisyah@assets.local")}
        <div className="field">
          <label className="label" htmlFor="staff-role">
            Role
          </label>
          <select id="staff-role" value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value })}>
            <option value="technician">Technician: works in assigned sites</option>
            <option value="approver">Approver: reads all sites, reviews reports</option>
            <option value="requester">Requester: submits and follows their own tickets, no inventory access</option>
            <option value="administrator">Administrator: everything</option>
          </select>
        </div>
        {field("temporaryPassword", "Temporary password", "text", "At least 12 characters. They must choose their own at first sign-in.")}
        <div className="actions">
          <button type="submit" className="button primary" disabled={busy}>
            {busy ? "Adding…" : "Add account"}
          </button>
        </div>
      </form>
    </details>
  );
}

function EditUser({ user, onSaved }: { user: UserRow; onSaved: (change: Pick<UserRow, "name" | "role" | "active" | "version">) => void }) {
  const [form, setForm] = useState({ name: user.name, role: user.role, active: user.active });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(newRequestId());

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await write<{ user: Pick<UserRow, "name" | "role" | "active" | "version"> }>("user.update", { id: user.id, expectedVersion: user.version, ...form }, requestId.current);
      requestId.current = newRequestId();
      onSaved(result.user);
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="stack inset">
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <div className="form-grid">
        <div className="field">
          <label className="label" htmlFor={`edit-name-${user.id}`}>
            Name
          </label>
          <input id={`edit-name-${user.id}`} type="text" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} autoComplete="off" />
        </div>
        <div className="field">
          <label className="label" htmlFor={`edit-role-${user.id}`}>
            Role
          </label>
          <select id={`edit-role-${user.id}`} value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value as UserRow["role"] })}>
            <option value="technician">Technician</option>
            <option value="approver">Approver</option>
            <option value="requester">Requester</option>
            <option value="administrator">Administrator</option>
          </select>
        </div>
      </div>
      <label className="choice">
        <input type="checkbox" checked={form.active} onChange={(event) => setForm({ ...form, active: event.target.checked })} />
        Can sign in (untick to deactivate; their records are kept)
      </label>
      <div className="actions">
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? "Saving…" : "Save account"}
        </button>
      </div>
    </form>
  );
}

function ResetPassword({ user, onDone }: { user: UserRow; onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(newRequestId());

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await write("user.resetPassword", { id: user.id, temporaryPassword: password }, requestId.current);
      requestId.current = newRequestId();
      onDone();
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="stack inset">
      <div className="field">
        <label className="label" htmlFor={`reset-${user.id}`}>
          New temporary password for {user.name}
        </label>
        <input id={`reset-${user.id}`} type="text" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="off" aria-describedby={`reset-${user.id}-note`} aria-invalid={Boolean(error)} />
        <span id={`reset-${user.id}-note`} className={error ? "field-error" : "hint"}>
          {error ?? "At least 12 characters. They are signed out everywhere and must choose their own password at the next sign-in."}
        </span>
      </div>
      <div className="actions">
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? "Resetting…" : "Reset password"}
        </button>
      </div>
    </form>
  );
}
