"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, definitelyRejected, hasUnsettledSave, newRequestId, write } from "./api";
import { clearDraft, getDraft, setDraft } from "./drafts";

export const UNKNOWN_OUTCOME = "Could not confirm whether this was saved. What you entered is kept. Try again: exactly the same request is sent, so it cannot be applied twice.";

export const saveFailureText = (failure: unknown) => (failure instanceof ApiError ? (failure.issues[0]?.message ?? failure.message) : UNKNOWN_OUTCOME);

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
 * Draft values are never changed in place: every edit stores a new value.
 */
export function useKept<T>(userId: string, key: string, fresh: T): Kept<T> {
  const [kept, setKept] = useState<T | undefined>(() => getDraft<T>(userId, key));
  const dirty = kept !== undefined;
  return {
    value: dirty ? kept : fresh,
    dirty,
    set(next: T) {
      setDraft(userId, key, next);
      setKept(next);
    },
    clear() {
      clearDraft(userId, key);
      setKept(undefined);
    },
    raw: () => getDraft<T>(userId, key),
    clearIf(submitted) {
      if (getDraft<T>(userId, key) !== submitted) {
        // Something was typed after the save started. Show it, and leave it unsaved.
        setKept(getDraft<T>(userId, key));
        return false;
      }
      clearDraft(userId, key);
      setKept(undefined);
      return true;
    },
  };
}

export type Outcome<T> = { ok: true; result: T; /** True when entries made during the save are still in the form, unsaved. */ keptNewer: boolean } | { ok: false; failure: unknown };

/** What is remembered about a save that has been started and not definitely finished. */
type Slot = { requestId: string; state: "pending" | "unknown" | "earlier"; saved?: unknown };

/** Saves that are on their way, by slot. Module-level, so a form that is closed and opened again finds its own save still running. */
const inFlight = new Map<string, Promise<Outcome<unknown>>>();

/** Something went wrong before anything was sent (for example the week could not be opened). Nothing was saved. */
class NotSent extends Error {
  constructor(readonly reason: unknown) {
    super("not sent");
  }
}

/**
 * One save button's request identity, for the whole life of the save.
 *
 *  - The request ID is written to the draft store BEFORE anything is sent, so leaving the screen while
 *    the save is on its way and coming back finds the same ID (and the same running save), never a new one.
 *  - The ID changes only when the host has given a definite answer: saved, or refused.
 *  - While the outcome is unknown the same request is retried; the form cannot be discarded or pointed
 *    at a new ID.
 *  - If it turns out an earlier attempt had already been saved (EARLIER_SAVE), that is said, with the
 *    saved record's reference, and it stays said after leaving and returning. Nothing further is sent
 *    until the person explicitly chooses to save what is in the form as a separate change.
 */
