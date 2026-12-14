"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError, post, read } from "@/lib/client/api";
import { formatDateTime } from "@/lib/client/format";
import type { GoogleStatus } from "@/lib/server/google-link";
import { useShell } from "./AppShell";

type Issue = { path: string; message: string };
const MIN_PASSWORD = 10;

/**
 * Settings → Google Drive: this computer's link to one Google account, and its automatic backups.
 * Each computer links its own account, so each person's backups go to their own Drive (owner, 14 Dec 2026).
 */
export function GoogleDriveSection() {
  const shell = useShell();
  const [status, setStatus] = useState<GoogleStatus | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [client, setClient] = useState({ clientId: "", clientSecret: "" });
  const [password, setPassword] = useState({ password: "", confirm: "" });
  const errorFor = (path: string) => issues.find((issue) => issue.path === path)?.message;

  const load = useCallback(async () => {
    try {
      setStatus(await read<GoogleStatus>("/api/google", { background: true }));
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, []);
  useEffect(() => void load(), [load]);
  // While a sign-in is in progress in the browser, look every two seconds for its outcome.
  const waiting = status?.signIn?.outcome === "waiting" && !status.linked;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [waiting, load]);

  const act = async (body: Record<string, unknown>, done?: (result: { status: GoogleStatus; url?: string }) => void) => {
    setBusy(true);
    setIssues([]);
    setProblem(null);
    try {
      const result = await post<{ status: GoogleStatus; url?: string }>("/api/google", body);
      setStatus(result.status);
      done?.(result);
    } catch (failure) {
      if (failure instanceof ApiError && failure.issues.length) setIssues(failure.issues);
      else setProblem(failure instanceof Error ? failure.message : "That did not work. Try again.");
    } finally {
      setBusy(false);
    }
  };

  if (!status)
    return (
      <section className="card stack" aria-labelledby="settings-google">
        <h2 id="settings-google">Google Drive backups</h2>
        <p className={loadFailed ? "error-text" : "muted"}>{loadFailed ? "The Google Drive settings could not be loaded. Reload the page to try again." : "Loading…"}</p>
      </section>
    );

  const backups = status.backups;
  return (
    <section className="card stack" aria-labelledby="settings-google" data-testid="settings-google">
      <h2 id="settings-google">Google Drive backups</h2>
      <p className="muted">
        {status.automatic
          ? `AssetFlow backs up the records by itself once a day into Documents\\Asset Management backups\\Automatic, keeping the newest ${status.kept}. Link a Google account to keep a locked copy in that account's Drive as well.`
          : "Automatic backups are made by the installed desktop program. You can still link an account here."}
      </p>
      <dl className="facts">
        <div>
          <dt>Last automatic backup</dt>
          <dd>{backups.lastLocalAt ? formatDateTime(backups.lastLocalAt) : "None yet"}</dd>
        </div>
        <div>
          <dt>Last copy in Google Drive</dt>
          <dd>{backups.lastUploadAt ? `${formatDateTime(backups.lastUploadAt)} (${backups.lastUploadEmail ?? "linked account"})` : "None yet"}</dd>
        </div>
      </dl>
      {backups.lastError && (
        <p className="error-text" role="status">
          The last try did not work{backups.lastErrorAt ? ` (${formatDateTime(backups.lastErrorAt)})` : ""}: {backups.lastError}
          {backups.uploadPending ? " The backup on this computer is safe; the upload is tried again every hour." : ""}
        </p>
      )}

      {!status.client ? (
        <form
          className="stack"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void act({ action: "client", ...client }, () => setClient({ clientId: "", clientSecret: "" }));
          }}
        >
          <p>
            First enter the Google sign-in key. It is made once in Google Cloud, as described in <strong>docs/GOOGLE-DRIVE.md</strong>, and is the same for every computer.
          </p>
          <div className="form-grid">
            <div className="field">
              <label className="label" htmlFor="google-client-id">
                Client ID
              </label>
              <input id="google-client-id" type="text" value={client.clientId} onChange={(event) => setClient({ ...client, clientId: event.target.value })} autoComplete="off" spellCheck={false} aria-invalid={Boolean(errorFor("clientId")) || undefined} />
              {errorFor("clientId") && <span className="error-text">{errorFor("clientId")}</span>}
            </div>
            <div className="field">
              <label className="label" htmlFor="google-client-secret">
                Client secret
              </label>
              <input id="google-client-secret" type="password" value={client.clientSecret} onChange={(event) => setClient({ ...client, clientSecret: event.target.value })} autoComplete="off" spellCheck={false} aria-invalid={Boolean(errorFor("clientSecret")) || undefined} />
              {errorFor("clientSecret") && <span className="error-text">{errorFor("clientSecret")}</span>}
            </div>
          </div>
          <div className="actions">
            <button type="submit" className="button" disabled={busy}>
              {busy ? "Saving…" : "Save the sign-in key"}
            </button>
          </div>
        </form>
      ) : status.linked ? (
        <div className="stack">
          <p>
            Linked to <strong>{status.linked.email}</strong> since {formatDateTime(status.linked.linkedAt)}. Each day a locked copy goes to the folder <strong>{status.folder}</strong> in that Drive; the newest {status.kept} are kept.
          </p>
          <p className="hint">To open a copy from Drive, download it, then use File → Unlock a Drive backup… and type the backup password.</p>
          <div className="actions">
            <button type="button" className="button" disabled={busy || !status.automatic} onClick={() => void act({ action: "backupNow" }, () => shell.toast({ message: "A backup will start within a minute." }))}>
              Back up now
            </button>
            <button type="button" className="button" disabled={busy} onClick={() => void act({ action: "unlink" }, () => shell.toast({ message: "Google account unlinked. Copies already in Drive stay there." }))}>
              Unlink
            </button>
          </div>
        </div>
      ) : (
        <form
          className="stack"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void act({ action: "start", ...password }, (result) => {
              setPassword({ password: "", confirm: "" });
              if (result.url) window.open(result.url, "_blank", "noopener");
            });
          }}
        >
          <p>
            Sign in with the Google account whose Drive should hold this computer&apos;s backups: a personal Gmail or a work account. AssetFlow can only see the files it puts there.
          </p>
          <div className="form-grid">
            <div className="field">
              <label className="label" htmlFor="google-password">
                Backup password
              </label>
              <input id="google-password" type="password" value={password.password} onChange={(event) => setPassword({ ...password, password: event.target.value })} autoComplete="new-password" aria-describedby="google-password-hint" aria-invalid={Boolean(errorFor("password")) || undefined} />
              <span className="hint" id="google-password-hint">
                At least {MIN_PASSWORD} characters. The copies in Drive are locked with it. Write it down: without it they cannot be opened.
              </span>
              {errorFor("password") && <span className="error-text">{errorFor("password")}</span>}
            </div>
            <div className="field">
              <label className="label" htmlFor="google-confirm">
                Backup password again
              </label>
              <input id="google-confirm" type="password" value={password.confirm} onChange={(event) => setPassword({ ...password, confirm: event.target.value })} autoComplete="new-password" aria-invalid={Boolean(errorFor("confirm")) || undefined} />
              {errorFor("confirm") && <span className="error-text">{errorFor("confirm")}</span>}
            </div>
          </div>
          {waiting && <p role="status">Finish signing in in your browser. This page updates by itself.</p>}
          {status.signIn?.outcome === "failed" && status.signIn.message && <p className="error-text">{status.signIn.message}</p>}
          <div className="actions">
            <button type="submit" className="button primary" disabled={busy}>
              {busy ? "Opening…" : "Sign in with Google"}
            </button>
            {status.client.from === "settings" && (
              <button type="button" className="button" disabled={busy} onClick={() => void act({ action: "forgetClient" })}>
                Change the sign-in key
              </button>
            )}
          </div>
        </form>
      )}
      {problem && <p className="error-text">{problem}</p>}
    </section>
  );
}
