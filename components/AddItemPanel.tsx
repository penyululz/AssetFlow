"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { ApiError, NetworkError, newRequestId, read, write, type Issue } from "@/lib/client/api";
import { clearDraft, getDraft, setDraft } from "@/lib/client/drafts";
import type { ItemRow, Kind, LabRef } from "@/lib/client/types";
import { useShell } from "./AppShell";
import { Icon, type IconName } from "./Icon";

const FORM = "add-item";
const STOCK_UNITS = ["units", "boxes", "packs", "reams", "bottles", "rolls", "pairs", "sets", "litres", "metres"];
const SPEC_FIELDS: [string, string][] = [
  ["cpu", "Processor"],
  ["ram", "Memory"],
  ["storage", "Storage"],
  ["gpu", "Graphics"],
  ["os", "Operating system"],
  ["screen", "Screen"],
  ["network", "Network"],
  ["other", "Other"],
];
const KIND_CARDS: { kind: Kind; label: string; examples: string; icon: IconName }[] = [
  { kind: "equipment", label: "Equipment", examples: "computer, projector, printer", icon: "monitor" },
  { kind: "tool", label: "Tool", examples: "multimeter, screwdriver", icon: "wrench" },
  { kind: "supply", label: "Supply", examples: "paper, gloves, other consumables", icon: "stack" },
];

type Draft = {
  kind: Kind;
  labId: string;
  name: string;
  tracking: "individual" | "group";
  groupQuantity: number;
  openingQuantity: number;
  stockUnit: string;
  tag: string;
  location: string;
  model: string;
  serial: string;
  purchaseDate: string;
  notes: string;
  teachingUse: string;
  coreRole: string;
  ipAddress: string;
  anydeskId: string;
  specs: Record<string, string>;
};

type Failure = { message: string; issues: Issue[]; refId: string | null; retry: boolean };

function emptyDraft(labs: LabRef[], lastUsed: { labId: string; kind: Kind } | null): Draft {
  return {
    kind: lastUsed?.kind ?? "equipment",
    labId: labs.length === 1 ? labs[0]!.id : (lastUsed?.labId ?? ""),
    name: "",
    tracking: "individual",
    groupQuantity: 2,
    openingQuantity: 0,
    stockUnit: "units",
    tag: "",
    location: "",
    model: "",
    serial: "",
    purchaseDate: "",
    notes: "",
    teachingUse: "",
    coreRole: "",
    ipAddress: "",
    anydeskId: "",
    specs: {},
  };
}

function toPayload(draft: Draft) {
  const supply = draft.kind === "supply";
  return {
    labId: draft.labId,
    kind: draft.kind,
    name: draft.name,
    tracking: supply ? undefined : draft.tracking,
    quantity: supply ? draft.openingQuantity : draft.tracking === "group" ? draft.groupQuantity : undefined,
    stockUnit: supply ? draft.stockUnit : undefined,
    tag: draft.tag,
    location: draft.location,
    model: draft.model,
    serial: draft.serial,
    purchaseDate: draft.purchaseDate,
    notes: draft.notes,
    teachingUse: draft.teachingUse,
    coreRole: draft.coreRole,
    ipAddress: draft.ipAddress,
    anydeskId: draft.anydeskId,
    specs: draft.specs,
  };
}

const isDirty = (draft: Draft) =>
  Boolean(draft.name || draft.tag || draft.serial || draft.model || draft.location || draft.notes || draft.ipAddress || draft.anydeskId);

