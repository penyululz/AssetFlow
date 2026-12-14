"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ApiError, newRequestId, read, write, type Issue } from "@/lib/client/api";
import { clearDraft, getDraft, setDraft } from "@/lib/client/drafts";
import { useEscape } from "@/lib/client/useEscape";
import type { ItemDetail, ItemRow } from "@/lib/client/types";
import { useShell } from "./AppShell";
import { Icon } from "./Icon";
import { looksLikeComputer, OptionalFields, PlacementFields, Stepper, type DetailValues } from "./ItemFields";

type Values = DetailValues & { name: string; quantity: number };
type SaveState = "clean" | "unsaved" | "saving" | "saved" | "failed" | "conflict";

const STATE_TEXT: Record<SaveState, string> = {
  clean: "",
  unsaved: "Unsaved changes",
  saving: "Saving…",
  saved: "Saved",
  failed: "Not saved",
  conflict: "Someone else changed this item",
};

const FIELD_LABELS: Record<string, string> = {
  name: "Item name", quantity: "Quantity", tag: "Tag", location: "Spot", model: "Model", serial: "Serial number",
  purchaseDate: "Purchase date", notes: "Notes", teachingUse: "Teaching use", coreRole: "Core-system role", ipAddress: "IP address", anydeskId: "AnyDesk ID",
};

const toValues = (detail: ItemDetail): Values => ({
  name: detail.name,
  quantity: detail.quantity,
  tag: detail.tag,
  location: detail.location ?? "",
  model: detail.model ?? "",
  serial: detail.serial ?? "",
  purchaseDate: detail.purchaseDate ?? "",
  notes: detail.notes ?? "",
  teachingUse: detail.teachingUse ?? "",
  coreRole: detail.coreRole ?? "",
  ipAddress: detail.ipAddress ?? "",
  anydeskId: detail.anydeskId ?? "",
  specs: detail.specs ?? {},
  productTypeId: detail.productTypeId ?? "",
  custom: detail.custom ?? {},
  placeId: detail.place?.id ?? "",
});