export function useSaver(userId: string, key: string) {
  const slot = `${key}#request`;
  const flight = `${userId}|${slot}`;
  const stored = useRef(getDraft<Slot>(userId, slot));
  const requestId = useRef(stored.current?.requestId ?? newRequestId());
  const starting = useRef(false);
  const [busy, setBusy] = useState(() => inFlight.has(flight));
  const [state, setState] = useState<"idle" | "unknown" | "earlier">(() => (stored.current?.state === "earlier" ? "earlier" : stored.current && !inFlight.has(flight) ? "unknown" : "idle"));
  const [error, setError] = useState<string | null>(() => (stored.current && !inFlight.has(flight) && stored.current.state !== "earlier" ? UNKNOWN_OUTCOME : null));
  const [saved, setSaved] = useState<unknown>(stored.current?.saved);

  /** Brings the visible state in line with how an attempt ended. */
  const settle = (outcome: Outcome<unknown>) => {
    setBusy(false);
    if (outcome.ok) {
      setState("idle");
      setError(null);
      return;
    }
    const failure = outcome.failure instanceof NotSent ? outcome.failure.reason : outcome.failure;
    if (failure instanceof ApiError && failure.code === "EARLIER_SAVE") {
      setState("earlier");
      setSaved(failure.saved);
      setError(null);
    } else {
      setState(outcome.failure instanceof NotSent || definitelyRejected(failure) ? "idle" : "unknown");
      setError(saveFailureText(failure));
    }
  };

  // The form was closed while its save was on its way and has been opened again: follow that same save.
  useEffect(() => {
    const running = inFlight.get(flight);
    if (!running) return;
    let live = true;
    void running.then((outcome) => live && settle(outcome));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flight]);

  const blocked = () => starting.current || inFlight.has(flight) || hasUnsettledSave(requestId.current) || getDraft<Slot>(userId, slot) !== undefined;

  /**
   * Saves. `payload` may be a function, for a save that first has to prepare something (it runs inside the
   * same guarded attempt, so a second click cannot start another). With `kept`, the draft is cleared on
   * success only if it is still what was submitted.
   */
  async function save<T>(action: string, payload: unknown | (() => Promise<unknown>), kept?: DraftHandle): Promise<Outcome<T>> {
    const running = inFlight.get(flight);
    if (starting.current || running) return (running ?? Promise.resolve({ ok: false, failure: new NotSent(new Error("A save is already on its way.")) })) as Promise<Outcome<T>>;
    if (state === "earlier") return { ok: false, failure: new ApiError(409, "EARLIER_SAVE", "", null, []) };
    starting.current = true;
    setBusy(true);
    setError(null);
    const attemptId = requestId.current;
    const submitted = kept?.raw();
    const attempt = (async (): Promise<Outcome<T>> => {
      try {
        let body: unknown;
        try {
          body = typeof payload === "function" ? await (payload as () => Promise<unknown>)() : payload;
        } catch (reason) {
          throw new NotSent(reason);
        }
        // Remembered before the request leaves, so the identity survives whatever happens to this screen.
        setDraft<Slot>(userId, slot, { requestId: attemptId, state: "pending" });
        const result = await write<T>(action, body, attemptId);
        if (getDraft<Slot>(userId, slot)?.requestId === attemptId) clearDraft(userId, slot);
        if (requestId.current === attemptId) requestId.current = newRequestId();
        return { ok: true, result, keptNewer: kept ? !kept.clearIf(submitted) : false };
      } catch (failure) {
        if (failure instanceof NotSent) return { ok: false, failure };
        if (failure instanceof ApiError && failure.code === "EARLIER_SAVE") {
          setDraft<Slot>(userId, slot, { requestId: attemptId, state: "earlier", saved: failure.saved });
        } else if (definitelyRejected(failure)) {
          if (getDraft<Slot>(userId, slot)?.requestId === attemptId) clearDraft(userId, slot);
          if (requestId.current === attemptId) requestId.current = newRequestId();
        } else {
          setDraft<Slot>(userId, slot, { requestId: attemptId, state: "unknown" });
        }
        return { ok: false, failure };
      }
    })();
    inFlight.set(flight, attempt as Promise<Outcome<unknown>>);
    const outcome = await attempt;
    inFlight.delete(flight);
    starting.current = false;
    settle(outcome as Outcome<unknown>);
    // Callers see the real reason, not the wrapper.
    return !outcome.ok && outcome.failure instanceof NotSent ? { ok: false, failure: outcome.failure.reason } : outcome;
  }

  /**
   * Drops the form's entries and starts a fresh request identity. Refused (returns false, and nothing is
   * dropped) while a save is on its way, its outcome is unknown, or an earlier save is waiting to be looked at:
   * in those cases the form can be closed, and everything is still there when it is opened again.
   */
  function discard(kept?: DraftHandle): boolean {
    if (blocked()) return false;
    kept?.clear();
    requestId.current = newRequestId();
    setError(null);
    return true;
  }

  /** The person has seen that an earlier attempt was saved and wants what is in the form saved as well, as a separate change. */
  function startAnother() {
    clearDraft(userId, slot);
    requestId.current = newRequestId();
    setState("idle");
    setSaved(undefined);
    setError(null);
  }

  const ref = refIn(saved);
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

  return { busy, error, state, save, setError, discard, startAnother, requestId, problem, canDiscard: !busy && state === "idle" };
}
