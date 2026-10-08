"use client";

import { useState } from "react";
import { ApiError, post, type Issue } from "@/lib/client/api";
import { clearAllDrafts } from "@/lib/client/drafts";

const failureText = (error: unknown) => (error instanceof ApiError ? error.message : "Can't reach the Asset Management host. Try again.");

function PasswordField({ id, label, name, hint, error, autoComplete }: { id: string; label: string; name: string; hint?: string; error?: string; autoComplete: string }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="field">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <div className="password-row">
        <input id={id} name={name} type={shown ? "text" : "password"} autoComplete={autoComplete} aria-invalid={Boolean(error)} aria-describedby={`${id}-note`} />
        <button type="button" className="button quiet" onClick={() => setShown(!shown)} aria-pressed={shown} aria-controls={id}>
          {shown ? "Hide" : "Show"}
        </button>
      </div>
      <span id={`${id}-note`} className={error ? "field-error" : "hint"}>
        {error ?? hint ?? ""}
      </span>
    </div>
  );
}

export function SignInForm() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await post("/api/auth/sign-in", { login: form.get("login"), password: form.get("password") });
      clearAllDrafts();
      window.location.assign("/");
    } catch (failure) {
      setError(failureText(failure));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="stack" noValidate>
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <div className="field">
        <label className="label" htmlFor="sign-in-login">
          Login
        </label>
        <input id="sign-in-login" name="login" type="text" autoComplete="username" autoCapitalize="none" autoFocus />
      </div>
      <PasswordField id="sign-in-password" name="password" label="Password" autoComplete="current-password" />
      <button type="submit" className="button primary large" disabled={busy}>
        {busy ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}

export function SetupForm() {
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [busy, setBusy] = useState(false);
  const issue = (path: string) => issues.find((entry) => entry.path === path)?.message;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError(null);
    if (form.get("password") !== form.get("confirm")) {
      setIssues([{ path: "confirm", message: "The two passwords do not match." }]);
      return;
    }
    setBusy(true);
    setIssues([]);
    try {
      await post("/api/setup", {
        organisationName: form.get("organisationName"),
        name: form.get("name"),
        login: form.get("login"),
        password: form.get("password"),
      });
      window.location.assign("/");
    } catch (failure) {
      setError(failureText(failure));
      if (failure instanceof ApiError) setIssues(failure.issues);
      setBusy(false);
    }
  }

  const text = (name: string, label: string, hint?: string, defaultValue?: string) => (
    <div className="field">
      <label className="label" htmlFor={`setup-${name}`}>
        {label}
      </label>
      <input id={`setup-${name}`} name={name} type="text" defaultValue={defaultValue} autoComplete="off" aria-invalid={Boolean(issue(name))} aria-describedby={`setup-${name}-note`} />
      <span id={`setup-${name}-note`} className={issue(name) ? "field-error" : "hint"}>
        {issue(name) ?? hint ?? ""}
      </span>
    </div>
  );

  return (
    <form onSubmit={submit} className="stack" noValidate>
      {error && issues.length === 0 && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      {text("organisationName", "Organisation or campus")}
      {text("name", "Your name")}
      {text("login", "Administrator login", "You sign in with this.", "admin@assets.local")}
      <PasswordField id="setup-password" name="password" label="Password" autoComplete="new-password" hint="At least 12 characters. A few unrelated words work well. This is the password you will sign in with." error={issue("password")} />
      <PasswordField id="setup-confirm" name="confirm" label="Password again" autoComplete="new-password" error={issue("confirm")} />
      <button type="submit" className="button primary large" disabled={busy}>
        {busy ? "Setting up…" : "Create administrator"}
      </button>
    </form>
  );
}

export function ChangePasswordForm() {
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [busy, setBusy] = useState(false);
  const issue = (path: string) => issues.find((entry) => entry.path === path)?.message;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError(null);
    if (form.get("next") !== form.get("confirm")) {
      setIssues([{ path: "confirm", message: "The two passwords do not match." }]);
      return;
    }
    setBusy(true);
    setIssues([]);
    try {
      await post("/api/auth/password", { current: form.get("current"), next: form.get("next") });
      window.location.assign("/");
    } catch (failure) {
      setError(failureText(failure));
      if (failure instanceof ApiError) setIssues(failure.issues);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="stack" noValidate>
      {error && issues.length === 0 && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <PasswordField id="pw-current" name="current" label="Temporary password" autoComplete="current-password" error={issue("current")} />
      <PasswordField id="pw-next" name="next" label="New password" autoComplete="new-password" hint="At least 12 characters." error={issue("next")} />
      <PasswordField id="pw-confirm" name="confirm" label="New password again" autoComplete="new-password" error={issue("confirm")} />
      <button type="submit" className="button primary large" disabled={busy}>
        {busy ? "Saving…" : "Save password"}
      </button>
    </form>
  );
}