export function AddItemPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const shell = useShell();
  const { user, summary } = shell;
  const uid = useId();
  const fieldId = (path: string) => `${uid}-${path}`;

  const [draft, setDraftState] = useState<Draft>(() => emptyDraft(summary.labs, summary.lastUsed));
  const [phase, setPhase] = useState<"idle" | "saving" | "checking">("idle");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [saved, setSaved] = useState<ItemRow | null>(null);
  const [showForm, setShowForm] = useState(true);
  const [savedCount, setSavedCount] = useState(0);
  const [names, setNames] = useState<string[]>([]);
  const [draftKept, setDraftKept] = useState(false);

  const requestId = useRef(newRequestId());
  const panelRef = useRef<HTMLElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const anotherRef = useRef<HTMLButtonElement>(null);
  const opener = useRef<Element | null>(null);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const busy = phase !== "idle";

  const update = (patch: Partial<Draft>) => {
    setDraftState((current) => {
      const next = { ...current, ...patch };
      setDraft(user.id, FORM, next);
      return next;
    });
  };

  // Opening: restore a kept draft, remember what had focus, move focus into the panel.
  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement;
    setDraftKept(false);
    const kept = getDraft<Draft>(user.id, FORM);
    setDraftState(kept ?? emptyDraft(summary.labs, summary.lastUsed));
    setShowForm(true);
    setSaved(null);
    setFailure(null);
    requestAnimationFrame(() => panelRef.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Name suggestions are a convenience read: if it fails, typing a name still works.
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      read<{ names: string[] }>(`/api/names?q=${encodeURIComponent(draft.name)}`, { timeoutMs: 5_000 })
        .then((result) => setNames(result.names))
        .catch(() => undefined);
    }, 200);
    return () => clearTimeout(timer);
  }, [open, draft.name]);

  function close() {
    if (isDirty(draft) && !saved) setDraftKept(true);
    onClose();
    if (opener.current instanceof HTMLElement) opener.current.focus();
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && formRef.current && anotherRef.current) {
      event.preventDefault();
      formRef.current.requestSubmit(anotherRef.current);
      return;
    }
    const target = event.target as HTMLElement;
    const typing = target instanceof HTMLInputElement ? !["radio", "checkbox"].includes(target.type) : target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
    if (!typing && ["1", "2", "3"].includes(event.key) && showForm && summary.labs.length > 0) {
      update({ kind: KIND_CARDS[Number(event.key) - 1]!.kind });
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const addAnother = submitter?.value === "another";
    setPhase("saving");
    setFailure(null);
    try {
      const result = await write<{ item: ItemRow }>("item.create", toPayload({ ...draft, labId: labs.length === 1 ? labs[0]!.id : draft.labId }), requestId.current, {
        onUncertain: () => setPhase("checking"),
      });
      // Saved. From here on nothing (not even a failed list refresh) can make it "unsaved".
      requestId.current = newRequestId();
      shell.announceItem(result.item);
      shell.rememberLastUsed({ labId: draft.labId, kind: draft.kind });
      setSaved(result.item);
      setSavedCount((count) => count + 1);
      if (addAnother) {
        const next: Draft = { ...draft, tag: "", serial: "", ipAddress: "", anydeskId: "" };
        setDraftState(next);
        clearDraft(user.id, FORM);
        setShowForm(true);
        requestAnimationFrame(() => {
          const tag = document.getElementById(fieldId("tag"));
          const target = detailsRef.current?.open && tag ? tag : document.getElementById(fieldId("name"));
          target?.focus();
        });
      } else {
        clearDraft(user.id, FORM);
        setDraftState(emptyDraft(summary.labs, { labId: draft.labId, kind: draft.kind }));
        setShowForm(false);
        requestAnimationFrame(() => panelRef.current?.querySelector<HTMLElement>("[data-saved-focus]")?.focus());
      }
    } catch (error) {
      if (error instanceof ApiError) {
        setFailure({
          message: error.issues.length > 1 ? `${error.issues.length} details need attention. Nothing was saved yet.` : error.message,
          issues: error.issues,
          refId: error.refId,
          retry: error.status >= 500,
        });
        if (error.issues.some((issue) => !["labId", "kind", "name", "tracking", "quantity", "stockUnit"].includes(issue.path)) && detailsRef.current) {
          detailsRef.current.open = true;
        }
      } else if (error instanceof NetworkError) {
        setFailure({ message: "Couldn't reach the host. Your item is not lost.", issues: [], refId: null, retry: true });
      } else {
        setFailure({ message: "Something went wrong in this page. Your entries are kept. Try again.", issues: [], refId: null, retry: true });
      }
      requestAnimationFrame(() => document.getElementById(fieldId("errors"))?.focus());
    } finally {
      setPhase("idle");
    }
  }

  const labs = summary.labs;
  const issueFor = (path: string) => failure?.issues.find((issue) => issue.path === path)?.message;
  const describedBy = (path: string, hint?: boolean) =>
    [issueFor(path) ? fieldId(`${path}-error`) : null, hint ? fieldId(`${path}-hint`) : null].filter(Boolean).join(" ") || undefined;
  const fieldError = (path: string) =>
    issueFor(path) ? (
      <span className="field-error" id={fieldId(`${path}-error`)}>
        <Icon name="warning" size={16} />
        {issueFor(path)}
      </span>
    ) : null;

  const supply = draft.kind === "supply";

  return (
    <>
      {!open && draftKept && (
        <div className="toast" role="status">
          Draft kept
          <button
            type="button"
            className="button quiet"
            onClick={() => {
              setDraftKept(false);
              shell.openAddItem();
            }}
          >
            Reopen
          </button>
          <button
            type="button"
            className="button quiet"
            onClick={() => {
              clearDraft(user.id, FORM);
              setDraftKept(false);
            }}
          >
            Discard draft
          </button>
        </div>
      )}
      {open && (
        <aside ref={panelRef} className="panel" role="dialog" aria-labelledby={fieldId("title")} onKeyDown={onKeyDown}>
          <header className="panel-head">
            <h2 id={fieldId("title")}>Add item</h2>
            <button type="button" className="button quiet icon-button" onClick={close} aria-label="Close Add item">
              <Icon name="close" />
            </button>
          </header>

          {summary.addItemBlock === "technician-no-labs" || summary.addItemBlock === "approver-read-only" ? (
            <div className="panel-body">
              <BlockedNotice />
            </div>
          ) : labs.length === 0 ? (
            <FirstLab
              onCreated={(lab) => {
                update({ labId: lab.id });
                // The item form replaces this one; carry focus to its first text field.
                setTimeout(() => document.getElementById(fieldId("name"))?.focus(), 50);
              }}
            />
          ) : (
            <form ref={formRef} onSubmit={submit} className="panel-form" noValidate>
              <div className="panel-body stack">
                <div aria-live="polite">
                  {saved && (
                    <div className="saved-note" data-testid="saved-note">
                      <Icon name="check" />
                      <div>
                        <p>
                          Saved <strong>{saved.name}</strong>, tag <span className="tag">{saved.tag}</span>
                        </p>
                        <p className="saved-links">
                          <Link href={`/inventory?highlight=${saved.id}`} data-saved-focus onClick={onClose}>
                            View in list
                          </Link>
                          {!showForm && (
                            <button type="button" className="button quiet" onClick={() => setShowForm(true)}>
                              Add another item
                            </button>
                          )}
                          {savedCount > 1 && <span className="muted">{savedCount} added this session</span>}
                        </p>
                      </div>
                    </div>
                  )}
                </div>

                {failure && (
                  <div className="error-summary" id={fieldId("errors")} tabIndex={-1} role="alert" data-testid="error-summary">
                    <p>
                      <Icon name="warning" /> {failure.message}
                    </p>
                    {failure.issues.length > 0 && (
                      <ul>
                        {failure.issues.map((issue) => (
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
                    )}
                    {failure.refId && (
                      <p className="muted">
                        Reference <span className="tag plain">{failure.refId}</span>
                      </p>
                    )}
                  </div>
                )}

                {showForm && (
                  <>
                    <fieldset className="kind-cards">
                      <legend className="label">What kind of item is it?</legend>
                      {KIND_CARDS.map((card, index) => (
                        <label key={card.kind} className="kind-card">
                          <input
                            type="radio"
                            name="kind"
                            value={card.kind}
                            checked={draft.kind === card.kind}
                            onChange={() => update({ kind: card.kind })}
                            data-autofocus={draft.kind === card.kind ? "" : undefined}
                          />
                          <Icon name={card.icon} size={24} />
                          <span className="kind-name">
                            {card.label} <kbd aria-hidden="true">{index + 1}</kbd>
                          </span>
                          <span className="muted">{card.examples}</span>
                        </label>
                      ))}
                    </fieldset>

                    <div className="field">
                      <label className="label" htmlFor={fieldId("labId")}>
                        Lab
                      </label>
                      {labs.length === 1 ? (
                        <p id={fieldId("labId")} tabIndex={-1} className="readonly-value">
                          {labs[0]!.code} – {labs[0]!.name}
                        </p>
                      ) : (
                        <select
                          id={fieldId("labId")}
                          value={draft.labId}
                          onChange={(event) => update({ labId: event.target.value })}
                          aria-invalid={Boolean(issueFor("labId"))}
                          aria-describedby={describedBy("labId")}
                        >
                          <option value="">Choose a lab</option>
                          {labs.map((lab) => (
                            <option key={lab.id} value={lab.id}>
                              {lab.code} – {lab.name}
                            </option>
                          ))}
                        </select>
                      )}
                      {fieldError("labId")}
                    </div>

                    <div className="field">
                      <label className="label" htmlFor={fieldId("name")}>
                        Item name
                      </label>
                      <input
                        id={fieldId("name")}
                        type="text"
                        value={draft.name}
                        onChange={(event) => update({ name: event.target.value })}
                        list={fieldId("names")}
                        autoComplete="off"
                        enterKeyHint="done"
                        aria-required="true"
                        aria-invalid={Boolean(issueFor("name"))}
                        aria-describedby={describedBy("name", true)}
                      />
                      <datalist id={fieldId("names")}>
                        {names.map((name) => (
                          <option key={name} value={name} />
                        ))}
                      </datalist>
                      <span className="hint" id={fieldId("name-hint")}>
                        Type a new name or pick one already in use.
                      </span>
                      {fieldError("name")}
                    </div>

                    {supply ? (
                      <div className="field-row">
                        <div className="field">
                          <label className="label" htmlFor={fieldId("quantity")}>
                            Opening quantity
                          </label>
                          <Stepper id={fieldId("quantity")} value={draft.openingQuantity} min={0} onChange={(value) => update({ openingQuantity: value })} describedBy={describedBy("quantity")} invalid={Boolean(issueFor("quantity"))} />
                          {fieldError("quantity")}
                        </div>
                        <div className="field">
                          <label className="label" htmlFor={fieldId("stockUnit")}>
                            Stock unit
                          </label>
                          <select id={fieldId("stockUnit")} value={draft.stockUnit} onChange={(event) => update({ stockUnit: event.target.value })} aria-describedby={describedBy("stockUnit")}>
                            {STOCK_UNITS.map((unit) => (
                              <option key={unit}>{unit}</option>
                            ))}
                          </select>
                          {fieldError("stockUnit")}
                        </div>
                      </div>
                    ) : (
                      <fieldset className="field" id={fieldId("tracking")} tabIndex={-1}>
                        <legend className="label">How is it counted?</legend>
                        <label className="choice">
                          <input type="radio" name="tracking" checked={draft.tracking === "individual"} onChange={() => update({ tracking: "individual" })} />
                          One individual asset
                        </label>
                        <label className="choice">
                          <input type="radio" name="tracking" checked={draft.tracking === "group"} onChange={() => update({ tracking: "group" })} />
                          Grouped quantity
                        </label>
                        {draft.tracking === "group" && (
                          <div className="field">
                            <label className="label" htmlFor={fieldId("quantity")}>
                              How many
                            </label>
                            <Stepper id={fieldId("quantity")} value={draft.groupQuantity} min={1} onChange={(value) => update({ groupQuantity: value })} describedBy={describedBy("quantity")} invalid={Boolean(issueFor("quantity"))} />
                            {fieldError("quantity")}
                          </div>
                        )}
                        {fieldError("tracking")}
                      </fieldset>
                    )}

                    <details ref={detailsRef} className="optional">
                      <summary>Optional details</summary>
                      <div className="stack">
                        <TextField id={fieldId("tag")} label="Tag" hint="Leave blank to get the next tag for this lab." mono value={draft.tag} onChange={(tag) => update({ tag })} error={fieldError("tag")} describedBy={describedBy("tag", true)} hintId={fieldId("tag-hint")} />
                        <TextField id={fieldId("location")} label="Location" value={draft.location} onChange={(location) => update({ location })} error={fieldError("location")} describedBy={describedBy("location")} />
                        <TextField id={fieldId("model")} label="Model" value={draft.model} onChange={(model) => update({ model })} error={fieldError("model")} describedBy={describedBy("model")} />
                        <TextField id={fieldId("serial")} label="Serial number" value={draft.serial} onChange={(serial) => update({ serial })} error={fieldError("serial")} describedBy={describedBy("serial")} />
                        <TextField id={fieldId("purchaseDate")} label="Purchase date" type="date" value={draft.purchaseDate} onChange={(purchaseDate) => update({ purchaseDate })} error={fieldError("purchaseDate")} describedBy={describedBy("purchaseDate")} />
                        <TextField id={fieldId("ipAddress")} label="IP address" hint="IPv4 or IPv6, for example 10.1.2.30." inputMode="text" value={draft.ipAddress} onChange={(ipAddress) => update({ ipAddress })} error={fieldError("ipAddress")} describedBy={describedBy("ipAddress", true)} hintId={fieldId("ipAddress-hint")} />
                        <TextField id={fieldId("anydeskId")} label="AnyDesk ID" hint="The number shown in AnyDesk on that computer." value={draft.anydeskId} onChange={(anydeskId) => update({ anydeskId })} error={fieldError("anydeskId")} describedBy={describedBy("anydeskId", true)} hintId={fieldId("anydeskId-hint")} />
                        <TextField id={fieldId("teachingUse")} label="Teaching use" value={draft.teachingUse} onChange={(teachingUse) => update({ teachingUse })} error={fieldError("teachingUse")} describedBy={describedBy("teachingUse")} />
                        <TextField id={fieldId("coreRole")} label="Core-system role" hint="For example network switch, UPS or instructor PC." value={draft.coreRole} onChange={(coreRole) => update({ coreRole })} error={fieldError("coreRole")} describedBy={describedBy("coreRole", true)} hintId={fieldId("coreRole-hint")} />
                        <fieldset className="field">
                          <legend className="label">Computer specifications</legend>
                          <div className="spec-grid">
                            {SPEC_FIELDS.map(([key, label]) => (
                              <TextField key={key} id={fieldId(`specs.${key}`)} label={label} value={draft.specs[key] ?? ""} onChange={(value) => update({ specs: { ...draft.specs, [key]: value } })} error={fieldError(`specs.${key}`)} describedBy={describedBy(`specs.${key}`)} />
                            ))}
                          </div>
                        </fieldset>
                        <div className="field">
                          <label className="label" htmlFor={fieldId("notes")}>
                            Notes
                          </label>
                          <textarea id={fieldId("notes")} rows={3} value={draft.notes} onChange={(event) => update({ notes: event.target.value })} aria-describedby={describedBy("notes")} />
                          {fieldError("notes")}
                        </div>
                      </div>
                    </details>
                  </>
                )}
              </div>

              {showForm && (
                <footer className="panel-foot">
                  <span className="save-state" aria-live="polite">
                    {phase === "checking" ? "Checking whether your save went through…" : ""}
                  </span>
                  {/* Save item is first in the form, so Enter in any text field saves. */}
                  <button type="submit" name="intent" value="save" className="button primary" disabled={busy}>
                    {busy ? "Saving…" : failure?.retry ? "Retry" : "Save item"}
                  </button>
                  <button ref={anotherRef} type="submit" name="intent" value="another" className="button" disabled={busy}>
                    Save &amp; add another
                  </button>
                  <button type="button" className="button quiet" onClick={close}>
                    Cancel
                  </button>
                </footer>
              )}
            </form>
          )}
        </aside>
      )}
    </>
  );
}

function BlockedNotice() {
  const { summary } = useShell();
  const admins = summary.administrators.length ? summary.administrators.join(", ") : "An administrator";
  return (
    <p className="notice" data-testid="add-item-blocked">
      <Icon name="info" />
      {summary.addItemBlock === "approver-read-only"
        ? `Inventory is read-only for your role. ${admins} can add items.`
        : `You have no lab assigned. ${admins} can assign you.`}
    </p>
  );
}

/** Administrator with no labs yet: create the first lab here, then carry straight on to the item. */
function FirstLab({ onCreated }: { onCreated: (lab: LabRef) => void }) {
  const shell = useShell();
  const id = useId();
  const [name, setName] = useState("");
  const [location, setLocation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(newRequestId());

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await write<{ lab: LabRef }>("lab.create", { name, location }, requestId.current);
      requestId.current = newRequestId();
      shell.addLab(result.lab);
      onCreated(result.lab);
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "Couldn't reach the host. Your lab is not lost. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="panel-form" noValidate>
      <div className="panel-body stack">
        <h3>Create your first lab</h3>
        <p className="muted">Items live in a lab. Name it now; you can add the rest later.</p>
        <div className="field">
          <label className="label" htmlFor={`${id}-name`}>
            Lab name
          </label>
          <input id={`${id}-name`} type="text" value={name} onChange={(event) => setName(event.target.value)} data-autofocus="" aria-required="true" aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : `${id}-hint`} />
          <span className="hint" id={`${id}-hint`}>
            For example Electronics Lab. It gets the code L1.
          </span>
          {error && (
            <span className="field-error" id={`${id}-error`} role="alert">
              <Icon name="warning" size={16} />
              {error}
            </span>
          )}
        </div>
        <div className="field">
          <label className="label" htmlFor={`${id}-location`}>
            Location (optional)
          </label>
          <input id={`${id}-location`} type="text" value={location} onChange={(event) => setLocation(event.target.value)} />
        </div>
      </div>
      <footer className="panel-foot">
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? "Creating…" : "Create lab and continue"}
        </button>
      </footer>
    </form>
  );
}

