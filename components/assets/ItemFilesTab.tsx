"use client";

import { useRef, useState, useSyncExternalStore } from "react";
import { useKept } from "@/lib/client/save";
import { ApiError, upload } from "@/lib/client/api";
import { onDrafts } from "@/lib/client/drafts";
import { formatDateTime } from "@/lib/client/format";
import { beginUpload, completeUpload, failUpload, pendingUpload, releaseUpload } from "@/lib/client/uploads";
import type { ItemDetail } from "@/lib/client/types";
import { useShell } from "../shell/AppShell";
import { Icon } from "../ui/Icon";
import { useForm } from "../ui/useForm";

type Attachment = ItemDetail["attachments"][number];
type Kind = Attachment["kind"];
type DocumentType = NonNullable<Attachment["documentType"]>;

const sizeText = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
export const DOCUMENT_LABEL: Record<DocumentType, string> = { invoice: "Invoice", receipt: "Receipt", manual: "Manual", warranty: "Warranty certificate", service: "Service document", other: "Other" };
export const KIND_WORDS: Record<Exclude<Kind, "document">, string> = { main_photo: "main photo", serial_photo: "serial number photo", photo: "photo" };
const PHOTO_CHOICES: [Exclude<Kind, "document">, string][] = [["main_photo", "Main photo"], ["serial_photo", "Serial number photo"], ["photo", "Other identification photo"]];

/** What an attachment is, in words: a document's type, or the kind of photo. */
export const attachmentLabel = (kind: Kind, documentType: DocumentType | null) => (kind === "document" ? DOCUMENT_LABEL[documentType ?? "other"] : KIND_WORDS[kind]);

type Props = {
  item: { id: string; name: string; lifecycle: string };
  attachments: Attachment[];
  /** May change this item's photos and documents: false for a read-only person or an archived item. */
  canWrite: boolean;
  hidden: boolean;
  onChanged: () => void;
};

