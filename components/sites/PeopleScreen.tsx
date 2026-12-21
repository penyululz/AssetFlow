"use client";

import { FlowRow, ModuleIndex } from "../ui/FlowUI";
import { Button } from "../ui/WorkspaceUI";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { read } from "@/lib/client/api";
import { saveFailureText, useKept, useSaveSettled } from "@/lib/client/save";
import { useManagement } from "../shell/AppShell";
import { DeleteDialog } from "../ui/DeleteDialog";
import { Icon } from "../ui/Icon";
import { useForm } from "../ui/useForm";

export type Person = { id: string; name: string; position: string | null; department: string | null; phone: string | null; email: string | null; note: string | null; active: boolean; itemCount: number; version: number };

type Saved = { person: Person; warning?: string };

/** The people in charge; with `inactive`, inactive people too. */
export function usePeople(inactive = false) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setPeople((await read<{ people: Person[] }>(`/api/people${inactive ? "?inactive=1" : ""}`)).people);
      setError(null);
    } catch (failure) {
      setError(saveFailureText(failure));
      setPeople((current) => current ?? []);
    }
  }, [inactive]);
  useEffect(() => void load(), [load]);
  // A save that finished after its form was closed and opened again still shows up here.
  useSaveSettled(load);
  return { people, error, load };
}

