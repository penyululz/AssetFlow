"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { read } from "@/lib/client/api";
import { formatDate } from "@/lib/client/format";
import { loadFailureText, useKept, useSaveSettled } from "@/lib/client/save";
import type { ItemRow, Seat } from "@/lib/client/types";
import { useShell } from "../shell/AppShell";
import { Icon } from "../ui/Icon";
import { useForm } from "../ui/useForm";

type Part = { id: string; tag: string; name: string; version: number };
type View = { parent: { id: string; tag: string; name: string } | null; parts: Part[]; seats: (Seat & { licence: string; licenceRef: string })[] };
type Target = { id: string; name: string; tag: string; labId: string; version: number; tracking: string };

/**
 * What an item is fitted in, what is fitted in it, and the licence seats installed on it.
 * A fitted item goes wherever its parent goes, and cannot be moved or handed out on its own.
 */
export function PartsPanel({ item, canWrite, onChanged }: { item: Target; canWrite: boolean; onChanged: () => void }) {
  const shell = useShell();
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const openKept = useKept<{ kind: "fit" | "takeOut"; id?: string } | null>(shell.user.id, `parts:open:${item.id}`, null);
  const open = openKept.value;

  const load = useCallback(async () => {
    try {
      setView(await read<View>(`/api/items/${item.id}/parts`));
      setError(null);
    } catch (failure) {
      setError(loadFailureText(failure));
    }
  }, [item.id]);
  useEffect(() => void load(), [load]);
  // A save that finished after its form was closed and opened again still shows up here.
  useSaveSettled(load);
  const done = (message: string) => {
    openKept.clear();
    shell.toast({ message });
    onChanged(); // the item's version changed
    void load();
  };

  if (error && !view) {
    return (
      <p className="notice" role="status">
        <Icon name="info" /> {error}
        <button type="button" className="button quiet" onClick={() => void load()}>
          Try again
        </button>
      </p>
    );
  }
  if (!view) return null;
  const nothing = !view.parent && view.parts.length === 0 && view.seats.length === 0;

  return (
    <section className="card stack" aria-labelledby="parts-title" data-testid="parts">
      <div className="section-head">
        <h2 id="parts-title">Parts, accessories and licences</h2>
        {canWrite && !view.parent && !open && (
          <button type="button" className="button small" onClick={() => openKept.set({ kind: "fit" })}>
            Fit this into another item
          </button>
        )}
      </div>
      {nothing && <p className="muted">Nothing is fitted in this item, it is not fitted in anything, and no licence is installed on it.</p>}

      {view.parent && (
        <div className="stack">
          <p>
            Fitted in <span className="tag small">{view.parent.tag}</span> <Link href={`/inventory/${view.parent.id}`}>{view.parent.name}</Link>. It goes wherever that item goes, and cannot be moved or handed out on its own.
          </p>
          {open?.kind === "takeOut" && open.id === item.id ? (
            <TakeOutForm part={item} from={view.parent.tag} onCancel={() => openKept.clear()} onStale={() => { onChanged(); void load(); }} onSaved={() => done(`${item.tag} taken out of ${view.parent!.tag}.`)} />
          ) : (
            canWrite && (
              <div className="actions">
                <button type="button" className="button small" onClick={() => openKept.set({ kind: "takeOut", id: item.id })}>
                  Take it out of {view.parent.tag}
                </button>
              </div>
            )
          )}
        </div>
      )}
      {open?.kind === "fit" && <FitForm item={item} onCancel={() => openKept.clear()} onStale={() => { onChanged(); void load(); }} onSaved={(tag) => done(`${item.tag} fitted in ${tag}.`)} />}

      {view.parts.length > 0 && (
        <>
          <h3>Fitted in this item ({view.parts.length})</h3>
          <ul className="resolution-list" data-testid="fitted-parts">
            {view.parts.map((part) => (
              <li key={part.id} className="stack">
                <span>
                  <span className="tag small">{part.tag}</span> <Link href={`/inventory/${part.id}`}>{part.name}</Link>
                </span>
                {open?.kind === "takeOut" && open.id === part.id ? (
                  <TakeOutForm part={part} from={item.tag} onCancel={() => openKept.clear()} onStale={() => void load()} onSaved={() => done(`${part.tag} taken out of ${item.tag}.`)} />
                ) : (
                  canWrite && (
                    <button type="button" className="button small start" onClick={() => openKept.set({ kind: "takeOut", id: part.id })} aria-label={`Take ${part.name} ${part.tag} out`}>
                      Take out
                    </button>
                  )
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {view.seats.length > 0 && (
        <>
          <h3>Licences installed ({view.seats.length})</h3>
          <ul className="resolution-list" data-testid="installed-licences">
            {view.seats.map((seat) => (
              <li key={seat.id}>
                <strong>{seat.licence}</strong>{" "}
                <span className="muted">
                  {seat.licenceRef}. Seat given {formatDate(seat.assignedAt)} by {seat.assignedBy}.{seat.note ? ` ${seat.note}` : ""}
                </span>
              </li>
            ))}
          </ul>
          <p className="hint">
            Seats are given and released on the <Link href="/licences">Licences</Link> page. A licence stays on the equipment when the equipment is handed to someone.
          </p>
        </>
      )}
    </section>
  );
}

function FitForm({ item, onCancel, onSaved, onStale }: { item: Target; onCancel: () => void; onSaved: (parentTag: string) => void; onStale: () => void }) {
  const form = useForm(`parts:fit:${item.id}`, { parentId: "", parentLabel: "" });
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<ItemRow[] | null>(null);
  async function find() {
    try {
      const result = await read<{ items: ItemRow[] }>(`/api/inventory?lab=${item.labId}&q=${encodeURIComponent(search.trim())}`);
      // Only one individual piece of equipment can have things fitted in it.
      setFound(result.items.filter((entry) => entry.tracking === "individual" && entry.id !== item.id));
    } catch {
      setFound([]);
    }
  }
  return (
    <form
      className="stack inset"
      noValidate
      data-testid="fit-form"
      onSubmit={(event) => {
        event.preventDefault();
        void form.save("item.attach", { id: item.id, expectedVersion: item.version, parentId: form.value.parentId }, () => onSaved(form.value.parentLabel.split(" ")[0] ?? ""), onStale);
      }}
    >
      <h3>Fit {item.name} into another item</h3>
      <div className="field">
        <label className="label" htmlFor={`fit-find-${item.id}`}>
          Find the item it is fitted in, by name or tag
        </label>
        <div className="actions">
          <input id={`fit-find-${item.id}`} type="search" value={search} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void find(); } }} />
          <button type="button" className="button" onClick={() => void find()}>
            Find
          </button>
        </div>
      </div>
      {form.value.parentId && <p>Chosen: {form.value.parentLabel}</p>}
      {found &&
        (found.length === 0 ? (
          <p className="muted">No single piece of equipment in this site matches.</p>
        ) : (
          <ul className="chips" aria-label="Matching equipment">
            {found.slice(0, 12).map((entry) => (
              <li key={entry.id}>
                <button type="button" className="chip" aria-pressed={form.value.parentId === entry.id} onClick={() => form.set({ parentId: entry.id, parentLabel: `${entry.tag} ${entry.name}` })}>
                  {entry.tag} {entry.name}
                </button>
              </li>
            ))}
          </ul>
        ))}
      {form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy || !form.value.parentId}>
          {form.busy ? "Saving…" : "Fit it in"}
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
  );
}

function TakeOutForm({ part, from, onCancel, onSaved, onStale }: { part: { id: string; tag: string; name: string; version: number }; from: string; onCancel: () => void; onSaved: () => void; onStale: () => void }) {
  const form = useForm(`parts:takeOut:${part.id}`, "");
  return (
    <form
      className="stack inset"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.save("item.detach", { id: part.id, expectedVersion: part.version, note: form.value }, onSaved, onStale);
      }}
    >
      <div className="field">
        <label className="label" htmlFor={`takeout-${part.id}`}>
          Why is {part.name} being taken out of {from}? (optional)
        </label>
        <input id={`takeout-${part.id}`} type="text" value={form.value} onChange={(event) => form.set(event.target.value)} autoComplete="off" autoFocus />
      </div>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button small primary" disabled={form.busy}>
          {form.busy ? "Saving…" : "Take out"}
        </button>
        <button
          type="button"
          className="button small quiet"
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
  );
}
