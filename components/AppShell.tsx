"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError, getConnection, onConnection, post, read, setSessionGate, type Connection } from "@/lib/client/api";
import { clearAllDrafts, hasDrafts } from "@/lib/client/drafts";
import type { Actor, ChangePage, HomeSummary, ItemRow, Kind, LabRef } from "@/lib/client/types";
import { AddItemPanel } from "./AddItemPanel";
import { Icon, type IconName } from "./Icon";

type ChangeListener = (page: ChangePage) => void;
type ItemListener = (item: ItemRow) => void;

type Shell = {
  user: Actor;
  /** Labs, permissions and defaults, delivered with the page so no later read is needed before saving. */
  summary: HomeSummary;
  addLab: (lab: LabRef) => void;
  rememberLastUsed: (lastUsed: { labId: string; kind: Kind }) => void;
  openAddItem: () => void;
  /** Called by whoever saved an item, so every open list shows it at once. */
  announceItem: (item: ItemRow) => void;
  onItemSaved: (listener: ItemListener) => () => void;
  onChanges: (listener: ChangeListener) => () => void;
};

const ShellContext = createContext<Shell | null>(null);
export function useShell(): Shell {
  const shell = useContext(ShellContext);
  if (!shell) throw new Error("useShell must be used inside AppShell");
  return shell;
}

const POLL_MS = 10_000;
const POLL_MAX_MS = 60_000;