/** Side panel for editing one item. A stale save is never applied silently: the two versions are shown side by side. */
export function ItemEditPanel({ itemId, onClose, onSaved }: { itemId: string; onClose: () => void; onSaved: (item: ItemRow) => void }) {
  const shell = useShell();
  const uid = useId();
  const fieldId = (path: string) => `${uid}-${path}`;
  const draftKey = `edit-item:${itemId}`;

  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const [values, setValues] = useState<Values | null>(null);
  const [version, setVersion] = useState(0);
  const versionRef = useRef(0);
  versionRef.current = version;
  const [state, setState] = useState<SaveState>("clean");
  const [message, setMessage] = useState<string | null>(null);
  const [refId, setRefId] = useState<string | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [latest, setLatest] = useState<ItemDetail | null>(null);
  const requestId = useRef(newRequestId());
  const conflictRef = useRef<HTMLDialogElement>(null);
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    let cancelled = false;
    setDetail(null);
    read<ItemDetail>(`/api/items/${itemId}`)
      .then((loaded) => {
        if (cancelled) return;
        const kept = getDraft<{ values: Values; baseVersion: number }>(shell.user.id, draftKey);
        setDetail(loaded);
        // A kept draft is saved against the version it was started from. If the item changed while the
        // panel was closed, the save is refused as a conflict and both versions are shown, never overwritten.
        setVersion(kept ? kept.baseVersion : loaded.version);
        setValues(kept ? kept.values : toValues(loaded));
        setState(kept ? "unsaved" : "clean");
        requestAnimationFrame(() => document.getElementById(fieldId("name"))?.focus());
      })
      .catch((error) => {
        if (!cancelled) setMessage(error instanceof ApiError ? error.message : "AssetFlow did not answer. Close this panel and try again.");
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemId]);

  const change = (patch: Partial<Values>) => {
    setValues((current) => {
      if (!current) return current;
      const next = { ...current, ...patch };
      setDraft(shell.user.id, draftKey, { values: next, baseVersion: versionRef.current });
      return next;
    });
    setState("unsaved");
  };

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!values || state === "saving") return;
    setState("saving");
    setMessage(null);
    setIssues([]);
    setRefId(null);
    try {
      const result = await write<{ item: ItemRow }>("item.update", { id: itemId, expectedVersion: version, ...values }, requestId.current);
      requestId.current = newRequestId();
      clearDraft(shell.user.id, draftKey);
      setVersion(result.item.version);
      setState("saved");
      onSaved(result.item);
      shell.toast({ message: `Saved changes to ${result.item.name}.` });
      onClose();
    } catch (error) {
      if (error instanceof ApiError && error.code === "VERSION_CONFLICT") {
        requestId.current = newRequestId(); // the next save is a different request, against the newer version
        setState("conflict");
        try {
          setLatest(await read<ItemDetail>(`/api/items/${itemId}`));
          conflictRef.current?.showModal();
        } catch {
          setMessage("Someone else changed this item, and the latest version could not be loaded. Your edits are kept. Try again.");
        }
        return;
      }
      setState("failed");
      if (error instanceof ApiError) {
        setMessage(error.issues.length > 1 ? `${error.issues.length} details need attention.` : error.message);
        setIssues(error.issues);
        setRefId(error.refId);
      } else {
        setMessage("AssetFlow did not answer. Your changes are kept. Try again.");
      }
      requestAnimationFrame(() => document.getElementById(fieldId("errors"))?.focus());
    }
  }

  function close() {
    if (state === "unsaved" || state === "failed" || state === "conflict") {
      shell.toast({ message: "Your edits are kept until you save or discard them.", actionLabel: "Discard edits", onAction: () => clearDraft(shell.user.id, draftKey) });
    }
    onClose();
  }

  useEscape(close);

  const issueFor = (path: string) => issues.find((issue) => issue.path === path)?.message;
  const differences =
    latest && values
      ? Object.keys(FIELD_LABELS).flatMap((key) => {
          const theirs = String(toValues(latest)[key as keyof Values] ?? "");
          const mine = String(values[key as keyof Values] ?? "");
          return theirs === mine ? [] : [{ key, label: FIELD_LABELS[key]!, theirs, mine }];
        })
      : [];

  return (
    <aside
      ref={panelRef}
      className="panel"
      role="dialog"
      aria-labelledby={fieldId("title")}
    >
      <header className="panel-head">
        <h2 id={fieldId("title")}>Edit item</h2>
        <button type="button" className="button quiet icon-button" onClick={close} aria-label="Close Edit item">
          <Icon name="close" />
        </button>
      </header>
      {!values || !detail ? (
        <div className="panel-body">{message ? <p className="notice">{message}</p> : <div className="skeleton" role="status" aria-busy="true" aria-label="Loading item" />}</div>
      ) : (
        <form onSubmit={submit} className="panel-form" noValidate>
          <div className="panel-body stack">
            <p className="edit-identity">
              <span className="tag">{detail.tag}</span>
              <span className="muted">
                {detail.labCode} – {detail.labName}
              </span>
            </p>
            {message && (
              <div className="error-summary" id={fieldId("errors")} tabIndex={-1} role="alert" data-testid="edit-error">
                <p>
                  <Icon name="warning" /> {message}
                </p>
                {issues.length > 0 && (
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
                )}
                {refId && (
                  <p className="muted">
                    Reference <span className="tag plain">{refId}</span>
                  </p>
                )}
              </div>
            )}
            <div className="field">
              <label className="label" htmlFor={fieldId("name")}>
                Item name
              </label>
              <input id={fieldId("name")} type="text" value={values.name} onChange={(event) => change({ name: event.target.value })} autoComplete="off" aria-invalid={Boolean(issueFor("name"))} aria-describedby={issueFor("name") ? fieldId("name-error") : undefined} />
              {issueFor("name") && (
                <span className="field-error" id={fieldId("name-error")}>
                  <Icon name="warning" size={16} />
                  {issueFor("name")}
                </span>
              )}
            </div>
            {detail.tracking === "group" && (
              <div className="field">
                <label className="label" htmlFor={fieldId("quantity")}>
                  How many in the group
                </label>
                <Stepper id={fieldId("quantity")} value={values.quantity} min={1} onChange={(quantity) => change({ quantity })} invalid={Boolean(issueFor("quantity"))} />
              </div>
            )}
            {detail.tracking === "stock" && (
              <p className="hint">
                Balance: {detail.quantity} {detail.stockUnit}. Stock changes are recorded as receive or use movements, not edited here.
              </p>
            )}
            <PlacementFields values={values} onChange={change} labId={detail.labId} fieldId={fieldId} issueFor={issueFor} required={false} canAddPlace={shell.summary.canAddItems} />
            <OptionalFields
              values={values}
              onChange={change}
              fieldId={fieldId}
              issueFor={issueFor}
              excludeId={itemId}
              suggestSpecs={detail.kind === "equipment" && looksLikeComputer(values.name)}
              tagHint="Changing a tag does not free the old one for reuse."
            />
          </div>
          <footer className="panel-foot">
            <span className="save-state" data-state={state} aria-live="polite" data-testid="save-state">
              {STATE_TEXT[state]}
            </span>
            <button type="submit" className="button primary" disabled={state === "saving" || state === "clean"}>
              {state === "saving" ? "Saving…" : "Save changes"}
            </button>
            <button type="button" className="button quiet" onClick={close}>
              Cancel
            </button>
          </footer>
        </form>
      )}

      <dialog ref={conflictRef} className="dialog wide" aria-labelledby={fieldId("conflict")} onCancel={(event) => event.preventDefault()}>
        <div className="stack">
          <h2 id={fieldId("conflict")}>Someone else changed this item</h2>
          <p>Nothing was overwritten. Compare the saved version with your edits, then choose.</p>
          {differences.length === 0 ? (
            <p className="muted">Your edits match what is now saved.</p>
          ) : (
            <table className="compare">
              <thead>
                <tr>
                  <th scope="col">Field</th>
                  <th scope="col">Saved now</th>
                  <th scope="col">Your edit</th>
                </tr>
              </thead>
              <tbody>
                {differences.map((row) => (
                  <tr key={row.key}>
                    <th scope="row">{row.label}</th>
                    <td>{row.theirs || "Blank"}</td>
                    <td>{row.mine || "Blank"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="actions">
            <button
              type="button"
              className="button primary"
              onClick={() => {
                if (latest) {
                  setVersion(latest.version);
                  // The person has now seen the newer version: the draft continues from it.
                  if (values) setDraft(shell.user.id, draftKey, { values, baseVersion: latest.version });
                }
                setState("unsaved");
                conflictRef.current?.close();
              }}
            >
              Keep my edits and review
            </button>
            <button
              type="button"
              className="button"
              onClick={() => {
                if (latest) {
                  setDetail(latest);
                  setValues(toValues(latest));
                  setVersion(latest.version);
                }
                clearDraft(shell.user.id, draftKey);
                setState("clean");
                conflictRef.current?.close();
              }}
            >
              Discard my edits
            </button>
            <a className="button quiet" href={`/inventory/${itemId}`} target="_blank" rel="noreferrer">
              View latest
            </a>
          </div>
        </div>
      </dialog>
    </aside>
  );
}
