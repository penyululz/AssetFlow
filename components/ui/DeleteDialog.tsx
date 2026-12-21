"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, newRequestId, read, write } from "@/lib/client/api";
import type { DeleteKind, DeletePlan } from "@/lib/server/delete";
import { useShell } from "../shell/AppShell";

/**
 * The confirmation before deleting an archived thing (owner's decision, 14 December 2026). It names the
 * thing, lists what goes with it, says plainly that it cannot be undone, and shows the reason instead when it
 * cannot be deleted now. Cancel has the focus, so Enter alone never deletes anything.
 */
export function DeleteDialog({ kind, id, version, onClose, onDeleted }: { kind: DeleteKind; id: string; version?: number; onClose: () => void; onDeleted: (label: string) => void }) {
  const shell = useShell();
  const ref = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [plan, setPlan] = useState<DeletePlan | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One identity per confirmation, so a retry after a lost answer cannot delete twice or report a false failure.
  const requestId = useRef(newRequestId());

  useEffect(() => {
    ref.current?.showModal();
    cancel.current?.focus();
    let live = true;
    read<{ plan: DeletePlan }>(`/api/delete-preview?kind=${kind}&id=${id}`)
      .then((result) => live && setPlan(result.plan))
      .catch(() => live && setLoadFailed(true));
    return () => {
      live = false;
    };
  }, [kind, id]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!plan || plan.refusal) return;
    setBusy(true);
    setError(null);
    try {
      const result = await write<{ deleted: { label: string } }>(`${kind}.delete`, version === undefined ? { id } : { id, expectedVersion: version }, requestId.current);
      shell.toast({ message: `Deleted ${result.deleted.label}.` });
      onDeleted(result.deleted.label);
      onClose();
    } catch (failure) {
      setError(
        failure instanceof ApiError
          ? failure.code === "VERSION_CONFLICT"
            ? "Someone else changed this. Close this, check the latest details, then try again."
            : (failure.issues[0]?.message ?? failure.message)
          : "Could not confirm it was deleted. Try again; it cannot be deleted twice.",
      );
      setBusy(false);
    }
  }

  return (
    <dialog ref={ref} className="dialog" aria-labelledby="delete-title" onClose={onClose}>
      <form onSubmit={submit} className="stack" noValidate>
        <h2 id="delete-title">{plan ? `Delete ${plan.label}?` : "Delete?"}</h2>
        {loadFailed ? (
          <p className="error-text" role="alert">
            Could not check what would be deleted. Close this and try again.
          </p>
        ) : !plan ? (
          <p className="muted">Checking…</p>
        ) : plan.refusal ? (
          <p className="error-text" role="alert">
            {plan.refusal}
          </p>
        ) : (
          <>
            {plan.removes.length === 0 ? (
              <p>Nothing else is deleted with it.</p>
            ) : (
              <>
                <p>This also deletes:</p>
                <ul>
                  {plan.removes.map((entry) => (
                    <li key={entry.what}>
                      {entry.count} {entry.what}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <p>
              <strong>This cannot be undone.</strong> Back up first (File → Back up the records…) if you may need it.
            </p>
          </>
        )}
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          {plan && !plan.refusal && (
            <button type="submit" className="button danger" disabled={busy}>
              {busy ? "Deleting…" : "Delete"}
            </button>
          )}
          <button type="button" className="button quiet" ref={cancel} onClick={onClose}>
            {plan?.refusal || loadFailed ? "Close" : "Cancel"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
