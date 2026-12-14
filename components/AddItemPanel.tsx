"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { ApiError, NetworkError, newRequestId, read, write, type Issue } from "@/lib/client/api";
import { clearDraft, getDraft, setDraft } from "@/lib/client/drafts";
import { missingRequired, requiredSummary } from "@/lib/client/required";
import { useEscape } from "@/lib/client/useEscape";
import type { ItemRow, Kind, LabRef } from "@/lib/client/types";
import { useShell } from "./AppShell";
import { Icon, type IconName } from "./Icon";
import { emptyDetails, looksLikeComputer, OptionalFields, PlacementFields, Stepper, type DetailValues } from "./ItemFields";
import { RequiredMark } from "./PlaceField";

const FORM = "add-item";
const UNDO_MS = 2 * 60 * 1000;
const STOCK_UNITS = ["units", "boxes", "packs", "reams", "bottles", "rolls", "pairs", "sets", "litres", "metres"];
const BASIC_PATHS = ["labId", "kind", "name", "tracking", "quantity", "stockUnit", "productTypeId", "placeId", "location"];
const KIND_CARDS: { kind: Kind; label: string; examples: string; icon: IconName }[] = [
  { kind: "equipment", label: "Equipment", examples: "computer, projector, printer", icon: "monitor" },
  { kind: "tool", label: "Tool", examples: "multimeter, screwdriver", icon: "wrench" },
  { kind: "supply", label: "Supply", examples: "paper, gloves, other consumables", icon: "stack" },
];

type Draft = DetailValues & {
  kind: Kind;
  labId: string;
  name: string;
  tracking: "individual" | "group";
  groupQuantity: number;
  openingQuantity: number;
  stockUnit: string;
};

type Failure = { message: string; issues: Issue[]; refId: string | null; retry: boolean };

function emptyDraft(labs: LabRef[], lastUsed: { labId: string; kind: Kind } | null): Draft {
  return {
    ...emptyDetails(),
    kind: lastUsed?.kind ?? "equipment",
    labId: labs.length === 1 ? labs[0]!.id : (lastUsed?.labId ?? ""),
    name: "",
    tracking: "individual",
    groupQuantity: 2,
    openingQuantity: 0,
    stockUnit: "units",
  };
}

function toPayload(draft: Draft) {
  const supply = draft.kind === "supply";
  const { groupQuantity, openingQuantity, tracking, stockUnit, ...rest } = draft;
  return {
    ...rest,
    tracking: supply ? undefined : tracking,
    quantity: supply ? openingQuantity : tracking === "group" ? groupQuantity : undefined,
    stockUnit: supply ? stockUnit : undefined,
  };
}

const isDirty = (draft: Draft) =>
  Boolean(draft.name || draft.tag || draft.serial || draft.model || draft.location || draft.notes || draft.ipAddress || draft.anydeskId || draft.productTypeId || draft.placeId);

