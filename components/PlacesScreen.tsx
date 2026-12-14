"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { read } from "@/lib/client/api";
import { saveFailureText, useKept, useSaveSettled } from "@/lib/client/save";
import type { RefOption } from "@/lib/client/types";
import { useShell } from "./AppShell";
import { DeleteDialog } from "./DeleteDialog";
import { Icon } from "./Icon";
import { useForm } from "./useForm";
import { WHOLE_SITE, WHOLE_SITE_LABEL } from "@/lib/domain/whole-site";

export type Place = { id: string; labId: string; name: string; path: string; typeId: string | null; type: string | null; parentId: string | null; storage: boolean; itemCount: number; archived: boolean; version: number };

/** The places of one lab, or of every lab the person may see; with `archived`, archived places too. */
export function usePlaces(labId?: string, archived = false) {
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const query = new URLSearchParams();
      if (labId) query.set("lab", labId);
      if (archived) query.set("archived", "1");
      setPlaces((await read<{ places: Place[] }>(`/api/places${query.size ? `?${query}` : ""}`)).places);
      setError(null);
    } catch (failure) {
      setError(saveFailureText(failure));
      setPlaces((current) => current ?? []);
    }
  }, [labId, archived]);
  useEffect(() => void load(), [load]);
  // A save that finished after its form was closed and opened again still shows up here.
  useSaveSettled(load);
  return { places, error, load };
}

/** Where an item is kept in its lab. Shown on the item's page. */
export function PlaceControl({
  item,
  canWrite,
  onChanged,
}: {
  item: { id: string; labId: string; version: number; place: { id: string; path: string; storage: boolean } | null; wholeSite: boolean };
  canWrite: boolean;
  onChanged: () => void;
}) {
  const shell = useShell();
  const { places } = usePlaces(item.labId);
  const form = useForm(`place:item:${item.id}`, item.place?.id ?? (item.wholeSite ? WHOLE_SITE : ""));
  if (!places) return null;
  return (
    <form
      className="card stack"
      noValidate
      data-testid="place-control"
      onSubmit={(event) => {
        event.preventDefault();
        void form.save("item.place", { id: item.id, expectedVersion: item.version, placeId: form.value || null }, () => { shell.toast({ message: form.value === WHOLE_SITE ? "Recorded that it has no fixed place in the site." : form.value ? "Recorded where it is kept." : "Recorded that its place is not known." }); onChanged(); }, onChanged);
      }}
    >
      <h2>Where it is kept</h2>
      {places.length === 0 ? (
        <p className="muted">
          {item.wholeSite ? `${WHOLE_SITE_LABEL}. ` : ""}No places have been set up for this site. {canWrite ? <Link href="/places">Add rooms, store rooms and cabinets</Link> : "Ask the site's technician to add them."}
        </p>
      ) : (
        <>
          <div className="field">
            <label className="label" htmlFor={`place-${item.id}`}>
              Place at the site
            </label>
            <select id={`place-${item.id}`} value={form.value} onChange={(event) => form.set(event.target.value)} disabled={!canWrite} aria-describedby={`place-${item.id}-hint`}>
              <option value="">Not recorded</option>
              <option value={WHOLE_SITE}>{WHOLE_SITE_LABEL} (no fixed place)</option>
              {places.map((place) => (
                <option key={place.id} value={place.id}>
                  {place.path}
                  {place.storage ? " (storage)" : ""}
                </option>
              ))}
            </select>
            <span className="hint" id={`place-${item.id}-hint`}>
              An item kept in a store room is shown as In Storage. <Link href="/places">Manage places</Link>
            </span>
          </div>
          {form.problem}
          {canWrite && (
            <div className="actions">
              <button type="submit" className="button" disabled={form.busy || !form.dirty}>
                {form.busy ? "Saving…" : "Save place"}
              </button>
            </div>
          )}
        </>
      )}
    </form>
  );
}

