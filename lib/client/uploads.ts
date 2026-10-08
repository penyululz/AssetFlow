/**
 * A file on its way to the host, as something every copy of a form can see.
 *
 * Sending a file takes a while, and the form that started it may be closed and opened again meanwhile. So
 * the fact that an upload is going, and which one, lives in the draft store beside the form's draft:
 *  - while one upload owns the form, no other can be started from any copy of it;
 *  - when an upload finishes, it may only touch the draft if it is still the one that owns the form;
 *  - an upload that lost ownership (the person chose to start again) ends quietly: its file stays on the
 *    host, unattached, and nothing is attached on its behalf.
 */
import { clearDraft, getDraft, setDraft } from "./drafts";

export type PendingUpload = { token: string; fileName: string; size: number; phase: "sending" | "failed"; message?: string };
const keyOf = (formKey: string) => `${formKey}#upload`;

export const pendingUpload = (userId: string, formKey: string) => getDraft<PendingUpload>(userId, keyOf(formKey));

/** Claims the form for one upload. Null means another upload already owns it and nothing was started. */
export function beginUpload(userId: string, formKey: string, file: { name: string; size: number }): string | null {
  if (pendingUpload(userId, formKey)?.phase === "sending") return null;
  const token = crypto.randomUUID();
  setDraft<PendingUpload>(userId, keyOf(formKey), { token, fileName: file.name, size: file.size, phase: "sending" });
  return token;
}

export const ownsUpload = (userId: string, formKey: string, token: string) => pendingUpload(userId, formKey)?.token === token;

/**
 * The upload finished. If it still owns the form, `merge` is given the form's draft AS IT IS NOW and returns the
 * draft to keep; ownership is then released. Returns false, and changes nothing, if ownership was lost.
 */
export function completeUpload<T>(userId: string, formKey: string, token: string, merge: (current: T | undefined) => T): boolean {
  if (!ownsUpload(userId, formKey, token)) return false;
  setDraft<T>(userId, formKey, merge(getDraft<T>(userId, formKey)));
  clearDraft(userId, keyOf(formKey));
  return true;
}

/** The upload failed. Shown by every copy of the form until the person chooses a file again. Ignored if ownership was lost. */
export function failUpload(userId: string, formKey: string, token: string, message: string) {
  const current = pendingUpload(userId, formKey);
  if (current?.token === token) setDraft<PendingUpload>(userId, keyOf(formKey), { ...current, phase: "failed", message });
}

/** Gives up the form's claim (the person starts again, or dismisses a failure). An upload still in flight will find it no longer owns the form. */
export const releaseUpload = (userId: string, formKey: string) => clearDraft(userId, keyOf(formKey));
