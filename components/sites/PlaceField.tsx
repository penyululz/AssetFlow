"use client";

import { useEffect, useRef, useState } from "react";
import { newRequestId, write } from "@/lib/client/api";
import { saveFailureText } from "@/lib/client/save";
import { Icon } from "../ui/Icon";
import { usePlaces } from "./PlacesScreen";
import { WHOLE_SITE, WHOLE_SITE_LABEL } from "@/lib/domain/whole-site";

/** A visible " *" after a required field's label. Screen readers hear "required" from aria-required instead. */
export const RequiredMark = () => <span aria-hidden="true"> *</span>;

/**
 * Where in its site an item is kept, chosen from the site's places, for Add item, Edit item and Add multiple.
 * A site with no places yet can get one here, so adding an item never sends the person off to another screen.
 */
export function PlaceField({
  labId,
  value,
  onChange,
  fieldId,
  error,
  required,
  canAdd,
}: {
  labId: string;
  value: string;
  onChange: (placeId: string) => void;
  fieldId: (path: string) => string;
  error?: string;
  required: boolean;
  canAdd: boolean;
}) {
  const { places, load } = usePlaces(labId || undefined);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const requestId = useRef(newRequestId());

  // The site's places in use; an archived place stays listed only while it is the item's current place.
  const listed = labId && places ? places.filter((place) => place.labId === labId && (!place.archived || place.id === value)) : [];
  // A place chosen for another site does not belong to this one: clear it rather than save something that will be refused.
  useEffect(() => {
    if (value && value !== WHOLE_SITE && labId && places && !places.some((place) => place.labId === labId && place.id === value)) onChange("");
  }, [labId, places, value, onChange]);

  async function addPlace() {
    if (!name.trim()) {
      setProblem("Enter the place name.");
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const result = await write<{ place: { id: string } }>("place.create", { labId, name: name.trim() }, requestId.current);
      requestId.current = newRequestId();
      await load();
      onChange(result.place.id);
      setAdding(false);
      setName("");
    } catch (failure) {
      setProblem(saveFailureText(failure));
    } finally {
      setBusy(false);
    }
  }

  const id = fieldId("placeId");
  const hint = !labId
    ? "Choose a site first."
    : value === WHOLE_SITE
      ? "It has no fixed place; it is somewhere in the site."
      : places && listed.length === 0
        ? "This site has no places yet. Add one here, or choose Anywhere in the site."
        : required || value
          ? "The room, store room or cabinet it is kept in, or Anywhere in the site."
          : "Not recorded yet.";
  return (
    <div className="field">
      <label className="label" htmlFor={id}>
        Place
        {required && <RequiredMark />}
      </label>
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={!labId}
        aria-required={required || undefined}
        aria-invalid={Boolean(error)}
        aria-describedby={[`${id}-hint`, error ? `${id}-error` : null].filter(Boolean).join(" ")}
      >
        <option value="">{!labId ? "Choose a site first" : required ? "Choose a place" : "Not recorded"}</option>
        {labId && <option value={WHOLE_SITE}>{WHOLE_SITE_LABEL} (no fixed place)</option>}
        {listed.map((place) => (
          <option key={place.id} value={place.id}>
            {place.path}
            {place.archived ? " (archived)" : ""}
          </option>
        ))}
      </select>
      <span className="hint" id={`${id}-hint`}>
        {hint}
      </span>
      {error && (
        <span className="field-error" id={`${id}-error`}>
          <Icon name="warning" size={16} />
          {error}
        </span>
      )}
      {canAdd && labId && !adding && (
        <button type="button" className="button quiet start" onClick={() => setAdding(true)}>
          <Icon name="plus" size={16} /> Add a place
        </button>
      )}
      {adding && (
        <div className="stack">
          <div className="field">
            <label className="label" htmlFor={`${id}-new`}>
              Place name
            </label>
            <input
              id={`${id}-new`}
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoComplete="off"
              aria-invalid={Boolean(problem)}
              aria-describedby={problem ? `${id}-new-error` : undefined}
              onKeyDown={(event) => {
                // Enter here adds the place; it must not save the whole item.
                if (event.key === "Enter") {
                  event.preventDefault();
                  void addPlace();
                }
              }}
            />
            {problem && (
              <span className="field-error" id={`${id}-new-error`} role="alert">
                <Icon name="warning" size={16} />
                {problem}
              </span>
            )}
          </div>
          <div className="actions">
            <button type="button" className="button" onClick={() => void addPlace()} disabled={busy}>
              {busy ? "Saving…" : "Save place"}
            </button>
            <button
              type="button"
              className="button quiet"
              onClick={() => {
                setAdding(false);
                setProblem(null);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
