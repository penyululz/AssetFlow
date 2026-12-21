"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { gaps } from "../ui/FlowUI";
import { ApiError, read } from "@/lib/client/api";
import { formatDateTime } from "@/lib/client/format";
import { useSaveSettled } from "@/lib/client/save";
import type { AuditCounts, AuditDetail, AuditStatus, AuditSummary } from "@/lib/server/inspections/asset-audits";
import { useManagement, useFormChanges } from "../shell/AppShell";
import { Icon, type IconName } from "../ui/Icon";
import { useForm } from "../ui/useForm";

export const AUDIT_STATUS: Record<AuditStatus, { label: string; icon: IconName; tone: string }> = {
  open: { label: "Open", icon: "clock", tone: "info" },
  finished: { label: "Finished", icon: "check", tone: "good" },
  cancelled: { label: "Cancelled", icon: "close", tone: "muted" },
};

export const loadFailureText = (error: unknown) =>
  error instanceof ApiError ? (error.issues[0]?.message ?? error.message) : "Could not load this. Check that AssetFlow is still running, then refresh.";

/** "Found 3, Found (moved) 1, Missing 2": how many were found, then every other count that is not zero, in the result labels' words. */
export function countsText(counts: AuditCounts) {
  const parts: [string, number | null][] = [
    ["Found", counts.found],
    ["Found but not active", counts.notActive],
    ["Found (moved)", counts.moved],
    ["In the wrong place", counts.wrongPlace],
    ["From another site", counts.otherSite],
    ["Unexpected", counts.unexpected],
    ["Missing", counts.missing],
  ];
  return parts
    .filter((part, index) => part[1] || index === 0)
    .map(([label, value]) => `${label} ${value ?? 0}`)
    .join(", ");
}

/** Who started it and when, and how it ended. */
export function auditDates(audit: AuditSummary) {
  const started = `Started by ${audit.startedBy}, ${formatDateTime(audit.startedAt)}.`;
  if (audit.status === "finished" && audit.finishedAt) return `${started} Finished by ${audit.finishedBy ?? "someone"}, ${formatDateTime(audit.finishedAt)}.`;
  return started;
}