const timeOf = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function AppShell({ summary: initial, children }: { summary: HomeSummary; children: ReactNode }) {
  const [summary, setSummary] = useState(initial);
  const user = summary.user;
  const pathname = usePathname();
  const [addItemOpen, setAddItemOpen] = useState(false);
  const [connection, setConnection] = useState<Connection>(getConnection());
  const [pollFailed, setPollFailed] = useState(false);
  const itemListeners = useRef(new Set<ItemListener>());
  const changeListeners = useRef(new Set<ChangeListener>());

  // ---- session expiry: a dialog over the current screen; nothing typed is lost ----
  const dialogRef = useRef<HTMLDialogElement>(null);
  const waiters = useRef<(() => void)[]>([]);
  const [signInError, setSignInError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  useEffect(() => {
    setSessionGate(
      () =>
        new Promise<void>((resolve) => {
          waiters.current.push(resolve);
          const dialog = dialogRef.current;
          if (dialog && !dialog.open) {
            setSignInError(null);
            dialog.showModal();
          }
        }),
    );
    return () => setSessionGate(null);
  }, []);

  async function submitSignIn(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSigningIn(true);
    setSignInError(null);
    try {
      const result = await post<{ user: Actor }>("/api/auth/sign-in", { login: form.get("login"), password: form.get("password") });
      if (result.user.id !== user.id) {
        // Someone else signed in on this browser: the previous person's drafts are not theirs to see.
        clearAllDrafts();
        window.location.assign("/");
        return;
      }
      dialogRef.current?.close();
      waiters.current.splice(0).forEach((resolve) => resolve());
    } catch (error) {
      setSignInError(error instanceof ApiError ? error.message : "Can't reach the LabReport host. Your entries are kept. Try again.");
    } finally {
      setSigningIn(false);
    }
  }

  // ---- change poll: serialised, backs off, and only ever updates the status dot ----
  useEffect(() => onConnection(setConnection), []);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let cursor: number | null = null;
    let delay = POLL_MS;

    async function poll() {
      if (running || stopped) return;
      running = true;
      clearTimeout(timer);
      try {
        const page: ChangePage = await read<ChangePage>(`/api/changes?since=${cursor ?? 0}`, { timeoutMs: 8_000 });
        const first = cursor === null;
        cursor = page.cursor;
        delay = POLL_MS;
        setPollFailed(false);
        if (!first && (page.changes.length > 0 || page.reload)) changeListeners.current.forEach((listener) => listener(page));
      } catch {
        delay = Math.min(delay * 2, POLL_MAX_MS);
        setPollFailed(true);
      } finally {
        running = false;
        if (!stopped) timer = setTimeout(poll, delay);
      }
    }
    const onFocus = () => void poll();
    void poll();
    window.addEventListener("focus", onFocus);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  // ---- a click on Add item made before this code loaded (see app/layout.tsx) ----
  useEffect(() => {
    const early = window as unknown as { __lr3Ready?: boolean; __lr3AddItem?: boolean };
    early.__lr3Ready = true;
    if (early.__lr3AddItem) {
      early.__lr3AddItem = false;
      setAddItemOpen(true);
    }
  }, []);

  // ---- leaving with unsaved entries ----
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (hasDrafts()) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const signOut = useCallback(async () => {
    try {
      await post("/api/auth/sign-out", {});
    } finally {
      clearAllDrafts();
      window.location.assign("/sign-in");
    }
  }, []);

  const shell = useMemo<Shell>(
    () => ({
      user,
      summary,
      addLab: (lab) => setSummary((current) => ({ ...current, labs: [...current.labs, lab] })),
      rememberLastUsed: (lastUsed) => setSummary((current) => ({ ...current, lastUsed })),
      openAddItem: () => setAddItemOpen(true),
      announceItem: (item) => itemListeners.current.forEach((listener) => listener(item)),
      onItemSaved: (listener) => {
        itemListeners.current.add(listener);
        return () => void itemListeners.current.delete(listener);
      },
      onChanges: (listener) => {
        changeListeners.current.add(listener);
        return () => void changeListeners.current.delete(listener);
      },
    }),
    [user, summary],
  );

  const nav: { href: string; label: string; icon: IconName }[] = [
    { href: "/", label: "Home", icon: "home" },
    { href: "/inventory", label: "Inventory", icon: "box" },
    ...(user.role === "administrator" ? [{ href: "/users", label: "Users", icon: "people" as const }] : []),
  ];

  return (
    <ShellContext.Provider value={shell}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div className="shell">
        <nav className="nav" aria-label="Main">
          <div className="nav-brand">
            <span className="tag" aria-hidden="true">
              LR-3
            </span>
            <span className="nav-brand-name">LabReport</span>
          </div>
          <ul className="nav-list">
            {nav.map((entry) => (
              <li key={entry.href}>
                <Link href={entry.href} className="nav-link" aria-current={pathname === entry.href ? "page" : undefined}>
                  <Icon name={entry.icon} />
                  <span>{entry.label}</span>
                </Link>
              </li>
            ))}
          </ul>
          <div className="nav-user">
            <span className="nav-user-name">{user.name}</span>
            <span className="nav-user-role">{user.role}</span>
            <button type="button" className="button quiet" onClick={signOut}>
              Sign out
            </button>
          </div>
        </nav>
        <div className="shell-main">
          <div className="statusbar" aria-live="polite">
            {pollFailed && (
              <span className="status-dot" data-testid="poll-status">
                <Icon name="clock" />
                {connection.lastOkAt ? `Showing data from ${timeOf(connection.lastOkAt)}. Updating…` : "Updating…"}
              </span>
            )}
          </div>
          <main id="main" tabIndex={-1}>
            {children}
          </main>
        </div>
      </div>

      <AddItemPanel open={addItemOpen} onClose={() => setAddItemOpen(false)} />

      <dialog
        ref={dialogRef}
        className="dialog"
        aria-labelledby="session-title"
        onCancel={(event) => event.preventDefault()}
      >
        <form onSubmit={submitSignIn} className="stack">
          <h2 id="session-title">Please sign in again</h2>
          <p>Your session ended. Your unsaved entries are kept and your save continues after you sign in.</p>
          {signInError && (
            <p className="error-text" role="alert">
              {signInError}
            </p>
          )}
          <label className="field">
            <span className="label">Login</span>
            <input name="login" type="text" defaultValue={user.login} autoComplete="username" required />
          </label>
          <label className="field">
            <span className="label">Password</span>
            <input name="password" type="password" autoComplete="current-password" required autoFocus />
          </label>
          <div className="actions">
            <button type="submit" className="button primary" disabled={signingIn}>
              {signingIn ? "Signing in…" : "Sign in"}
            </button>
          </div>
        </form>
      </dialog>
    </ShellContext.Provider>
  );
}
