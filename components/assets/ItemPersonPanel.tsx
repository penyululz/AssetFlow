"use client";

import Link from "next/link";
import { useShell } from "../shell/AppShell";
import { usePeople, type Person } from "../sites/PeopleScreen";
import { useForm } from "../ui/useForm";

/**
 * The choices of a person picker: "No one in charge", the active people, and the item's own person if they have since
 * been made inactive. Shared by the item page, the item forms and the bulk bar.
 */
export function PersonOptions({ people, current }: { people: Pick<Person, "id" | "name">[]; current: { id: string; name: string; active: boolean } | null }) {
  const choices = [...people.map((person) => ({ id: person.id, name: person.name, active: true })), ...(current && !people.some((person) => person.id === current.id) ? [current] : [])];
  return (
    <>
      <option value="">No one in charge</option>
      {choices.map((person) => (
        <option key={person.id} value={person.id}>
          {person.name}
          {person.active ? "" : " (inactive)"}
        </option>
      ))}
    </>
  );
}

/** Who is in charge of an item. Shown on the item's page beside where it is kept. */
export function ItemPersonPanel({
  item,
  canWrite,
  onChanged,
}: {
  item: { id: string; version: number; person: { id: string; name: string; active: boolean } | null };
  canWrite: boolean;
  onChanged: () => void;
}) {
  const shell = useShell();
  const { people } = usePeople();
  const form = useForm<{ personId: string; note: string }>(`person:item:${item.id}`, { personId: item.person?.id ?? "", note: "" });
  if (!people) return null;
  const value = form.value;
  const current = item.person;
  return (
    <form
      className="card stack"
      noValidate
      data-testid="person-control"
      onSubmit={(event) => {
        event.preventDefault();
        void form.save(
          "item.person",
          { id: item.id, expectedVersion: item.version, personId: value.personId || null, note: value.note || null },
          () => {
            shell.toast({ message: value.personId ? "Recorded who is in charge." : "Recorded that no one is in charge." });
            onChanged();
          },
          onChanged,
        );
      }}
    >
      <h2>Person in charge</h2>
      <div className="field">
        <label className="label" htmlFor={`person-${item.id}`}>
          Person in charge
        </label>
        <select id={`person-${item.id}`} value={value.personId} onChange={(event) => form.set({ ...(form.raw() ?? value), personId: event.target.value })} disabled={!canWrite} aria-describedby={`person-${item.id}-hint`}>
          <PersonOptions people={people} current={current} />
        </select>
        <span className="hint" id={`person-${item.id}-hint`}>
          <Link href="/people">Manage people in charge</Link>
        </span>
      </div>
      {canWrite && (
        <div className="field">
          <label className="label" htmlFor={`person-${item.id}-note`}>
            Note (optional)
          </label>
          <input id={`person-${item.id}-note`} type="text" value={value.note} onChange={(event) => form.set({ ...(form.raw() ?? value), note: event.target.value })} maxLength={500} />
        </div>
      )}
      {form.problem}
      {canWrite && (
        <div className="actions">
          <button type="submit" className="button" disabled={form.busy || !form.dirty}>
            {form.busy ? "Saving…" : "Save person in charge"}
          </button>
        </div>
      )}
    </form>
  );
}