export function AddItemPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const shell = useShell();
  const { user, summary } = shell;
  const labs = summary.labs;
  const uid = useId();
  const fieldId = (path: string) => `${uid}-${path}`;

  const [draft, setDraftState] = useState<Draft>(() => emptyDraft(labs, summary.lastUsed));
  const [phase, setPhase] = useState<"idle" | "saving" | "checking">("idle");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [saved, setSaved] = useState<{ item: ItemRow; at: number; undone: boolean } | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [showForm, setShowForm] = useState(true);
  const [savedCount, setSavedCount] = useState(0);
  const [names, setNames] = useState<string[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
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
    setDraftState(getDraft<Draft>(user.id, FORM) ?? emptyDraft(labs, summary.lastUsed));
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
      read<{ names: string[]; recent: string[] }>(`/api/names?q=${encodeURIComponent(draft.name)}`, { timeoutMs: 5_000 })
        .then((result) => {
          setNames(result.names);
          if (!draft.name.trim()) setRecent(result.recent);
        })
        .catch(() => undefined);
    }, 200);
    return () => clearTimeout(timer);
  }, [open, draft.name]);

  // Undo is offered for two minutes after a save.
  useEffect(() => {
    if (!saved || saved.undone) return setCanUndo(false);
    setCanUndo(true);
    const timer = setTimeout(() => setCanUndo(false), Math.max(0, saved.at + UNDO_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [saved]);

  function close() {
    if (isDirty(draft) && showForm) setDraftKept(true);
    onClose();
    if (opener.current instanceof HTMLElement) opener.current.focus();
  }

  useEscape(close, open);

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && formRef.current && anotherRef.current) {
      event.preventDefault();
      formRef.current.requestSubmit(anotherRef.current);
      return;
    }
    const target = event.target as HTMLElement;
    const typing = target instanceof HTMLInputElement ? !["radio", "checkbox"].includes(target.type) : target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
    if (!typing && ["1", "2", "3"].includes(event.key) && showForm && labs.length > 0) {
      update({ kind: KIND_CARDS[Number(event.key) - 1]!.kind });
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const addAnother = submitter?.value === "another";
    const labId = labs.length === 1 ? labs[0]!.id : draft.labId;
    // Nothing is sent until the required fields are filled in; the list at the top says which are missing.
    const missing = missingRequired({ labId, name: draft.name, productTypeId: draft.productTypeId, placeId: draft.placeId });
    if (missing.length) {
      setFailure({ message: requiredSummary(missing), issues: missing, refId: null, retry: false });
      requestAnimationFrame(() => document.getElementById(fieldId("errors"))?.focus());
      return;
    }
    setPhase("saving");
    setFailure(null);
    try {
      const payload = toPayload({ ...draft, labId });
      const result = await write<{ item: ItemRow }>("item.create", payload, requestId.current, { onUncertain: () => setPhase("checking") });
      // Saved. From here on nothing (not even a failed list refresh) can make it "unsaved".
      requestId.current = newRequestId();
      shell.announceItem(result.item);
      shell.rememberLastUsed({ labId: result.item.labId, kind: draft.kind });
      setSaved({ item: result.item, at: Date.now(), undone: false });
      setSavedCount((count) => count + 1);
      clearDraft(user.id, FORM);
      if (addAnother) {
        setDraftState({ ...draft, tag: "", serial: "", ipAddress: "", anydeskId: "" });
        setShowForm(true);
        requestAnimationFrame(() => {
          const tag = document.getElementById(fieldId("tag"));
          (detailsRef.current?.open && tag ? tag : document.getElementById(fieldId("name")))?.focus();
        });
      } else {
        setDraftState(emptyDraft(labs, { labId: result.item.labId, kind: draft.kind }));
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
        if (error.issues.some((issue) => !BASIC_PATHS.includes(issue.path)) && detailsRef.current) detailsRef.current.open = true;
      } else if (error instanceof NetworkError) {
        setFailure({ message: "AssetFlow did not answer. Your item is not lost.", issues: [], refId: null, retry: true });
      } else {
        setFailure({ message: "Something went wrong in this page. Your entries are kept. Try again.", issues: [], refId: null, retry: true });
      }
      requestAnimationFrame(() => document.getElementById(fieldId("errors"))?.focus());
    } finally {
      setPhase("idle");
    }
  }

  async function undo() {
    if (!saved || undoBusy) return;
    setUndoBusy(true);
    try {
      const result = await write<{ item: ItemRow }>("item.archive", { id: saved.item.id, expectedVersion: saved.item.version }, newRequestId());
      shell.announceItem(result.item);
      setSaved({ ...saved, undone: true });
      setSavedCount((count) => Math.max(0, count - 1));
    } catch (error) {
      shell.toast({ message: error instanceof ApiError ? error.message : "AssetFlow did not answer. The item is still saved." });
    } finally {
      setUndoBusy(false);
    }
  }

  const issueFor = (path: string) => failure?.issues.find((issue) => issue.path === path)?.message;
  const fieldError = (path: string) =>
    issueFor(path) ? (
      <span className="field-error" id={fieldId(`${path}-error`)}>
        <Icon name="warning" size={16} />
        {issueFor(path)}
      </span>
    ) : null;
  const errorId = (path: string) => (issueFor(path) ? fieldId(`${path}-error`) : undefined);

  const supply = draft.kind === "supply";
  const typed = draft.name.trim().replace(/\s+/g, " ").toLowerCase();
  const nameIsNew = typed.length > 0 && !names.some((name) => name.toLowerCase() === typed);
  const lab = labs.find((entry) => entry.id === (labs.length === 1 ? labs[0]!.id : draft.labId));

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

          {summary.addItemBlock ? (
            <div className="panel-body">
              <BlockedNotice />
            </div>
          ) : labs.length === 0 ? (
            <FirstLab
              onCreated={(created) => {
                update({ labId: created.id });
                // The item form replaces this one; carry focus to its first text field.
                setTimeout(() => document.getElementById(fieldId("name"))?.focus(), 50);
              }}
            />
          ) : (
            <form ref={formRef} onSubmit={submit} className="panel-form" noValidate>
              <div className="panel-body stack">
                <div aria-live="polite">
                  {saved && !saved.undone && (
                    <div className="saved-note" data-testid="saved-note">
                      <Icon name="check" />
                      <div>
                        <p>
                          Saved <strong>{saved.item.name}</strong>, tag <span className="tag">{saved.item.tag}</span>
                        </p>
                        <p className="saved-links">
                          <Link href={`/inventory?highlight=${saved.item.id}`} data-saved-focus onClick={onClose}>
                            View in list
                          </Link>
                          {canUndo && (
                            <button type="button" className="button quiet" onClick={undo} disabled={undoBusy}>
                              {undoBusy ? "Undoing…" : "Undo"}
                            </button>
                          )}
                          {!showForm && (
                            <button type="button" className="button quiet" onClick={() => setShowForm(true)}>
                              Add another item
                            </button>
                          )}
                        </p>
                        {savedCount > 1 && <p className="muted">{savedCount} added this session</p>}
                      </div>
                    </div>
                  )}
                  {saved?.undone && (
                    <div className="notice plain" data-testid="undone-note">
                      <Icon name="info" />
                      <span>
                        Removed {saved.item.name}. Tag <span className="tag small">{saved.item.tag}</span> stays reserved and will not be reused.
                      </span>
                      {!showForm && (
                        <button type="button" className="button quiet" onClick={() => setShowForm(true)}>
                          Add another item
                        </button>
                      )}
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
                        Site
                        {labs.length > 1 && <RequiredMark />}
                      </label>
                      {labs.length === 1 ? (
                        <p id={fieldId("labId")} tabIndex={-1} className="readonly-value">
                          {labs[0]!.code} – {labs[0]!.name}
                        </p>
                      ) : (
                        <select id={fieldId("labId")} value={draft.labId} onChange={(event) => update({ labId: event.target.value })} aria-required="true" aria-invalid={Boolean(issueFor("labId"))} aria-describedby={errorId("labId")}>
                          <option value="">Choose a site</option>
                          {labs.map((entry) => (
                            <option key={entry.id} value={entry.id}>
                              {entry.code} – {entry.name}
                            </option>
                          ))}
                        </select>
                      )}
                      {fieldError("labId")}
                    </div>

                    <div className="field">
                      <label className="label" htmlFor={fieldId("name")}>
                        Item name
                        <RequiredMark />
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
                        aria-describedby={[fieldId("name-hint"), errorId("name")].filter(Boolean).join(" ")}
                      />
                      <datalist id={fieldId("names")}>
                        {names.map((name) => (
                          <option key={name} value={name} />
                        ))}
                      </datalist>
                      <span className="hint" id={fieldId("name-hint")} aria-live="polite">
                        {!typed
                          ? "Type a new name or pick one already in use."
                          : nameIsNew
                            ? `“${draft.name.trim()}” will be added as a new name.`
                            : "This name is already in use. The item will share it."}
                      </span>
                      {!typed && recent.length > 0 && (
                        <div className="chips" role="group" aria-label="Names you used recently">
                          {recent.map((name) => (
                            <button key={name} type="button" className="chip" onClick={() => update({ name })}>
                              {name}
                            </button>
                          ))}
                        </div>
                      )}
                      {fieldError("name")}
                    </div>

                    {supply ? (
                      <div className="field-row">
                        <div className="field">
                          <label className="label" htmlFor={fieldId("quantity")}>
                            Opening quantity
                          </label>
                          <Stepper id={fieldId("quantity")} value={draft.openingQuantity} min={0} onChange={(value) => update({ openingQuantity: value })} describedBy={errorId("quantity")} invalid={Boolean(issueFor("quantity"))} />
                          {fieldError("quantity")}
                        </div>
                        <div className="field">
                          <label className="label" htmlFor={fieldId("stockUnit")}>
                            Stock unit
                          </label>
                          <select id={fieldId("stockUnit")} value={draft.stockUnit} onChange={(event) => update({ stockUnit: event.target.value })} aria-describedby={errorId("stockUnit")}>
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
                            <Stepper id={fieldId("quantity")} value={draft.groupQuantity} min={1} onChange={(value) => update({ groupQuantity: value })} describedBy={errorId("quantity")} invalid={Boolean(issueFor("quantity"))} />
                            {fieldError("quantity")}
                          </div>
                        )}
                        {fieldError("tracking")}
                      </fieldset>
                    )}

                    <PlacementFields values={draft} onChange={update} labId={lab?.id ?? ""} fieldId={fieldId} issueFor={issueFor} required canAddPlace={summary.canAddItems} />

                    <details ref={detailsRef} className="optional">
                      <summary>Optional details</summary>
                      <OptionalFields
                        values={draft}
                        onChange={update}
                        fieldId={fieldId}
                        issueFor={issueFor}
                        suggestSpecs={draft.kind === "equipment" && looksLikeComputer(draft.name)}
                        tagHint={lab ? `Leave blank to get the next ${lab.code} tag.` : "Leave blank to get the next tag for this site."}
                      />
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
        : `You have no site assigned. ${admins} can assign you.`}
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
      setError(failure instanceof ApiError ? failure.message : "AssetFlow did not answer. Your site is not lost. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="panel-form" noValidate>
      <div className="panel-body stack">
        <h3>Create your first site</h3>
        <p className="muted">Items live in a site. Name it now; you can add the rest later.</p>
        <div className="field">
          <label className="label" htmlFor={`${id}-name`}>
            Site name
          </label>
          <input id={`${id}-name`} type="text" value={name} onChange={(event) => setName(event.target.value)} data-autofocus="" aria-required="true" aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : `${id}-hint`} />
          <span className="hint" id={`${id}-hint`}>
            For example Main workshop. It gets the code L1.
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
          {busy ? "Creating…" : "Create site and continue"}
        </button>
      </footer>
    </form>
  );
}
