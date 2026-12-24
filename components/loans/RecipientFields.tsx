"use client";

import { useEffect, useState } from "react";
import { read } from "@/lib/client/api";
import { todayIn } from "@/lib/domain/weeks";
import { useShell } from "../shell/AppShell";

export type Recipient = { recipientKind: "person" | "location"; recipientName: string; purpose: string; dueDate: string };

/** A fresh hand-out. The settings can suggest a return date; it is only a starting value and can be cleared. */
export function useFreshRecipient(): Recipient {
  const days = useShell().summary.settings.checkoutDueDays;
  return { recipientKind: "person", recipientName: "", purpose: "", dueDate: days ? new Date(Date.parse(`${todayIn()}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10) : "" };
}

/**
 * Who or where it goes, what for, and when it is due back: the same questions for one asset and for several.
 * Names used before and the people in charge are offered as the person types; any other name can still be typed.
 */
export function RecipientFields<T extends Recipient>({ id, value, set, focus }: { id: string; value: T; set: (change: Partial<Recipient>) => void; focus?: boolean }) {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    // Only a help: without it the name is typed as before.
    read<{ borrowers: string[] }>("/api/checkouts?names=1", { timeoutMs: 8_000 }).then(({ borrowers }) => setNames(borrowers)).catch(() => undefined);
  }, []);
  const person = value.recipientKind === "person";
  return (
    <>
      <fieldset className="segmented">
        <legend className="label">Who or where is it going?</legend>
        {(
          [
            ["person", "A person"],
            ["location", "A place"],
          ] as const
        ).map(([kind, label]) => (
          <label key={kind}>
            <input type="radio" name={`${id}-kind`} checked={value.recipientKind === kind} onChange={() => set({ recipientKind: kind })} />
            <span>{label}</span>
          </label>
        ))}
      </fieldset>
      <div className="field">
        <label className="label" htmlFor={`${id}-name`}>
          {person ? "Their name, and a way to contact them" : "The place"}
        </label>
        <input id={`${id}-name`} type="text" list={person && names.length ? `${id}-names` : undefined} value={value.recipientName} onChange={(event) => set({ recipientName: event.target.value })} autoComplete="off" autoFocus={focus} />
        {person && names.length > 0 && (
          <datalist id={`${id}-names`}>
            {names.map((name) => <option key={name} value={name} />)}
          </datalist>
        )}
      </div>
      <div className="form-grid">
        <div className="field">
          <label className="label" htmlFor={`${id}-purpose`}>
            What for (optional)
          </label>
          <input id={`${id}-purpose`} type="text" value={value.purpose} onChange={(event) => set({ purpose: event.target.value })} autoComplete="off" />
        </div>
        <div className="field">
          <label className="label" htmlFor={`${id}-due`}>
            Due back (optional)
          </label>
          <input id={`${id}-due`} type="date" value={value.dueDate} onChange={(event) => set({ dueDate: event.target.value })} />
        </div>
      </div>
    </>
  );
}
