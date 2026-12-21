"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, newRequestId, read, write } from "@/lib/client/api";
import { forgetClassification } from "@/lib/client/reference";
import type { RefField, RefOption } from "@/lib/client/types";
import { useManagement } from "../shell/AppShell";
import { DeleteDialog } from "../ui/DeleteDialog";
import {FlowRow,ModuleIndex} from "../ui/FlowUI";
import {Button} from "../ui/WorkspaceUI";
import { Icon } from "../ui/Icon";

const PARENT_FIELD: Record<string, string> = { product_category: "product_group", product_type: "product_category" };
const failureText = (error: unknown) =>
  error instanceof ApiError
    ? error.code === "VERSION_CONFLICT"
      ? "Someone else changed this choice. The list has been refreshed; try again."
      : (error.issues[0]?.message ?? error.message)
    : "Could not confirm whether this was saved. Try again: the same request is sent, so it cannot be applied twice.";

/** Administration of every list of choices: product hierarchy, licence facets, assessment and work options. */
export function ReferenceScreen({home,open,close}:{home?:SiteOptions;open?:(key:string)=>void;close?:()=>void}={}) {
  const [browsing,browse]=useState(false);
  useEffect(()=>{if(home)window.scrollTo(0,0);},[home,browsing]);
  const shell = useManagement();
  const [fields, setFields] = useState<RefField[]>([]);
  const [options, setOptions] = useState<RefOption[] | null>(null);
  const [field, setField] = useState("product_type");
  const [parentFilter, setParentFilter] = useState("");
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  // An archived value being deleted. Built-in values and values in use are refused in the confirmation, with the reason.
  const [deleting, setDeleting] = useState<RefOption | null>(null);
  const [adding, setAdding] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await read<{ fields: RefField[]; options: RefOption[] }>("/api/reference?archived=1");
      setFields(result.fields);
      setOptions(result.options);
      setLoadError(null);
    } catch (error) {
      setLoadError(failureText(error));
      setOptions((current) => current ?? []);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const changed = async (message: string) => {
    forgetClassification();
    setEditing(null);
    setAdding(false);
    shell.toast({ message });
    await load();
  };

  async function setArchived(option: RefOption, archived: boolean, viaUndo = false) {
    try {
      const result=await write<{option:RefOption}>(archived ? "ref.archive" : "ref.restore", { id: option.id, expectedVersion:option.version }, newRequestId());
      forgetClassification();
      await load();
      if (viaUndo) return;
      shell.toast(
        archived
          ? { message: `Archived ${option.label}. Records that use it keep it; it is no longer offered for new ones.`, actionLabel: "Undo", onAction: () => void setArchived(result.option, false, true) }
          : { message: `Restored ${option.label}.` },
      );
    } catch (error) {
      shell.toast({ message: failureText(error) });
    }
  }

  if(home&&!browsing&&!loadError){
    if(!options)return <p role="status" aria-busy="true">Loading reference lists…</p>;
    const groups=[
      ["product_type","Product types","box"],
      ["functional_condition","Conditions","clipboard"],
      ["issue_types","Issue types","wrench"],
    ] as const;
    return <ModuleIndex group="Settings" site={home.site?.name??"Workspace"} title="Reference lists"
      subtitle="Manage the choices shown on equipment records." count={groups.length}
      primary={home.manage.settings?"Asset defaults":undefined} run={()=>open?.("Assets and loans")}
      related={<>
        <FlowRow title="Custom fields" detail="Fields by product" icon="pencil" onClick={()=>open?.("Custom fields")}/>
        <FlowRow title="Settings" detail="All categories" icon="gear" onClick={close}/>
      </>}>
      {groups.map(([key,title,icon])=><FlowRow key={key} title={title} icon={icon}
        detail={options.filter(o=>o.field===key&&!o.archived).slice(0,3).map(o=>o.label).join(", ")||"Add a choice"}
        onClick={()=>{setField(key);setSearch("");setParentFilter("");browse(true);}}/>)}
    </ModuleIndex>;
  }
  const current = fields.find((entry) => entry.key === field);
  const parentField = PARENT_FIELD[field];
  const parents = (options ?? []).filter((option) => option.field === parentField);
  const parentLabel = (id: string | null) => parents.find((option) => option.id === id)?.label ?? "";
  const term = search.trim().toLowerCase();
  const shown = (options ?? []).filter(
    (option) => option.field === field && (!parentFilter || option.parentId === parentFilter) && (!term || option.label.toLowerCase().includes(term)),
  );

  return (
    <div className="stack-lg">
      {home&&<Button onClick={()=>{
        if((adding||editing)&&!window.confirm("Discard this edit and return to reference lists?"))return;
        setAdding(false);setEditing(null);browse(false);
      }}>Reference lists</Button>}
      <header className="page-head">
        <div>
          <h1>Reference data</h1>
          <p className="muted">The lists of choices used across AssetFlow. Renaming or archiving a choice never breaks the records that use it.</p>
        </div>
        <button type="button" className="button primary" onClick={() => setAdding(true)} aria-expanded={adding}>
          <Icon name="plus" /> Add a choice
        </button>
      </header>

      {loadError && (
        <p className="notice" role="status">
          <Icon name="info" /> {loadError}
          <button type="button" className="button quiet" onClick={() => void load()}>
            Refresh
          </button>
        </p>
      )}

      <div className="filters card">
        <div className="field">
          <label className="label" htmlFor="ref-field">
            List
          </label>
          <select
            id="ref-field"
            value={field}
            onChange={(event) => {
              setField(event.target.value);
              setParentFilter("");
              setEditing(null);
              setAdding(false);
            }}
          >
            {fields.map((entry) => (
              <option key={entry.key} value={entry.key}>
                {entry.label}
              </option>
            ))}
          </select>
        </div>
        {parentField && (
          <div className="field">
            <label className="label" htmlFor="ref-parent">
              {parentField === "product_group" ? "Product group" : "Category"}
            </label>
            <select id="ref-parent" value={parentFilter} onChange={(event) => setParentFilter(event.target.value)}>
              <option value="">All</option>
              {parents.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field grow">
          <label className="label" htmlFor="ref-search">
            Find a choice
          </label>
          <input id="ref-search" type="search" value={search} onChange={(event) => setSearch(event.target.value)} autoComplete="off" />
        </div>
      </div>

      {current?.description && <p className="muted">{current.description}</p>}

      {adding && <OptionForm field={field} parents={parents} parentField={parentField} defaultParent={parentFilter} onCancel={() => setAdding(false)} onSaved={(option) => changed(`Added ${option.label}.`)} />}

      {options === null ? (
        <div className="skeleton" role="status" aria-busy="true" aria-label="Loading reference data" />
      ) : loadError && shown.length === 0 ? null : shown.length === 0 ? (
        <div className="empty">
          <Icon name="stack" size={32} />
          <p>No choices match.</p>
        </div>
      ) : (
        <>
          <p className="muted" aria-live="polite" data-testid="ref-count">
            {shown.length} {shown.length === 1 ? "choice" : "choices"}
          </p>
          <table className="plain-table card-table" data-testid="ref-table">
            <thead>
              <tr>
                <th scope="col">Label</th>
                {parentField && <th scope="col">{parentField === "product_group" ? "Product group" : "Category"}</th>}
                {field === "product_type" && <th scope="col">Tag prefix</th>}
                <th scope="col">Meaning</th>
                <th scope="col" className="num">In use</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((option) =>
                editing === option.id ? (
                  <tr key={option.id}>
                    <td colSpan={(parentField ? 5 : 4) + (field === "product_type" ? 1 : 0)}>
                      <OptionForm field={field} option={option} parents={parents} parentField={parentField} onCancel={() => setEditing(null)} onSaved={(saved) => changed(`Saved ${saved.label}.`)} onStale={load} />
                    </td>
                  </tr>
                ) : (
                  <tr key={option.id} data-archived={option.archived || undefined}>
                    <th scope="row" data-label="Label">
                      {option.label}
                      {option.archived && (
                        <span className="chip-status">
                          <Icon name="archive" size={16} /> Archived
                        </span>
                      )}
                    </th>
                    {parentField && <td data-label="Under">{parentLabel(option.parentId)}</td>}
                    {field === "product_type" && (
                      <td data-label="Tag prefix" className={option.tagPrefix ? undefined : "muted"}>
                        {option.tagPrefix ? <code>{option.tagPrefix}</code> : "None (kind letter)"}
                      </td>
                    )}
                    <td data-label="Meaning" className={option.description ? undefined : "muted"}>
                      {option.description ?? "Not described"}
                    </td>
                    <td data-label="In use" className="num">
                      {option.usage}
                    </td>
                    <td className="row-actions-text">
                      <button type="button" className="button small" onClick={() => setEditing(option.id)} aria-label={`Edit ${option.label}`}>
                        <Icon name="pencil" size={16} /> Edit
                      </button>
                      {option.archived ? (
                        <>
                          <button type="button" className="button small" onClick={() => void setArchived(option, false)} aria-label={`Restore ${option.label}`}>
                            <Icon name="undo" size={16} /> Restore
                          </button>
                          {!shell.hosted && <button type="button" className="button small danger" onClick={() => setDeleting(option)} aria-label={`Delete ${option.label}`}>
                            <Icon name="trash" size={16} /> Delete
                          </button>}
                        </>
                      ) : (
                        <button type="button" className="button small" onClick={() => void setArchived(option, true)} aria-label={`Archive ${option.label}`}>
                          <Icon name="archive" size={16} /> Archive
                        </button>
                      )}
                    </td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </>
      )}
      {deleting && <DeleteDialog kind="ref" id={deleting.id} version={deleting.version} onClose={() => setDeleting(null)} onDeleted={() => void load()} />}
    </div>
  );
}

function OptionForm({ field, option, parents, parentField, defaultParent, onCancel, onSaved, onStale }: { field: string; option?: RefOption; parents: RefOption[]; parentField?: string; defaultParent?: string; onCancel: () => void; onSaved: (option: RefOption) => void; onStale?: () => void }) {
  const [label, setLabel] = useState(option?.label ?? "");
  const [description, setDescription] = useState(option?.description ?? "");
  const [tagPrefix, setTagPrefix] = useState(option?.tagPrefix ?? "");
  const [parentId, setParentId] = useState(option?.parentId ?? defaultParent ?? "");
  const hasPrefix = field === "product_type";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(newRequestId());
  const id = option ? `ref-${option.id}` : "ref-new";
  const moved = option && parentField && parentId !== (option.parentId ?? "");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = option
        ? await write<{ option: RefOption }>("ref.update", { id: option.id, expectedVersion: option.version, label, description, parentId: parentField ? parentId || null : undefined, tagPrefix: hasPrefix ? tagPrefix : undefined }, requestId.current)
        : await write<{ option: RefOption }>("ref.create", { field, label, description, parentId: parentField ? parentId : undefined, tagPrefix: hasPrefix ? tagPrefix : undefined }, requestId.current);
      onSaved(result.option);
    } catch (failure) {
      setError(failureText(failure));
      if (failure instanceof ApiError && failure.code === "VERSION_CONFLICT") onStale?.();
      if (failure instanceof ApiError) requestId.current = newRequestId();
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className={option ? "stack" : "card stack"} noValidate>
      <h2>{option ? `Edit ${option.label}` : "Add a choice"}</h2>
      <div className="form-grid">
        <div className="field">
          <label className="label" htmlFor={`${id}-label`}>
            Label
          </label>
          <input id={`${id}-label`} type="text" value={label} onChange={(event) => setLabel(event.target.value)} autoComplete="off" autoFocus aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : undefined} />
        </div>
        {parentField && (
          <div className="field">
            <label className="label" htmlFor={`${id}-parent`}>
              {parentField === "product_group" ? "Product group" : "Category"}
            </label>
            <select id={`${id}-parent`} value={parentId} onChange={(event) => setParentId(event.target.value)}>
              <option value="">Choose one</option>
              {parents.filter((parent) => !parent.archived || parent.id === parentId).map((parent) => (
                <option key={parent.id} value={parent.id}>
                  {parent.label}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      <div className="field">
        <label className="label" htmlFor={`${id}-description`}>
          Meaning (optional)
        </label>
        <input id={`${id}-description`} type="text" value={description} onChange={(event) => setDescription(event.target.value)} autoComplete="off" />
      </div>
      {hasPrefix && (
        <div className="field">
          <label className="label" htmlFor={`${id}-prefix`}>
            Tag prefix (optional)
          </label>
          <input id={`${id}-prefix`} type="text" className="mono" value={tagPrefix} onChange={(event) => setTagPrefix(event.target.value.toUpperCase())} autoComplete="off" maxLength={5} aria-describedby={`${id}-prefix-hint`} />
          <p className="hint" id={`${id}-prefix-hint`}>
            2 to 5 letters or digits, such as PC. New items of this type get tags like L1-PC-001. Leave blank for the kind letter (L1-E-001). Tags already given never change.
          </p>
        </div>
      )}
      {moved && option.usage > 0 && (
        <p className="notice plain">
          <Icon name="info" /> {option.usage} {option.usage === 1 ? "record uses" : "records use"} this choice and will appear under the new parent.
        </p>
      )}
      {error && (
        <p className="error-text" id={`${id}-error`} role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? "Saving…" : option ? "Save changes" : "Add choice"}
        </button>
        <button type="button" className="button quiet" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

type SiteOptions = { site: { id: string; name: string } | null; manage: { settings: boolean } };
