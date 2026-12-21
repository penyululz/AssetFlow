"use client";

import { useRef, useState, useSyncExternalStore } from "react";
import { ApiError, upload } from "@/lib/client/api";
import { onDrafts } from "@/lib/client/drafts";
import { formatDateTime } from "@/lib/client/format";
import { beginUpload, completeUpload, failUpload, pendingUpload, releaseUpload } from "@/lib/client/uploads";
import type { Assessment } from "@/lib/client/types";
import { useShell } from "../shell/AppShell";
import { Icon } from "../ui/Icon";
import { useForm } from "../ui/useForm";

type Attachment = Assessment["attachments"][number];
const sizeText = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** The photos and documents attached to an assessment. A photo is shown small and opens full size; a PDF downloads. */
export function AttachmentList({ assessment, canWrite, onChanged }: { assessment: Assessment; canWrite?: boolean; onChanged?: () => void }) {
  const [removing, setRemoving] = useState<string | null>(null);
  if (assessment.attachments.length === 0) return null;
  return (
    <ul className="attachments" data-testid="assessment-attachments" aria-label={`Attachments of ${assessment.ref}`}>
      {assessment.attachments.map((attachment) => (
        <li key={attachment.id} className="stack">
          {attachment.mime.startsWith("image/") ? (
            <a href={`/api/files/${attachment.fileId}?view=1`} target="_blank" rel="noreferrer">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/api/files/${attachment.fileId}?view=1`} alt={attachment.caption ?? `Photo attached to ${assessment.ref}: ${attachment.name}`} loading="lazy" />
            </a>
          ) : (
            <a className="button small start" href={`/api/files/${attachment.fileId}`} download>
              Download {attachment.name}
            </a>
          )}
          <span className="muted">
            {attachment.caption ? `${attachment.caption}. ` : ""}
            {attachment.name}, {sizeText(attachment.size)}. Added by {attachment.addedBy}, {formatDateTime(attachment.addedAt)}.
          </span>
          {canWrite &&
            (removing === attachment.id ? (
              <RemoveForm attachment={attachment} onCancel={() => setRemoving(null)} onDone={() => { setRemoving(null); onChanged?.(); }} />
            ) : (
              <button type="button" className="button small quiet start" onClick={() => setRemoving(attachment.id)} aria-label={`Remove ${attachment.name}`}>
                Remove
              </button>
            ))}
        </li>
      ))}
    </ul>
  );
}

function RemoveForm({ attachment, onCancel, onDone }: { attachment: Attachment; onCancel: () => void; onDone: () => void }) {
  const shell = useShell();
  const form = useForm(`assess:detach:${attachment.id}`, "");
  const [issue, setIssue] = useState<string | null>(null);
  const id = `detach-${attachment.id}`;
  return (
    <form
      className="stack inset"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setIssue(null);
        void form.save("assessment.detach", { id: attachment.id, reason: form.value }, () => { shell.toast({ message: `Removed ${attachment.name}. The file is kept on this computer, with the record that it was attached.` }); onDone(); }, onDone, (failure) => setIssue(failure.issues[0]?.message ?? null));
      }}
    >
      <div className="field">
        <label className="label" htmlFor={id}>
          Why is it being removed?
        </label>
        <input id={id} type="text" value={form.value} onChange={(event) => form.set(event.target.value)} autoFocus aria-invalid={Boolean(issue) || undefined} />
        {issue && <span className="error-text">{issue}</span>}
      </div>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button small" disabled={form.busy}>
          {form.busy ? "Removing…" : "Remove attachment"}
        </button>
        <button type="button" className="button small quiet" disabled={form.busy} onClick={() => { form.abandon(); onCancel(); }}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * Attaches a photo or a PDF to an assessment. The file is sent to the host first; nothing is attached until
 * the save that names it succeeds, and that save keeps one identity however often it is retried.
 *
 * Which upload is going is kept beside the form's draft (see lib/client/uploads.ts), not in this component:
 * a copy of the form opened while a file is on its way shows that upload and cannot start another, and an
 * upload only touches the draft, or attaches anything, while it still owns the form.
 */
type AttachDraft = { caption: string; fileId: string | null; fileName: string | null };

export function AttachForm({ assessment, onChanged }: { assessment: Assessment; onChanged: () => void }) {
  const shell = useShell();
  const userId = shell.user.id;
  const formKey = `assess:attach:${assessment.chainId}`;
  const form = useForm<AttachDraft>(formKey, { caption: "", fileId: null, fileName: null });
  const pending = useSyncExternalStore(onDrafts, () => pendingUpload(userId, formKey), () => undefined);
  const input = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<File | null>(null);
  const [issue, setIssue] = useState<string | null>(null);
  const value = form.value;
  const sending = pending?.phase === "sending";
  const id = `attach-${assessment.chainId}`;

  function attach(fileId: string) {
    return form.save(
      "assessment.attach",
      // The caption as it stands at this moment, whichever copy of the form it was typed into.
      { assessmentId: assessment.id, fileId, caption: (form.raw() ?? value).caption },
      () => {
        shell.toast({ message: `Attached to ${assessment.ref}.` });
        setPicked(null);
        if (input.current) input.current.value = "";
        onChanged();
      },
      onChanged,
      (failure) => {
        setIssue(failure.issues[0]?.message ?? failure.message);
        // The host refused this file outright: the next attempt starts from choosing a file again.
        if (failure.issues[0]?.path === "fileId") form.set({ ...(form.raw() ?? value), fileId: null, fileName: null });
      },
    );
  }

  async function submit() {
    setIssue(null);
    const ready = (form.raw() ?? value).fileId;
    if (ready) return void (await attach(ready));
    if (!picked) return setIssue("Choose a photo or a PDF.");
    // The form is claimed for this one upload before anything is sent.
    const token = beginUpload(userId, formKey, picked);
    if (!token) return setIssue("A file is already being sent from this form. Wait for it to finish.");
    let stored: { id: string; name: string };
    try {
      stored = await upload(picked, "assessment");
    } catch (failure) {
      failUpload(userId, formKey, token, failure instanceof ApiError ? failure.message : "The file could not be sent. Nothing was attached.");
      return;
    }
    // Only the upload that still owns the form may put its file into the draft and attach it. One that was
    // given up on ends here: its file stays on the host, attached to nothing.
    const owned = completeUpload<AttachDraft>(userId, formKey, token, (current) => ({ caption: current?.caption ?? "", fileId: stored.id, fileName: stored.name }));
    if (!owned) return;
    await attach(stored.id);
  }

  return (
    <form
      className="stack inset"
      noValidate
      data-testid="attach-form"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="form-grid">
        <div className="field">
          <label className="label" htmlFor={`${id}-file`}>
            Photo or PDF
          </label>
          {sending ? (
            <p id={`${id}-file`} role="status">
              Sending {pending.fileName}…
            </p>
          ) : value.fileId ? (
            <p id={`${id}-file`}>
              {value.fileName} has been sent and is waiting to be attached.{" "}
              <button
                type="button"
                className="button small quiet"
                onClick={() => {
                  setPicked(null);
                  form.set({ ...value, fileId: null, fileName: null });
                }}
                disabled={form.busy}
              >
                Choose a different file
              </button>
            </p>
          ) : (
            <input
              id={`${id}-file`}
              ref={input}
              type="file"
              accept="image/jpeg,image/png,image/webp,application/pdf"
              onChange={(event) => {
                setPicked(event.target.files?.[0] ?? null);
                if (pending?.phase === "failed") releaseUpload(userId, formKey);
              }}
              disabled={form.busy}
              aria-describedby={`${id}-hint`}
              aria-invalid={Boolean(issue || pending?.phase === "failed") || undefined}
            />
          )}
          <span className="hint" id={`${id}-hint`}>
            JPEG, PNG, WebP or PDF, up to 10 MB. On a phone you can take the photo now.
          </span>
          {pending?.phase === "failed" && <span className="error-text" role="alert">{pending.fileName}: {pending.message}</span>}
          {issue && <span className="error-text" role="alert">{issue}</span>}
        </div>
        <div className="field">
          <label className="label" htmlFor={`${id}-caption`}>
            What it shows (optional)
          </label>
          <input id={`${id}-caption`} type="text" value={value.caption} onChange={(event) => form.set({ ...(form.raw() ?? value), caption: event.target.value })} maxLength={200} />
        </div>
      </div>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button small" disabled={form.busy || sending}>
          <Icon name="attachment" size={16} /> {sending ? "Sending…" : form.busy ? "Attaching…" : "Attach"}
        </button>
        {sending && (
          <button
            type="button"
            className="button small quiet"
            onClick={() => {
              // The file that was being sent is forgotten here too: the empty picker that replaces it must not still hold it.
              setPicked(null);
              releaseUpload(userId, formKey);
            }}
          >
            Stop waiting and choose again
          </button>
        )}
      </div>
    </form>
  );
}