/** The photos and documents of an item. A retired or disposed item takes documents only. */
export function ItemFilesTab({ item, attachments, canWrite, hidden, onChanged }: Props) {
  const [showRemoved, setShowRemoved] = useState(false);
  const shell = useShell();
  // Which add form is open survives a reload, with the draft and any upload kept beside it.
  const addingKept = useKept<"photo" | "document" | null>(shell.user.id, `item:files:open:${item.id}`, null);
  const adding = addingKept.value;
  const setAdding = addingKept.set;
  const [removing, setRemoving] = useState<string | null>(null);
  const photosAllowed = item.lifecycle === "active";
  const shown = attachments.filter((entry) => showRemoved || !entry.removedAt);
  const hasMain = attachments.some((entry) => entry.kind === "main_photo" && !entry.removedAt);
  const done = () => {
    setAdding(null);
    onChanged();
  };
  return (
    <section className="card" role="tabpanel" id="panel-files" aria-labelledby="tab-files" hidden={hidden} data-testid="item-files">
      <div className="stack">
      <h2>Photos and documents</h2>
      <label className="choice">
        <input type="checkbox" checked={showRemoved} onChange={(event) => setShowRemoved(event.target.checked)} />
        Show removed
      </label>
      {!photosAllowed && <p className="muted">This item is retired or disposed of, so only documents can be added.</p>}
      {canWrite && (
        <div className="actions">
          {photosAllowed && (
            <button type="button" className="button small" aria-expanded={adding === "photo"} onClick={() => setAdding(adding === "photo" ? null : "photo")}>
              <Icon name="plus" size={16} /> Add photo
            </button>
          )}
          <button type="button" className="button small" aria-expanded={adding === "document"} onClick={() => setAdding(adding === "document" ? null : "document")}>
            <Icon name="plus" size={16} /> Add document
          </button>
        </div>
      )}
      {canWrite && adding && <AddForm key={adding} item={item} mode={adding} hasMain={hasMain} onDone={done} />}
      {shown.length === 0 ? (
        <p className="muted">No photos or documents yet.</p>
      ) : (
        <ul className="attachments" data-testid="item-attachments" aria-label={`Photos and documents of ${item.name}`}>
          {shown.map((entry) => (
            <li key={entry.id} className="stack" data-testid="item-attachment">
              {entry.mime.startsWith("image/") ? (
                <a href={`/api/files/${entry.fileId}?view=1`} target="_blank" rel="noreferrer">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/api/files/${entry.fileId}?view=1`} alt={entry.caption ?? `Photo of ${item.name}: ${entry.name}`} loading="lazy" />
                </a>
              ) : (
                <a className="button small start" href={`/api/files/${entry.fileId}`} download>
                  Download {entry.name}
                </a>
              )}
              <span>
                {entry.kind === "main_photo" ? <span className="chip-status">Main photo</span> : <strong>{attachmentLabel(entry.kind, entry.documentType)}</strong>}
              </span>
              <span className="muted">
                {entry.caption ? `${entry.caption}. ` : ""}
                {entry.name}, {sizeText(entry.size)}. Added {formatDateTime(entry.addedAt)}.
              </span>
              {entry.removedAt ? (
                <span className="muted">
                  Removed: {entry.removeReason}
                  {entry.removedBy ? ` (${entry.removedBy}, ${formatDateTime(entry.removedAt)})` : ""}
                </span>
              ) : (
                canWrite && (
                  <>
                    {entry.kind === "photo" && photosAllowed && <MakeMain attachment={entry} onDone={onChanged} />}
                    {removing === entry.id ? (
                      <RemoveForm attachment={entry} onCancel={() => setRemoving(null)} onDone={() => { setRemoving(null); onChanged(); }} />
                    ) : (
                      <button type="button" className="button small quiet start" onClick={() => setRemoving(entry.id)} aria-label={`Remove ${entry.name}`}>
                        Remove
                      </button>
                    )}
                  </>
                )
              )}
            </li>
          ))}
        </ul>
      )}
      </div>
    </section>
  );
}

function MakeMain({ attachment, onDone }: { attachment: Attachment; onDone: () => void }) {
  const shell = useShell();
  const form = useForm(`item:main:${attachment.id}`, "");
  return (
    <>
      <button
        type="button"
        className="button small quiet start"
        disabled={form.busy}
        aria-label={`Make main photo: ${attachment.name}`}
        onClick={() => void form.save("item.attachment.main", { id: attachment.id }, () => { shell.toast({ message: `${attachment.name} is now the main photo.` }); onDone(); }, onDone)}
      >
        Make main photo
      </button>
      {form.problem}
    </>
  );
}

function RemoveForm({ attachment, onCancel, onDone }: { attachment: Attachment; onCancel: () => void; onDone: () => void }) {
  const shell = useShell();
  const form = useForm(`item:detach:${attachment.id}`, "");
  const [issue, setIssue] = useState<string | null>(null);
  const id = `remove-${attachment.id}`;
  return (
    <form
      className="stack inset"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setIssue(null);
        void form.save("item.attachment.remove", { id: attachment.id, reason: form.value }, () => { shell.toast({ message: `Removed ${attachment.name}. The file is kept on this computer, with the record that it was attached.` }); onDone(); }, onDone, (failure) => setIssue(failure.issues[0]?.message ?? failure.message));
      }}
    >
      <div className="field">
        <label className="label" htmlFor={id}>
          Why is it being removed?
        </label>
        <textarea id={id} rows={2} value={form.value} onChange={(event) => form.set(event.target.value)} maxLength={300} autoFocus aria-invalid={Boolean(issue) || undefined} />
        {issue && <span className="error-text">{issue}</span>}
      </div>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button small" disabled={form.busy}>
          {form.busy ? "Removing…" : "Remove"}
        </button>
        <button type="button" className="button small quiet" disabled={form.busy} onClick={() => { form.abandon(); onCancel(); }}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * Attaches a photo or a document to an item. The file is sent to the host first; nothing is attached until
 * the save that names it succeeds. Which upload is going is kept beside the form's draft (lib/client/uploads.ts).
 */
type AttachDraft = { caption: string; fileId: string | null; fileName: string | null; kind: Kind; documentType: DocumentType };

function AddForm({ item, mode, hasMain, onDone }: { item: Props["item"]; mode: "photo" | "document"; hasMain: boolean; onDone: () => void }) {
  const shell = useShell();
  const userId = shell.user.id;
  const formKey = `item:attach:${item.id}:${mode}`;
  const fresh: AttachDraft = { caption: "", fileId: null, fileName: null, kind: mode === "document" ? "document" : hasMain ? "photo" : "main_photo", documentType: "invoice" };
  const form = useForm<AttachDraft>(formKey, fresh);
  const pending = useSyncExternalStore(onDrafts, () => pendingUpload(userId, formKey), () => undefined);
  const input = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<File | null>(null);
  const [issue, setIssue] = useState<string | null>(null);
  const value = form.value;
  const sending = pending?.phase === "sending";
  const id = `attach-${mode}`;
  const noun = mode === "document" ? "document" : "photo";

  function attach(fileId: string) {
    const draft = form.raw() ?? value;
    return form.save(
      "item.attachment.add",
      { itemId: item.id, fileId, kind: draft.kind, documentType: draft.kind === "document" ? draft.documentType : null, caption: draft.caption },
      () => {
        shell.toast({ message: `Added the ${noun} to ${item.name}.` });
        setPicked(null);
        if (input.current) input.current.value = "";
        onDone();
      },
      onDone,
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
    if (!picked) return setIssue(mode === "document" ? "Choose a PDF or an image." : "Choose a photo.");
    const token = beginUpload(userId, formKey, picked);
    if (!token) return setIssue("A file is already being sent from this form. Wait for it to finish.");
    let stored: { id: string; name: string };
    try {
      stored = await upload(picked, "item");
    } catch (failure) {
      failUpload(userId, formKey, token, failure instanceof ApiError ? failure.message : "The file could not be sent. Nothing was attached.");
      return;
    }
    const owned = completeUpload<AttachDraft>(userId, formKey, token, (current) => ({ ...(current ?? fresh), fileId: stored.id, fileName: stored.name }));
    if (!owned) return;
    await attach(stored.id);
  }

  return (
    <form
      className="stack inset"
      noValidate
      data-testid={`attach-${mode}-form`}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="form-grid">
        <div className="field">
          <label className="label" htmlFor={`${id}-file`}>
            {mode === "document" ? "Document (PDF or image)" : "Photo"}
          </label>
          {sending ? (
            <p id={`${id}-file`} role="status">
              Sending {pending.fileName}…
            </p>
          ) : value.fileId ? (
            <p id={`${id}-file`}>
              {value.fileName} has been sent and is waiting to be attached.{" "}
              <button type="button" className="button small quiet" onClick={() => { setPicked(null); form.set({ ...value, fileId: null, fileName: null }); }} disabled={form.busy}>
                Choose a different file
              </button>
            </p>
          ) : (
            <input
              id={`${id}-file`}
              ref={input}
              type="file"
              accept={mode === "document" ? "image/jpeg,image/png,image/webp,application/pdf" : "image/jpeg,image/png,image/webp"}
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
            {mode === "document" ? "PDF up to 20 MB, or JPEG, PNG or WebP up to 10 MB." : "JPEG, PNG or WebP, up to 10 MB."}
          </span>
          {pending?.phase === "failed" && <span className="error-text" role="alert">{pending.fileName}: {pending.message}</span>}
          {issue && <span className="error-text" role="alert">{issue}</span>}
        </div>
        {mode === "document" ? (
          <div className="field">
            <label className="label" htmlFor={`${id}-type`}>
              Kind of document
            </label>
            <select id={`${id}-type`} value={value.documentType} onChange={(event) => form.set({ ...(form.raw() ?? value), documentType: event.target.value as DocumentType })}>
              {(Object.keys(DOCUMENT_LABEL) as DocumentType[]).map((type) => (
                <option key={type} value={type}>
                  {DOCUMENT_LABEL[type]}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div className="field">
            <label className="label" htmlFor={`${id}-kind`}>
              Kind of photo
            </label>
            <select id={`${id}-kind`} value={value.kind} onChange={(event) => form.set({ ...(form.raw() ?? value), kind: event.target.value as Kind })}>
              {PHOTO_CHOICES.map(([kind, label]) => (
                <option key={kind} value={kind}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label className="label" htmlFor={`${id}-caption`}>
            Caption (optional)
          </label>
          <input id={`${id}-caption`} type="text" value={value.caption} onChange={(event) => form.set({ ...(form.raw() ?? value), caption: event.target.value })} maxLength={200} />
        </div>
      </div>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button small" disabled={form.busy || sending}>
          <Icon name="plus" size={16} /> {sending ? "Sending…" : form.busy ? "Attaching…" : `Attach ${noun}`}
        </button>
        {sending && (
          <button type="button" className="button small quiet" onClick={() => { setPicked(null); releaseUpload(userId, formKey); }}>
            Stop waiting and choose again
          </button>
        )}
      </div>
    </form>
  );
}
