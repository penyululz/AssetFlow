"use client";

import { useCallback, useEffect, useState } from "react";
import { newRequestId, read, write } from "@/lib/client/api";
import { saveFailureText } from "@/lib/client/save";
import { Icon } from "./Icon";

type Choice = { value: string; label: string };

/**
 * A filter that takes several choices at once: a record matches if it has ANY of the ticked ones.
 * The value is the ticked choices joined by commas, which is how the address bar and the host carry it.
 */
export function MultiFilter({ id, label, choices, value, onChange }: { id: string; label: string; choices: Choice[]; value: string; onChange: (value: string) => void }) {
  const chosen = value ? value.split(",") : [];
  const toggle = (choice: string, on: boolean) => onChange((on ? [...chosen, choice] : chosen.filter((entry) => entry !== choice)).join(","));
  const names = choices.filter((choice) => chosen.includes(choice.value)).map((choice) => choice.label);
  return (
    <details className="multi-filter" id={id}>
      <summary className="button">
        <span className="label">{label}</span>
        <span data-testid={`${id}-summary`}>{names.length === 0 ? "Any" : names.length <= 2 ? names.join(" or ") : `${names.length} chosen`}</span>
      </summary>
      <fieldset className="multi-filter-list">
        <legend className="visually-hidden">{label}: any of</legend>
        {choices.map((choice) => (
          <label key={choice.value} className="choice">
            <input type="checkbox" checked={chosen.includes(choice.value)} onChange={(event) => toggle(choice.value, event.target.checked)} />
            {choice.label}
          </label>
        ))}
        {chosen.length > 0 && (
          <button type="button" className="button small quiet" onClick={() => onChange("")}>
            Clear
          </button>
        )}
      </fieldset>
    </details>
  );
}

export type SavedView = { id: string; name: string; query: string; hiddenColumns: string[] };

/** The person's own saved views of a list: apply one, save the current filters and columns under a name, or delete one. */
export function SavedViews({ screen, query, hiddenColumns, onApply }: { screen: string; query: string; hiddenColumns: string[]; onApply: (view: SavedView) => void }) {
  const [views, setViews] = useState<SavedView[]>([]);
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    read<{ views: SavedView[] }>(`/api/views?screen=${screen}`, { timeoutMs: 8_000 })
      .then((result) => setViews(result.views))
      .catch(() => undefined); // a convenience: the list works without it
  }, [screen]);
  useEffect(load, [load]);

  async function run(action: string, payload: unknown, done: string) {
    setBusy(true);
    setMessage(null);
    try {
      // Saving a view again under the same name, or deleting one twice, ends in the same state, so a fresh ID is safe.
      const result = await write<{ views: SavedView[] }>(action, payload, newRequestId());
      setViews(result.views);
      setMessage(done);
      return true;
    } catch (failure) {
      setMessage(saveFailureText(failure));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="saved-views" data-testid="saved-views">
      {views.length > 0 && (
        <div className="field">
          <label className="label" htmlFor={`${screen}-view`}>
            Saved view
          </label>
          <div className="actions">
            <select
              id={`${screen}-view`}
              value={chosen}
              onChange={(event) => {
                setChosen(event.target.value);
                const view = views.find((entry) => entry.id === event.target.value);
                if (view) onApply(view);
              }}
            >
              <option value="">Choose a view</option>
              {views.map((view) => (
                <option key={view.id} value={view.id}>
                  {view.name}
                </option>
              ))}
            </select>
            {chosen && (
              <button type="button" className="button quiet" disabled={busy} onClick={async () => (await run("view.delete", { id: chosen }, "View deleted.")) && setChosen("")}>
                Delete this view
              </button>
            )}
          </div>
        </div>
      )}
      <form
        className="field"
        noValidate
        onSubmit={async (event) => {
          event.preventDefault();
          if (await run("view.save", { screen, name, query, hiddenColumns }, `Saved as “${name.trim()}”.`)) setName("");
        }}
      >
        <label className="label" htmlFor={`${screen}-view-name`}>
          Save these filters and columns as
        </label>
        <div className="actions">
          <input id={`${screen}-view-name`} type="text" value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" placeholder="For example: Not working, main site" />
          <button type="submit" className="button" disabled={busy || !name.trim()}>
            Save view
          </button>
        </div>
      </form>
      {message && (
        <p className="hint" role="status">
          {message}
        </p>
      )}
    </div>
  );
}

/** Which optional columns of a table are shown. The choice is remembered on this device, and saved with a view. */
export function ColumnChooser({ columns, hidden, onChange }: { columns: { key: string; label: string }[]; hidden: string[]; onChange: (hidden: string[]) => void }) {
  return (
    <details className="multi-filter">
      <summary className="button">
        <Icon name="columns" size={16} /> <span>Columns</span>
      </summary>
      <fieldset className="multi-filter-list">
        <legend className="visually-hidden">Columns shown</legend>
        {columns.map((column) => (
          <label key={column.key} className="choice">
            <input type="checkbox" checked={!hidden.includes(column.key)} onChange={(event) => onChange(event.target.checked ? hidden.filter((key) => key !== column.key) : [...hidden, column.key])} />
            {column.label}
          </label>
        ))}
      </fieldset>
    </details>
  );
}

/** The off-by-default columns whose on-offer choice has not been saved yet: they stay hidden whatever else was saved. A malformed record counts as nothing known. */
export function unseenColumns(screen: string, initiallyHidden: string[]): string[] {
  let known: unknown = [];
  try {
    known = JSON.parse(window.localStorage.getItem(`am-columns-${screen}-known`) ?? "[]");
  } catch {
    known = [];
  }
  return initiallyHidden.filter((key) => !(Array.isArray(known) && known.includes(key)));
}

/** Reads and writes the hidden columns of a screen on this device. */
export function useHiddenColumns(screen: string, initiallyHidden: string[] = []): [string[], (hidden: string[]) => void] {
  const [hidden, setHidden] = useState<string[]>(initiallyHidden);
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(`am-columns-${screen}`);
      const stored = saved === null ? null : JSON.parse(saved);
      if (Array.isArray(stored)) {
        // A column added later that is off by default stays off until a choice has been saved with it on offer.
        setHidden([...new Set([...stored.filter((entry): entry is string => typeof entry === "string"), ...unseenColumns(screen, initiallyHidden)])]);
      }
    } catch {
      // nothing remembered: the columns shown are the ones that are shown without a choice
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen]);
  const change = (next: string[]) => {
    setHidden(next);
    try {
      window.localStorage.setItem(`am-columns-${screen}`, JSON.stringify(next));
      window.localStorage.setItem(`am-columns-${screen}-known`, JSON.stringify(initiallyHidden));
    } catch {
      // not remembered, nothing else is affected
    }
  };
  return [hidden, change];
}

export function PageTools({ previous, next }: { previous?: () => void; next?: () => void }) {
  return (previous || next) ? <div className="ws-row">
    <button type="button" className="ws-action" disabled={!previous} onClick={previous}>Previous</button>
    <button type="button" className="ws-action" disabled={!next} onClick={next}>Next</button>
  </div> : null;
}
