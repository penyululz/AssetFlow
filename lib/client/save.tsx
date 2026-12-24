"use client";

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { ApiError, definitelyRejected, hasUnsettledSave, newRequestId, write } from "./api";
import { draftGeneration, clearDraft, getDraft, onDrafts, setDraft } from "./drafts";

export const UNKNOWN_OUTCOME = "Could not confirm this was saved. What you entered is kept. Try again; it cannot be saved twice.";

export const saveFailureText = (failure: unknown) => (failure instanceof ApiError ? (failure.issues[0]?.message ?? failure.message) : UNKNOWN_OUTCOME);

/** For a list or a record that could not be read. Nothing was being saved, so it does not raise the question whether it was. */
export const loadFailureText = (failure: unknown) => (failure instanceof ApiError ? (failure.issues[0]?.message ?? failure.message) : "Could not load this. Nothing was changed. Try again.");

/** The reference (ISS-00012, WO-00003 ...) of a saved record, wherever it sits in a save's result. */
function refIn(value: unknown, depth = 0): string | null {
  if (!value || typeof value !== "object" || depth > 3) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.ref === "string") return record.ref;
  for (const inner of Object.values(record)) {
    const found = refIn(inner, depth + 1);
    if (found) return found;
  }
  return null;
}

export type Kept<T> = {
  value: T;
  dirty: boolean;
  set: (next: T) => void;
  clear: () => void;
  /** The draft exactly as stored now (undefined when there is none). */
  raw: () => T | undefined;
  /** Clears the draft only if it is still the one given. False means something newer was typed since, and it is kept. */
  clearIf: (submitted: unknown) => boolean;
};

/** A form's draft, as the saver needs it: enough to tell whether it changed during a save, and to clear it. */
export type DraftHandle = { raw: () => unknown; clearIf: (submitted: unknown) => boolean; clear: () => void };

/**
 * Form values that survive leaving the screen. They live in the in-memory draft store under a stable key,
 * so switching step, opening another page or a failed save does not lose them. `dirty` is true while
 * there is something unsaved; when it is false the form shows `fresh`, the latest values from the host.
 *
 * The component reads the store itself, not a private copy: every form looking at the same key, including
 * one that was closed and opened again while a save was running, sees the same draft and sees it cleared.
 * Draft values are never changed in place: every edit stores a new value.
 */
export function useKept<T>(userId: string, key: string, fresh: T): Kept<T> {
  const kept = useSyncExternalStore(onDrafts, () => getDraft<T>(userId, key), () => undefined);
  const dirty = kept !== undefined;
  return {
    value: dirty ? kept : fresh,
    dirty,
    set: (next: T) => setDraft(userId, key, next),
    clear: () => clearDraft(userId, key),
    raw: () => getDraft<T>(userId, key),
    clearIf(submitted) {
      // Something was typed after the save started: it stays, unsaved.
      if (getDraft<T>(userId, key) !== submitted) return false;
      clearDraft(userId, key);
      return true;
    },
  };
}

export type Outcome<T> = { ok: true; result: T; /** True when entries made during the save are still in the form, unsaved. */ keptNewer: boolean } | { ok: false; failure: unknown };

/**
 * What is remembered about a save that has been started and not definitely finished. It holds the request's
 * identity AND exactly what was sent, so the very same request can be sent again from any screen, even one
 * that no longer has the form that produced it.
 */
type Slot = { requestId: string; state: "pending" | "unknown" | "earlier"; action: string; payload: unknown; /** The draft as it was when this was sent. */ draft?: unknown; saved?: unknown };

/** Saves that are on their way, by slot. Module-level, so a form that is closed and opened again finds its own save still running. */
const inFlight = new Map<string, Promise<Outcome<unknown>>>();
/** Slots whose save is being prepared and has not been sent yet. */
const preparing = new Set<string>();
/** Told whenever a save finishes successfully, so lists can show what was saved even if the form that saved it has gone. */
const settledListeners = new Set<() => void>();