function Stepper({ id, value, min, onChange, describedBy, invalid }: { id: string; value: number; min: number; onChange: (value: number) => void; describedBy?: string; invalid?: boolean }) {
  const clamp = (next: number) => onChange(Math.max(min, Math.min(1_000_000, Math.trunc(Number.isFinite(next) ? next : min))));
  return (
    <div className="stepper">
      <button type="button" className="button" onClick={() => clamp(value - 1)} aria-label="One fewer" disabled={value <= min}>
        −
      </button>
      <input id={id} type="number" inputMode="numeric" min={min} step={1} value={value} onChange={(event) => clamp(event.target.valueAsNumber)} aria-describedby={describedBy} aria-invalid={invalid} />
      <button type="button" className="button" onClick={() => clamp(value + 1)} aria-label="One more">
        +
      </button>
    </div>
  );
}

function TextField(props: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  hintId?: string;
  type?: string;
  inputMode?: "text" | "numeric";
  mono?: boolean;
  error: React.ReactNode;
  describedBy?: string;
}) {
  return (
    <div className="field">
      <label className="label" htmlFor={props.id}>
        {props.label}
      </label>
      <input
        id={props.id}
        type={props.type ?? "text"}
        inputMode={props.inputMode}
        className={props.mono ? "mono" : undefined}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        autoComplete="off"
        aria-invalid={Boolean(props.error)}
        aria-describedby={props.describedBy}
      />
      {props.hint && (
        <span className="hint" id={props.hintId}>
          {props.hint}
        </span>
      )}
      {props.error}
    </div>
  );
}
