"use client";

import { useRef, useState } from "react";
import { ApiError, upload } from "@/lib/client/api";
import { formatDateTime } from "@/lib/client/format";
import type { Assessment } from "@/lib/client/types";
import { useShell } from "./AppShell";
import { Icon } from "./Icon";
import { useForm } from "./useForm";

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
        void form.save("assessment.detach", { id: attachment.id, reason: form.value }, () => { shell.toast({ message: `Removed ${attachment.name}. The file is kept on the host, with the record that it was attached.` }); onDone(); }, onDone, (failure) => setIssue(failure.issues[0]?.message ?? null));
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
 */
export function AttachForm({ assessment, onChanged }: { assessment: Assessment; onChanged: () => void }) {
  const shell = useShell();
  // What is kept is the caption and, once the file has been sent, the host's ID for it: a retry never sends another file under the same save.
  const form = useForm<{ caption: string; fileId: string | null; fileName: string | null }>(`assess:attach:${assessment.chainId}`, { caption: "", fileId: null, fileName: null });
  const input = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [issue, setIssue] = useState<string | null>(null);
  const value = form.value;
  const id = `attach-${assessment.chainId}`;

  async function submit() {
    setIssue(null);
    let fileId = value.fileId;
    if (!fileId) {
      if (!picked) return setIssue("Choose a photo or a PDF.");
      setSending(true);
      try {
        const stored = await upload(picked, "assessment");
        fileId = stored.id;
        // Merged into the draft as it is NOW: a caption typed while the file was on its way is kept.
        form.set({ ...(form.raw() ?? value), fileId, fileName: stored.name });
      } catch (failure) {
        setSending(false);
        return setIssue(failure instanceof ApiError ? failure.message : "The file could not be sent. Nothing was attached.");
      }
      setSending(false);
    }
    await form.save(
      "assessment.attach",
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
          {value.fileId ? (
            <p id={`${id}-file`}>
              {value.fileName} has been sent and is waiting to be attached.{" "}
              <button type="button" className="button small quiet" onClick={() => form.set({ ...value, fileId: null, fileName: null })} disabled={form.busy}>
                Choose a different file
              </button>
            </p>
          ) : (
            <input id={`${id}-file`} ref={input} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(event) => setPicked(event.target.files?.[0] ?? null)} disabled={sending || form.busy} aria-describedby={`${id}-hint`} aria-invalid={Boolean(issue) || undefined} />
          )}
          <span className="hint" id={`${id}-hint`}>
            JPEG, PNG, WebP or PDF, up to 10 MB. On a phone you can take the photo now.
          </span>
          {issue && <span className="error-text" role="alert">{issue}</span>}
        </div>
        <div className="field">
          <label className="label" htmlFor={`${id}-caption`}>
            What it shows (optional)
          </label>
          <input id={`${id}-caption`} type="text" value={value.caption} onChange={(event) => form.set({ ...value, caption: event.target.value })} maxLength={200} />
        </div>
      </div>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button small" disabled={form.busy || sending}>
          <Icon name="plus" size={16} /> {sending ? "Sending the file…" : form.busy ? "Attaching…" : "Attach"}
        </button>
      </div>
    </form>
  );
}