/** Runs `refresh` after any save from this browser tab succeeds. For screens that list what forms save. */
export function useSaveSettled(refresh: () => void) {
  useEffect(() => {
    settledListeners.add(refresh);
    return () => void settledListeners.delete(refresh);
  }, [refresh]);
}

/** Something went wrong before anything was sent (for example the week could not be opened). Nothing was saved. */
class NotSent extends Error {
  constructor(readonly reason: unknown) {
    super("not sent");
  }
}

/**
 * One save button's request identity, for the whole life of the save.
 *
 * Everything that matters is in the draft store, under `{key}#request`, not in the component:
 *  - the request ID and the exact request are written there BEFORE anything is sent;
 *  - the entry is removed only when the host has given a definite answer (saved, or refused);
 *  - every component that uses the same key reads the same entry, so a form that is closed and opened
 *    again while its save is running shows that save, and after it finishes starts with a new identity,
 *    exactly as the form that started it does;
 *  - a different key is a different entry, so a form re-used for another record never carries the first one's identity.
 * While the outcome is unknown the same request is retried and the form cannot be discarded.
 * If it turns out an earlier attempt had already been saved (EARLIER_SAVE), that is said, with the saved
 * record's reference, and stays said until the person explicitly chooses to save what is in the form as a
 * separate change.
 */
