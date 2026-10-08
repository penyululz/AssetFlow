"use client";

import { useRef, useState } from "react";
import { ApiError, definitelyRejected, newRequestId, write } from "./api";
import { clearDraft, getDraft, setDraft } from "./drafts";

export const UNKNOWN_OUTCOME = "Could not confirm whether this was saved. What you entered is kept. Try again: exactly the same request is sent, so it cannot be applied twice.";

export const saveFailureText = (failure: unknown) => (failure instanceof ApiError ? (failure.issues[0]?.message ?? failure.message) : UNKNOWN_OUTCOME);

/**
 * Form values that survive leaving the screen. They live in the in-memory draft store under a stable key,
 * so switching step, opening another page or a failed save does not lose them. `dirty` is true while
 * there is something unsaved; when it is false the form shows `fresh`, the latest values from the host.
 */
export function useKept<T>(userId: string, key: string, fresh: T) {
  const [kept, setKept] = useState<T | undefined>(() => getDraft<T>(userId, key));
  const dirty = kept !== undefined;
  return {
    value: dirty ? kept : fresh,
    dirty,
    set(next: T) {
      setDraft(userId, key, next);
      setKept(next);
    },
    /** Saved or discarded: nothing unsaved remains. */
    clear() {
      clearDraft(userId, key);
      setKept(undefined);
    },
  };
}

type Outcome<T> = { ok: true; result: T } | { ok: false; failure: unknown };

/**
 * One save button's request identity.
 *
 * The request ID changes only when the host has given a definite answer: saved, or refused. While the
 * outcome is unknown the ID is kept, in the draft store, so coming back to the screen and pressing Save
 * retries the very same request instead of making a second one. After EARLIER_SAVE the person is told
 * what happened; only if they then choose to save again is a new, separate request made.
 */
export function useSaver(userId: string, key: string) {
  const slot = `${key}#request`;
  const held = useRef(getDraft<{ requestId: string; earlier: boolean }>(userId, slot));
  const requestId = useRef(held.current?.requestId ?? newRequestId());
  const earlier = useRef(held.current?.earlier ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(held.current && !held.current.earlier ? UNKNOWN_OUTCOME : null);

  const renew = () => {
    requestId.current = newRequestId();
    earlier.current = false;
    clearDraft(userId, slot);
  };

  async function save<T>(action: string, payload: unknown): Promise<Outcome<T>> {
    if (earlier.current) renew(); // the notice was shown; saving again is a deliberate, separate change
    setBusy(true);
    setError(null);
    try {
      const result = await write<T>(action, payload, requestId.current);
      renew();
      return { ok: true, result };
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === "EARLIER_SAVE") {
        earlier.current = true;
        setDraft(userId, slot, { requestId: requestId.current, earlier: true });
      } else if (definitelyRejected(failure)) {
        renew();
      } else {
        setDraft(userId, slot, { requestId: requestId.current, earlier: false });
      }
      setError(saveFailureText(failure));
      return { ok: false, failure };
    } finally {
      setBusy(false);
    }
  }

  return { busy, error, save, setError, renew, requestId };
}