/** The rooms, store rooms and cabinets of each lab. */
export function PlacesScreen() {
  const shell = useShell();
  const labs = shell.summary.labs;
  const canWrite = shell.summary.canAddItems;
  // Archived places are listed only when asked for, so an archived one can be deleted (administrators).
  const [showArchived, setShowArchived] = useState(false);
  const [deleting, setDeleting] = useState<Place | null>(null);
  const isAdmin = shell.user.role === "administrator";
  const { places, error, load } = usePlaces(undefined, showArchived);
  const [types, setTypes] = useState<RefOption[]>([]);
  const openKept = useKept<{ kind: "new" | "edit"; labId?: string; id?: string } | null>(shell.user.id, "places:open", null);
  const open = openKept.value;
  useEffect(() => {
    read<{ options: RefOption[] }>("/api/reference?field=location_type")
      .then((result) => setTypes(result.options))
      .catch(() => undefined);
  }, []);
  const done = (message: string) => {
    openKept.clear();
    shell.toast({ message });
    void load();
  };

  return (
    <div className="stack-lg">
      <header className="page-head">
        <div>
          <h1>Places</h1>
          <p className="muted">Rooms, store rooms and cabinets inside each site. Items in a store room count as in storage.</p>
        </div>
        <label className="choice">
          <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
          Show archived places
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
      {places === null ? (
        <div className="skeleton" role="status" aria-busy="true" aria-label="Loading places" />
      ) : labs.length === 0 ? (
        <p className="muted">You have no site yet.</p>
      ) : (
        labs.map((lab) => {
          const mine = places.filter((place) => place.labId === lab.id);
          // Forms only ever offer places in use as the place something sits inside.
          const inUse = mine.filter((place) => !place.archived);
          return (
            <section key={lab.id} className="card stack" aria-labelledby={`places-${lab.id}`} data-testid="lab-places">
              <div className="section-head">
                <h2 id={`places-${lab.id}`}>
                  {lab.code} – {lab.name}
                </h2>
                {canWrite && !open && (
                  <button type="button" className="button small" onClick={() => openKept.set({ kind: "new", labId: lab.id })} aria-label={`Add a place in ${lab.name}`}>
                    <Icon name="plus" size={16} /> Add a place
                  </button>
                )}
              </div>
              {open?.kind === "new" && open.labId === lab.id && <PlaceForm labId={lab.id} places={inUse} types={types} onCancel={() => openKept.clear()} onStale={load} onSaved={(place) => done(`Added ${place.path}.`)} />}
              {mine.length === 0 ? (
                <p className="muted">No places yet.</p>
              ) : (
                <ul className="resolution-list">
                  {mine.map((place) => (
                    <li key={place.id} className="stack">
                      <span>
                        <strong>{place.path}</strong>{" "}
                        <span className="muted">
                          {place.type ?? "Kind not recorded"}
                          {place.storage ? ", storage" : ""}. <Link href={`/inventory?lab=${lab.id}&place=${place.id}`}>{place.itemCount} {place.itemCount === 1 ? "item" : "items"} kept here</Link>
                          {place.archived ? ". Archived" : ""}
                        </span>
                      </span>
                      {open?.kind === "edit" && open.id === place.id ? (
                        <PlaceForm labId={lab.id} places={inUse} types={types} place={place} onCancel={() => openKept.clear()} onStale={load} onSaved={(saved) => done(saved.archived ? `${place.path} archived.` : `Saved ${saved.path}.`)} />
                      ) : place.archived ? (
                        isAdmin && (
                          <button type="button" className="button small start danger" onClick={() => setDeleting(place)} aria-label={`Delete ${place.path}`}>
                            <Icon name="trash" size={16} /> Delete
                          </button>
                        )
                      ) : (
                        canWrite &&
                        !open && (
                          <button type="button" className="button small start" onClick={() => openKept.set({ kind: "edit", id: place.id })} aria-label={`Edit ${place.path}`}>
                            <Icon name="pencil" size={16} /> Edit
                          </button>
                        )
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })
      )}
      {deleting && <DeleteDialog kind="place" id={deleting.id} version={deleting.version} onClose={() => setDeleting(null)} onDeleted={() => void load()} />}
    </div>
  );
}

function PlaceForm({ labId, places, types, place, onCancel, onSaved, onStale }: { labId: string; places: Place[]; types: RefOption[]; place?: Place; onCancel: () => void; onSaved: (place: Place) => void; onStale: () => void }) {
  const form = useForm(`places:form:${place?.id ?? `new:${labId}`}`, { name: place?.name ?? "", typeId: place?.typeId ?? "", parentId: place?.parentId ?? "" });
  const archive = useForm(`places:archive:${place?.id ?? "none"}`, null);
  const [issues, setIssues] = useState<{ path: string; message: string }[]>([]);
  const value = form.value;
  const errorFor = (path: string) => issues.find((issue) => issue.path === path)?.message;
  const id = `place-form-${place?.id ?? labId}`;
  // A place cannot be put inside itself or inside something that is inside it.
  const possibleParents = places.filter((entry) => !place || (entry.id !== place.id && !entry.path.startsWith(`${place.path} › `)));
  return (
    <div className="stack inset">
      <form
        className="stack"
        noValidate
        data-testid="place-form"
        onSubmit={(event) => {
          event.preventDefault();
          setIssues([]);
          const body = { name: value.name, typeId: value.typeId || null, parentId: value.parentId || null };
          void form.save<{ place: Place }>(place ? "place.update" : "place.create", place ? { id: place.id, expectedVersion: place.version, ...body } : { labId, ...body }, (saved) => onSaved(saved.place), onStale, (failure) => setIssues(failure.issues));
        }}
      >
        <div className="form-grid">
          <div className="field">
            <label className="label" htmlFor={`${id}-name`}>
              Name
            </label>
            <input id={`${id}-name`} type="text" value={value.name} onChange={(event) => form.set({ ...value, name: event.target.value })} autoComplete="off" autoFocus aria-invalid={Boolean(errorFor("name")) || undefined} />
            {errorFor("name") && <span className="error-text">{errorFor("name")}</span>}
          </div>
          <div className="field">
            <label className="label" htmlFor={`${id}-type`}>
              Kind of place
            </label>
            <select id={`${id}-type`} value={value.typeId} onChange={(event) => form.set({ ...value, typeId: event.target.value })}>
              <option value="">Not recorded</option>
              {types.filter((type) => !type.archived || type.id === value.typeId).map((type) => (
                <option key={type.id} value={type.id}>
                  {type.label}
                </option>
              ))}
            </select>
          </div>
          {possibleParents.length > 0 && (
            <div className="field">
              <label className="label" htmlFor={`${id}-parent`}>
                Inside
              </label>
              <select id={`${id}-parent`} value={value.parentId} onChange={(event) => form.set({ ...value, parentId: event.target.value })}>
                <option value="">The site itself</option>
                {possibleParents.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.path}
                  </option>
                ))}
              </select>
              {errorFor("parentId") && <span className="error-text">{errorFor("parentId")}</span>}
            </div>
          )}
        </div>
        {form.problem}
        <div className="actions">
          <button type="submit" className="button primary" disabled={form.busy}>
            {form.busy ? "Saving…" : place ? "Save place" : "Add place"}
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
      {place && (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void archive.save<{ place: Place }>("place.archive", { id: place.id, expectedVersion: place.version }, (saved) => onSaved(saved.place), onStale);
          }}
        >
          <button type="submit" className="button small quiet" disabled={archive.busy}>
            Archive this place
          </button>
          {archive.problem}
        </form>
      )}
    </div>
  );
}