export function AuditsScreen() {
  const shell = useManagement();
  const canWrite = shell.summary.canAddItems;
  const lab=shell.hosted?shell.summary.labs[0]?.id:undefined;
  const [audits, setAudits] = useState<AuditSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const load = useCallback(async () => {
    try {
      setAudits((await read<{ audits: AuditSummary[] }>("/api/audits"+(lab?"?labId="+lab:""))).audits);
      setLoadError(null);
    } catch (error) {
      setLoadError(loadFailureText(error));
      setAudits((current) => current ?? []);
    }
  }, [lab]);
  useEffect(() => void load(), [load]);
  useSaveSettled(load);
  useFormChanges(load);

  return (
    <div className="stack-lg">
      <header className="page-head">
        <div>
          {shell.hosted&&<p className="af-cap">{gaps("Assets / "+(shell.summary.labs[0]?.name??"Site"))}</p>}
          <h1 tabIndex={-1}>Asset audits</h1>
          <p className="muted">Check a site room by room: scan or tick what is there, and keep a dated record of what was found and what is missing.</p>
        </div>
        <button type="button" className="button primary" onClick={() => setStarting(true)} disabled={!canWrite} aria-expanded={starting}>
          <Icon name="plus" /> Start audit
        </button>
      </header>

      {starting && canWrite && <StartAuditForm onClose={() => setStarting(false)} />}

      {loadError && (
        <p className="notice" role="status">
          <Icon name="info" /> {loadError}
          <button type="button" className="button quiet" onClick={() => void load()}>
            Refresh
          </button>
        </p>
      )}

      {audits === null ? (
        <div className="skeleton" role="status" aria-busy="true" aria-label="Loading audits" />
      ) : loadError && audits.length === 0 ? null : audits.length === 0 ? (
        <div className="empty">
          <Icon name="clipboard" size={32} />
          <p>No audits yet.</p>
          {canWrite && (
            <button type="button" className="button primary" onClick={() => setStarting(true)}>
              Start your first audit
            </button>
          )}
        </div>
      ) : (
        <ul className="work-list" data-testid="audits">
          {audits.map((audit) => {
            const status = AUDIT_STATUS[audit.status];
            return (
              <li key={audit.id} className="card stack" data-ref={audit.ref}>
                <div className="actions">
                  <span className="tag plain">{audit.ref}</span>
                  <Link href={`/audits/${audit.id}`+(lab?"?lab="+lab:"")}>
                    <strong>{audit.labName}</strong>
                  </Link>
                  <span className="status-chip" data-tone={status.tone}>
                    <Icon name={status.icon} size={16} /> {status.label}
                  </span>
                </div>
                <p className="muted">
                  {auditDates(audit)}
                  {audit.status === "cancelled" && audit.cancelReason ? ` Cancelled: ${audit.cancelReason}` : ""}
                  {audit.note ? ` Note: ${audit.note}` : ""}
                </p>
                <p className="muted">
                  {countsText(audit.counts)}. {audit.counts.roomsDone} {audit.counts.roomsDone === 1 ? "room" : "rooms"} done.
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function StartAuditForm({ onClose }: { onClose: () => void }) {
  const shell = useManagement();
  const router = useRouter();
  const labs = shell.summary.labs;
  const form = useForm("audits:start", { labId: labs.length === 1 ? labs[0]!.id : "", note: "" });
  const [issues, setIssues] = useState<{ path: string; message: string }[]>([]);
  const value = form.value;
  const errorFor = (path: string) => issues.find((issue) => issue.path === path)?.message;

  return (
    <section className="card stack" aria-labelledby="start-audit-title" data-testid="start-audit">
      <h2 id="start-audit-title">Start audit</h2>
      <form
        className="stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          setIssues([]);
          void form.save<{ audit: AuditDetail }>(
            "audit.start",
            { labId: value.labId, note: value.note },
            (result) => {
              shell.toast({ message: `Started ${result.audit.ref} for ${result.audit.labName}.` });
              router.push(`/audits/${result.audit.id}`+(shell.hosted?"?lab="+result.audit.labId:""));
            },
            () => undefined,
            (failure) => setIssues(failure.issues),
          );
        }}
      >
        <div className="form-grid">
          <div className="field">
            <label className="label" htmlFor="audit-lab">
              Site
            </label>
            <select
              id="audit-lab"
              value={value.labId}
              onChange={(event) => form.set({ ...value, labId: event.target.value })}
              aria-invalid={Boolean(errorFor("labId")) || undefined}
              aria-describedby={errorFor("labId") ? "audit-lab-error" : undefined}
              autoFocus
            >
              <option value="">Choose a site</option>
              {labs.map((lab) => (
                <option key={lab.id} value={lab.id}>
                  {lab.code} – {lab.name}
                </option>
              ))}
            </select>
            {errorFor("labId") && (
              <span className="error-text" id="audit-lab-error">
                {errorFor("labId")}
              </span>
            )}
          </div>
          <div className="field">
            <label className="label" htmlFor="audit-note">
              Note (optional)
            </label>
            <input
              id="audit-note"
              type="text"
              value={value.note}
              onChange={(event) => form.set({ ...value, note: event.target.value })}
              autoComplete="off"
              aria-invalid={Boolean(errorFor("note")) || undefined}
              aria-describedby={errorFor("note") ? "audit-note-error" : undefined}
            />
            {errorFor("note") && (
              <span className="error-text" id="audit-note-error">
                {errorFor("note")}
              </span>
            )}
          </div>
        </div>
        {/* A refusal of the site or the note is said once, under its field. */}
        {!errorFor("labId") && !errorFor("note") && form.problem}
        <div className="actions">
          <button type="submit" className="button primary" disabled={form.busy}>
            {form.busy ? "Saving…" : "Start audit"}
          </button>
          <button
            type="button"
            className="button quiet"
            disabled={form.busy}
            onClick={() => {
              form.abandon();
              onClose();
            }}
          >
            Cancel
          </button>
        </div>
      </form>
    </section>
  );
}
