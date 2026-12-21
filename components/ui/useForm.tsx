"use client";

import { ApiError } from "@/lib/client/api";
import { useKept, useSaver } from "@/lib/client/save";
import { useManagement } from "../shell/AppShell";

/** Failures after which the list should be reloaded, so the person sees what is really there. What they typed stays in the form. */
const RELOAD_ON = ["VERSION_CONFLICT", "EARLIER_SAVE", "NOT_AVAILABLE", "NOT_PENDING", "ALREADY_RETURNED", "REQUEST_CLOSED", "NO_SEATS", "SEATS_IN_USE", "ALREADY_RELEASED", "ALREADY_HAS_SEAT"];

/**
 * A form's values and its save, for the simple forms of this application.
 * Entries are kept under `key` while the person is elsewhere; the save keeps one request identity until
 * the host has answered; and after a successful save the entries are cleared only if nothing was typed since.
 */
export function useForm<T>(key: string, fresh: T) {
  return useWorkspaceForm(key, fresh, useManagement());
}

export function useWorkspaceForm<T>(key: string, fresh: T, shell: { user:{id:string}; toast:(message:{message:string}) => void }) {
  const kept = useKept(shell.user.id, key, fresh);
  const saver = useSaver(shell.user.id, key);
  return {
    value: kept.value,
    /** The draft as it is stored at this moment (not as it was when this render began). Undefined when nothing has been entered. */
    raw: kept.raw,
    set: kept.set,
    dirty: kept.dirty,
    busy: saver.busy,
    /** The error, or the notice that an earlier attempt was saved, ready to show. */
    problem: saver.problem,
    /** Field messages from the host's last refusal are in the failure passed to `onFailed`. */
    /** Closes the form: entries are dropped unless a save is unsettled, in which case they are kept for when it is opened again. */
    abandon() {
      if (!saver.discard(kept)) shell.toast({ message: "A save from this form has not been confirmed yet, so what you entered is kept. Open the form again to finish it." });
    },
    async save<R>(action: string, payload: unknown, onSaved: (result: R) => void, onStale: () => void, onFailed?: (failure: ApiError) => void) {
      const outcome = await saver.save<R>(action, payload, kept);
      if (outcome.ok) {
        if (outcome.keptNewer) {
          shell.toast({ message: "Saved. What you typed after pressing Save is still in the form and has not been saved." });
          onStale();
        } else onSaved(outcome.result);
        return;
      }
      if (!(outcome.failure instanceof ApiError)) return;
      onFailed?.(outcome.failure);
      if (RELOAD_ON.includes(outcome.failure.code)) onStale();
    },
  };
}