export function useSaver(userId: string, key: string) {
  const slotKey = `${key}#request`;
  const flight = `${userId}|${slotKey}`;
  const slot = useSyncExternalStore(onDrafts, () => getDraft<Slot>(userId, slotKey), () => undefined);
  // A refusal belongs to the key it happened under; it is not shown if the component is now on another record.
  const [refusal, setRefusal] = useState<{ key: string; text: string } | null>(null);
  const [, repaint] = useState(0);

  // "pending" is read from the store, not from `inFlight`, so a form opened again mid-save sees the save end at the same moment its starter does.
  const running = preparing.has(flight) || slot?.state === "pending";
  const busy = running;
  const state: "idle" | "unknown" | "earlier" = !slot ? "idle" : slot.state === "earlier" ? "earlier" : running ? "idle" : "unknown";
  const error = state === "unknown" ? UNKNOWN_OUTCOME : refusal?.key === slotKey && !busy ? refusal.text : null;

  /**
   * Saves. `payload` may be a function, for a save that first has to prepare something (it runs inside the
   * same guarded attempt, so a second click cannot start another). With `kept`, the draft is cleared on
   * success only if it is still what was submitted.
   */
  async function save<T>(action: string, payload: unknown | (() => Promise<unknown>), kept?: DraftHandle, resent?: { draft: unknown }): Promise<Outcome<T>> {
    const already = inFlight.get(flight);
    if (already) return already as Promise<Outcome<T>>;
    if (preparing.has(flight)) return { ok: false, failure: new Error("A save is already on its way.") };
    const before = getDraft<Slot>(userId, slotKey);
    if (before?.state === "earlier") return { ok: false, failure: new ApiError(409, "EARLIER_SAVE", "", null, [], before.saved) };
    preparing.add(flight);
    setRefusal(null);
    repaint((count) => count + 1);
    // An unknown outcome keeps its identity; otherwise this is a new request.
    const attemptId = before?.requestId ?? newRequestId();
    const submitted = resent ? resent.draft : kept?.raw();
    const generation = draftGeneration();
    const attempt = (async (): Promise<Outcome<T>> => {
      try {
        let body: unknown;
        try {
          body = typeof payload === "function" ? await (payload as () => Promise<unknown>)() : payload;
        } catch (reason) {
          throw new NotSent(reason);
        }
        if (generation !== draftGeneration()) return { ok: false, failure: new Error("Session ended") };
        // Remembered before the request leaves, so the identity and the request survive whatever happens to this screen.
        setDraft<Slot>(userId, slotKey, { requestId: attemptId, state: "pending", action, payload: body, draft: submitted });
        const result = await write<T>(action, body, attemptId);
        if (generation !== draftGeneration()) return { ok: false, failure: new Error("Session ended") };
        clearDraft(userId, slotKey);
        return { ok: true, result, keptNewer: kept ? !kept.clearIf(submitted) : false };
      } catch (failure) {
        if (generation !== draftGeneration()) return { ok: false, failure };
        if (failure instanceof NotSent) return { ok: false, failure };
        const sent = getDraft<Slot>(userId, slotKey);
        if (failure instanceof ApiError && failure.code === "EARLIER_SAVE") {
          setDraft<Slot>(userId, slotKey, { requestId: attemptId, state: "earlier", action: sent?.action ?? action, payload: sent?.payload, draft: submitted, saved: failure.saved });
        } else if (definitelyRejected(failure)) {
          clearDraft(userId, slotKey);
        } else {
          setDraft<Slot>(userId, slotKey, { requestId: attemptId, state: "unknown", action: sent?.action ?? action, payload: sent?.payload, draft: submitted });
        }
        return { ok: false, failure };
      }
    })();
    inFlight.set(flight, attempt as Promise<Outcome<unknown>>);
    preparing.delete(flight);
    const outcome = await attempt;
    inFlight.delete(flight);
    const reason = !outcome.ok && outcome.failure instanceof NotSent ? outcome.failure.reason : !outcome.ok ? outcome.failure : null;
    if (!outcome.ok && (outcome.failure instanceof NotSent || definitelyRejected(reason))) setRefusal({ key: slotKey, text: saveFailureText(reason) });
    repaint((count) => count + 1);
    if (outcome.ok) settledListeners.forEach((listener) => listener());
    // Callers see the real reason, not the wrapper.
    return !outcome.ok && outcome.failure instanceof NotSent ? { ok: false, failure: outcome.failure.reason } : outcome;
  }

  /**
   * Sends again exactly what was sent before, under the same identity: never a payload rebuilt from what the
   * screen shows now. For a save whose outcome is not known, from any screen, with or without its form.
   * With `kept`, the draft is cleared on success only if it is still the one that was sent.
   */
  function retry<T>(kept?: DraftHandle): Promise<Outcome<T>> | null {
    const stored = getDraft<Slot>(userId, slotKey);
    return stored && stored.state !== "earlier" ? save<T>(stored.action, stored.payload, kept, { draft: stored.draft }) : null;
  }

  const blocked = () => preparing.has(flight) || inFlight.has(flight) || getDraft<Slot>(userId, slotKey) !== undefined || (slot ? hasUnsettledSave(slot.requestId) : false);

  /**
   * Drops the form's entries. Refused (returns false, and nothing is dropped) while a save is on its way,
   * its outcome is unknown, or an earlier save is waiting to be looked at: in those cases the form can be
   * closed, and everything is still there when it is opened again.
   */
  function discard(kept?: DraftHandle): boolean {
    if (blocked()) return false;
    kept?.clear();
    setRefusal(null);
    return true;
  }

  /** The person has seen that an earlier attempt was saved and wants what is in the form saved as well, as a separate change. */
  function startAnother() {
    clearDraft(userId, slotKey);
    setRefusal(null);
  }

  const ref = refIn(slot?.saved);
  const problem: ReactNode =
    state === "earlier" ? (
      <div className="notice" role="alert" data-testid="earlier-save">
        <p>
          An earlier attempt at this save had already gone through{ref ? `, as ${ref}` : ""}, with what was entered then. Nothing more has been saved. Check the saved record first.
        </p>
        <div className="actions">
          <button type="button" className="button small" onClick={startAnother}>
            I have checked. Let me save what is here as a separate change
          </button>
        </div>
      </div>
    ) : error ? (
      <p className="error-text" role="alert">
        {error}
      </p>
    ) : null;

  return {
    busy,
    error,
    state,
    save,
    retry,
    /** Shows a message the form produced itself (not one from a save). */
    setError: (text: string | null) => setRefusal(text ? { key: slotKey, text } : null),
    discard,
    startAnother,
    problem,
    canDiscard: !busy && state === "idle" && !slot,
  };
}