/** The directory of people in charge of equipment. */
export function PeopleScreen({ home }: {home?:SiteOptions} = {}) {
  const [managing, manage] = useState(false);
  const shell = useManagement();
  const canWrite = shell.summary.canAddItems;
  const [showInactive, setShowInactive] = useState(false);
  const [search, setSearch] = useState("");
  const [personId, selectPerson] = useState(()=>shell.hosted?new URLSearchParams(location.search).get("person"):null);
  const [warning, setWarning] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Person | null>(null);
  const { people, error, load } = usePeople(showInactive);
  const openKept = useKept<{ kind: "new" | "edit"; id?: string } | null>(shell.user.id, "people:open", null);
  const open = openKept.value;
  const done = (message: string, saved?: Saved) => {
    openKept.clear();
    setWarning(saved?.warning ?? null);
    shell.toast({ message });
    void load();
  };
  const needle = search.trim().toLowerCase();
  const shown = (people ?? []).filter((person) => personId?person.id===personId:!needle || [person.name, person.position, person.department].some((text) => text?.toLowerCase().includes(needle)));

  if (home?.site && home.assets && !managing && !personId && !open && !error) {
    const register = "/inventory?lab="+home.site.id;
    const directory = people?.filter(person=>person.active);
    return <ModuleIndex group="Resources" site={home.site.name} title="People in charge"
      subtitle="Staff responsible for equipment. Separate from current borrowers."
      primary={home.assetActions.edit?"Assign a person":undefined} run={()=>location.assign(register+"&assign=1")}
      list="Directory" count={directory?.length} related={<>
        <FlowRow icon="box" title="Asset register" detail="View responsibilities" href={register+"&showPerson=1"}/>
        {home.navigation.includes("staff") &&
          <FlowRow icon="people" title="User accounts" detail="Sign-in permissions" href={"/staff?lab="+home.site.id}/>}
      </>}>
      {!directory ? <p aria-busy="true">Loading people…</p> : !directory.length ? !error && <p>No one has been added yet.</p> :
        directory.map(person=><FlowRow key={person.id} icon="people" title={person.name}
          detail={[person.department,person.itemCount+(person.itemCount===1?" asset":" assets")+" across sites"].filter(Boolean).join(" · ")}
          href={register+"&person="+person.id}/>)}
      <Button onClick={()=>manage(true)}>Manage people</Button>
    </ModuleIndex>;
  }
  return (
    <div className="stack-lg">
      {home?.site && home.assets && !open && !error && <Button onClick={()=>{setShowInactive(false);selectPerson(null);manage(false);}}>Directory</Button>}
      <header className="page-head">
        <div>
          <h1>People in charge</h1>
          <p className="muted">The people an item can be put in the charge of. They do not sign in. Someone who has left is made inactive, so the items and history that name them stay readable.</p>
        </div>
        <label className="choice">
          <input type="checkbox" checked={showInactive} onChange={(event) => setShowInactive(event.target.checked)} />
          Show inactive people
        </label>
      </header>
      {error && (
        <p className="notice" role="status">
          <Icon name="info" /> {error}
          <button type="button" className="button quiet" onClick={() => void load()}>
            Refresh
          </button>
        </p>
      )}
      {warning && (
        <p className="notice" role="status">
          <Icon name="info" /> {warning}
        </p>
      )}
      <div className="field">
        <label className="label" htmlFor="people-search">
          Find a person
        </label>
        {personId&&<button type="button" className="button" onClick={()=>selectPerson(null)}>All people</button>}
        <input id="people-search" type="search" value={search} onChange={(event) => {selectPerson(null);setSearch(event.target.value);}} autoComplete="off" />
      </div>
      {people === null ? (
        <div className="skeleton" role="status" aria-busy="true" aria-label="Loading people" />
      ) : (
        <div className="stack" data-testid="people-list">
          {canWrite && !open && (
            <div className="actions">
              <button type="button" className="button small" onClick={() => openKept.set({ kind: "new" })}>
                <Icon name="plus" size={16} /> Add a person
              </button>
            </div>
          )}
          {canWrite && open?.kind === "new" && <PersonForm onCancel={() => openKept.clear()} onStale={load} onSaved={(saved) => done(`Added ${saved.person.name}.`, saved)} />}
          {error && shown.length === 0 ? null : shown.length === 0 ? (
            <p className="muted">{people.length === 0 ? "No one has been added yet." : "No one matches."}</p>
          ) : (
            <ul className="resolution-list">
              {shown.map((person) => (
                <li key={person.id} className="stack">
                  <span>
                    <strong>{person.name}</strong>{" "}
                    <span className="muted">
                      {[person.position, person.department, person.phone, person.email].filter(Boolean).join(", ")}
                      {[person.position, person.department, person.phone, person.email].some(Boolean) ? ". " : ""}
                      {!shell.hosted && <Link href={`/inventory?person=${person.id}`}>
                        {person.itemCount} {person.itemCount === 1 ? "item" : "items"} in their charge
                      </Link>}
                      {person.active ? "" : ". Inactive"}
                    </span>
                  </span>
                  {canWrite && open?.kind === "edit" && open.id === person.id ? (
                    <PersonForm person={person} onCancel={() => openKept.clear()} onStale={load} onSaved={(saved) => done(saved.person.active === person.active ? `Saved ${saved.person.name}.` : saved.person.active ? `${saved.person.name} is active again.` : `${saved.person.name} is now inactive.`, saved)} />
                  ) : (
                    !open && (
                      <div className="actions">
                        {canWrite && (
                          <button type="button" className="button small start" onClick={() => openKept.set({ kind: "edit", id: person.id })} aria-label={`Edit ${person.name}`}>
                            <Icon name="pencil" size={16} /> Edit
                          </button>
                        )}
                        {canWrite && !person.active && (
                          !shell.hosted && <button type="button" className="button small start danger" onClick={() => setDeleting(person)} aria-label={`Delete ${person.name}`}>
                            <Icon name="trash" size={16} /> Delete
                          </button>
                        )}
                      </div>
                    )
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {deleting && <DeleteDialog kind="person" id={deleting.id} version={deleting.version} onClose={() => setDeleting(null)} onDeleted={() => void load()} />}
    </div>
  );
}

function PersonForm({ person, onCancel, onSaved, onStale }: { person?: Person; onCancel: () => void; onSaved: (saved: Saved) => void; onStale: () => void }) {
  const form = useForm(`people:form:${person?.id ?? "new"}`, { name: person?.name ?? "", position: person?.position ?? "", department: person?.department ?? "", phone: person?.phone ?? "", email: person?.email ?? "", note: person?.note ?? "" });
  const activate = useForm(`people:activate:${person?.id ?? "none"}`, null);
  const [issues, setIssues] = useState<{ path: string; message: string }[]>([]);
  const value = form.value;
  const errorFor = (path: string) => issues.find((issue) => issue.path === path)?.message;
  const id = `person-form-${person?.id ?? "new"}`;
  const fields = [
    { key: "name", label: "Name" },
    { key: "position", label: "Position" },
    { key: "department", label: "Department" },
    { key: "phone", label: "Phone" },
    { key: "email", label: "Email" },
    { key: "note", label: "Note" },
  ] as const;
  return (
    <div className="stack inset">
      <form
        className="stack"
        noValidate
        data-testid="person-form"
        onSubmit={(event) => {
          event.preventDefault();
          setIssues([]);
          void form.save<Saved>(person ? "person.update" : "person.create", person ? { id: person.id, expectedVersion: person.version, ...value } : value, onSaved, onStale, (failure) => setIssues(failure.issues));
        }}
      >
        <div className="form-grid">
          {fields.map((field) => (
            <div className="field" key={field.key}>
              <label className="label" htmlFor={`${id}-${field.key}`}>
                {field.label}
              </label>
              <input id={`${id}-${field.key}`} type="text" value={value[field.key]} onChange={(event) => form.set({ ...value, [field.key]: event.target.value })} autoComplete="off" autoFocus={field.key === "name"} aria-invalid={Boolean(errorFor(field.key)) || undefined} />
              {errorFor(field.key) && <span className="error-text">{errorFor(field.key)}</span>}
            </div>
          ))}
        </div>
        {form.problem}
        <div className="actions">
          <button type="submit" className="button primary" disabled={form.busy}>
            {form.busy ? "Saving…" : person ? "Save person" : "Add person"}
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
      {person && (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void activate.save<Saved>("person.activate", { id: person.id, expectedVersion: person.version, active: !person.active }, onSaved, onStale);
          }}
        >
          <button type="submit" className="button small quiet" disabled={activate.busy}>
            {person.active ? "Make inactive" : "Make active"}
          </button>
          {activate.problem}
        </form>
      )}
    </div>
  );
}

type SiteOptions = { site: { id: string; name: string } | null; assets: boolean; assetActions: { edit: boolean }; navigation: readonly string[] };
