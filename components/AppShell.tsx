"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError, getConnection, onConnection, post, read, setSessionGate, type Connection } from "@/lib/client/api";
import { clearAllDrafts, hasDrafts } from "@/lib/client/drafts";
import type { Actor, ChangePage, HomeSummary, ItemRow, Kind, LabRef } from "@/lib/client/types";
import { AddItemPanel } from "./AddItemPanel";
import { Icon, type IconName } from "./Icon";

type ChangeListener = (page: ChangePage) => void;
type ItemListener = (item: ItemRow) => void;
export type Toast = { message: string; actionLabel?: string; onAction?: () => void };

type Shell = {
  user: Actor;
  /** Labs, permissions and defaults, delivered with the page so no later read is needed before saving. */
  summary: HomeSummary;
  addLab: (lab: LabRef) => void;
  removeLab: (labId: string) => void;
  rememberLastUsed: (lastUsed: { labId: string; kind: Kind }) => void;
  openAddItem: () => void;
  /** Called by whoever saved or changed an item, so every open list shows it at once. */
  announceItem: (item: ItemRow) => void;
  onItemSaved: (listener: ItemListener) => () => void;
  onChanges: (listener: ChangeListener) => () => void;
  /** A short message at the bottom of the screen, optionally with one action such as Undo. */
  toast: (toast: Toast) => void;
};

const ShellContext = createContext<Shell | null>(null);
export function useShell(): Shell {
  const shell = useContext(ShellContext);
  if (!shell) throw new Error("useShell must be used inside AppShell");
  return shell;
}

const POLL_MS = 10_000;
const POLL_MAX_MS = 60_000;
const TOAST_MS = 10_000;

const timeOf = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function AppShell({ summary: initial, children }: { summary: HomeSummary; children: ReactNode }) {
  const [summary, setSummary] = useState(initial);
  const user = summary.user;
  const pathname = usePathname();
  const router = useRouter();
  const [addItemOpen, setAddItemOpen] = useState(false);
  const [connection, setConnection] = useState<Connection>(getConnection());
  const [pollFailed, setPollFailed] = useState(false);
  const [toast, setToast] = useState<(Toast & { key: number }) | null>(null);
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
            paletteRef.current?.close();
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
      setSignInError(error instanceof ApiError ? error.message : "Can't reach the Asset Management host. Your entries are kept. Try again.");
    } finally {
      setSigningIn(false);
    }
  }

  // ---- change poll: serialised, backs off, and only ever updates the status note ----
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

  // ---- toast: goes away by itself after ten seconds ----
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);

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
      addLab: (lab) =>
        setSummary((current) => ({ ...current, labs: [...current.labs.filter((entry) => entry.id !== lab.id), { id: lab.id, code: lab.code, name: lab.name }] })),
      removeLab: (labId) => setSummary((current) => ({ ...current, labs: current.labs.filter((entry) => entry.id !== labId) })),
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
      toast: (next) => setToast({ ...next, key: Date.now() }),
    }),
    [user, summary],
  );

  // `primary` destinations are the ones kept on the phone's bottom bar; everything is in the menu.
  const nav: { href: string; label: string; icon: IconName; primary?: boolean }[] = [
    { href: "/", label: "Home", icon: "home", primary: true },
    { href: "/inventory", label: "Inventory", icon: "box", primary: true },
    { href: "/actions", label: "Actions", icon: "wrench", primary: true },
    { href: "/reports", label: "Reports", icon: "check" },
    { href: "/transfers", label: "Transfers", icon: "move" },
    { href: "/checkouts", label: "Checkouts", icon: "people" },
    { href: "/licences", label: "Licences", icon: "stack" },
    { href: "/purchases", label: "Procurement", icon: "box" },
    { href: "/labs", label: user.role === "technician" ? "My Labs" : "Labs", icon: "flask", primary: true },
    { href: "/places", label: "Places", icon: "home" },
    { href: "/jobs", label: "Background work", icon: "clock" },
    ...(user.role === "administrator"
      ? [
          { href: "/users", label: "Users", icon: "people" as const },
          { href: "/checklists", label: "Checklists", icon: "check" as const },
          { href: "/reference", label: "Reference data", icon: "stack" as const },
          { href: "/custom-fields", label: "Custom fields", icon: "stack" as const },
          { href: "/import", label: "Import a workbook", icon: "archive" as const },
          { href: "/settings", label: "Settings", icon: "wrench" as const },
        ]
      : []),
  ];
  const isCurrent = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));

  // ---- the sidebar can be folded to icons on a wide screen; the choice is remembered on this device ----
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem("am-sidebar") === "collapsed");
    } catch {
      // storage unavailable: the sidebar simply starts open
    }
  }, []);
  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    try {
      window.localStorage.setItem("am-sidebar", next ? "collapsed" : "open");
    } catch {
      // not remembered, nothing else is affected
    }
  };

  // ---- on a phone, everything that does not fit on the bottom bar is in a menu ----
  const drawerRef = useRef<HTMLDialogElement>(null);
  const openDrawer = () => {
    const drawer = drawerRef.current;
    // Only on a phone-width screen, where the menu is actually drawn, and never twice.
    if (drawer && !drawer.open && window.matchMedia("(max-width: 600px)").matches) drawer.showModal();
  };
  // The menu is only drawn on a phone-width screen. If the screen becomes wider while it is open (the phone is
  // turned, the window is resized), it is closed: an open modal that is not drawn would leave the page unusable.
  useEffect(() => {
    const phone = window.matchMedia("(max-width: 600px)");
    const closeOutsidePhone = () => {
      if (!phone.matches && drawerRef.current?.open) drawerRef.current.close();
    };
    closeOutsidePhone();
    phone.addEventListener("change", closeOutsidePhone);
    return () => phone.removeEventListener("change", closeOutsidePhone);
  }, []);
  // Going to another page closes the menu.
  useEffect(() => drawerRef.current?.close(), [pathname]);

  // ---- command palette (Ctrl+K or /) ----
  const paletteRef = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const commands = useMemo(() => {
    const all: { label: string; hint?: string; icon: IconName; run: () => void }[] = [];
    if (summary.canAddItems) all.push({ label: "Add item", icon: "plus", run: () => setAddItemOpen(true) });
    for (const entry of nav) all.push({ label: `Go to ${entry.label}`, icon: entry.icon, run: () => router.push(entry.href) });
    for (const lab of summary.labs) {
      all.push({ label: `Inventory of ${lab.code} – ${lab.name}`, icon: "box", run: () => router.push(`/inventory?lab=${lab.id}`) });
    }
    const typed = query.trim();
    const matching = typed ? all.filter((command) => command.label.toLowerCase().includes(typed.toLowerCase())) : all;
    if (typed) {
      matching.unshift({ label: `Find “${typed}” in inventory`, hint: "name, tag, serial, model, IP or AnyDesk", icon: "search", run: () => router.push(`/inventory?q=${encodeURIComponent(typed)}`) });
    }
    return matching.slice(0, 9);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, summary, user.role]);

  const openPalette = useCallback(() => {
    setQuery("");
    setActive(0);
    if (paletteRef.current && !paletteRef.current.open) paletteRef.current.showModal();
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
      if ((event.key.toLowerCase() === "k" && (event.ctrlKey || event.metaKey)) || (event.key === "/" && !typing)) {
        event.preventDefault();
        openPalette();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openPalette]);
  // ---- unread notifications: read when the page opens, when something changes and when the window is looked at again ----
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    const check = () =>
      read<{ unread: number }>("/api/attention", { timeoutMs: 10_000, background: true })
        .then((result) => setUnread(result.unread))
        .catch(() => undefined);
    void check();
    const stop = (changeListeners.current.add(check), () => void changeListeners.current.delete(check));
    window.addEventListener("focus", check);
    return () => {
      stop();
      window.removeEventListener("focus", check);
    };
  }, []);

  // ---- top bar: tag lookup and the Create menu ----
  const [lookup, setLookup] = useState("");
  const menuRef = useRef<HTMLDetailsElement>(null);
  const createMenu: { label: string; icon: IconName; run: () => void }[] = [
    ...(summary.canAddItems ? [{ label: "Item", icon: "box" as const, run: () => setAddItemOpen(true) }] : []),
    ...(user.role === "administrator"
      ? [
          { label: "Lab", icon: "flask" as const, run: () => router.push("/labs?new=1") },
          { label: "Staff account", icon: "people" as const, run: () => router.push("/users?new=1") },
        ]
      : []),
  ];
  useEffect(() => {
    const close = (event: MouseEvent | KeyboardEvent) => {
      const menu = menuRef.current;
      if (!menu?.open) return;
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !menu.contains(event.target as Node)) menu.open = false;
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", close);
    };
  }, []);

  const runCommand = (index: number) => {
    const command = commands[index];
    if (!command) return;
    paletteRef.current?.close();
    command.run();
  };

  return (
    <ShellContext.Provider value={shell}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div className="shell" data-collapsed={collapsed || undefined}>
        <nav className="nav" aria-label="Main">
          <div className="nav-brand">
            <span className="tag" aria-hidden="true">
              AM
            </span>
            <span className="nav-brand-name">Asset Management</span>
          </div>
          <ul className="nav-list">
            {nav.map((entry) => (
              <li key={entry.href} data-primary={entry.primary || undefined}>
                <Link href={entry.href} className="nav-link" aria-current={isCurrent(entry.href) ? "page" : undefined} title={collapsed ? entry.label : undefined}>
                  <Icon name={entry.icon} />
                  <span>{entry.label}</span>
                </Link>
              </li>
            ))}
            <li className="nav-more">
              <button type="button" className="nav-link" onClick={openDrawer} aria-haspopup="dialog" data-testid="nav-menu">
                <Icon name="stack" />
                <span>Menu</span>
              </button>
            </li>
          </ul>
          <button type="button" className="button quiet nav-collapse" onClick={toggleCollapsed} aria-pressed={collapsed} aria-label={collapsed ? "Show the menu names" : "Fold the menu to icons"}>
            <Icon name={collapsed ? "move" : "back"} size={16} /> <span>{collapsed ? "" : "Fold menu"}</span>
          </button>
          <div className="nav-user">
            <span className="nav-user-name">{user.name}</span>
            <span className="nav-user-role">{user.role}</span>
            <button type="button" className="button quiet" onClick={signOut}>
              Sign out
            </button>
          </div>
        </nav>
        <dialog className="drawer" ref={drawerRef} aria-label="Menu" data-testid="drawer" onClick={(event) => event.target === event.currentTarget && drawerRef.current?.close()}>
          <div className="drawer-body">
            <div className="section-head">
              <strong>Asset Management</strong>
              <button type="button" className="button quiet" onClick={() => drawerRef.current?.close()}>
                Close
              </button>
            </div>
            <ul className="nav-list">
              {nav.map((entry) => (
                <li key={entry.href}>
                  <Link href={entry.href} className="nav-link" aria-current={isCurrent(entry.href) ? "page" : undefined} onClick={() => drawerRef.current?.close()}>
                    <Icon name={entry.icon} />
                    <span>{entry.label}</span>
                  </Link>
                </li>
              ))}
            </ul>
            <div className="drawer-user">
              <span className="nav-user-name">{user.name}</span>
              <span className="nav-user-role">{user.role}</span>
              <button type="button" className="button" onClick={signOut}>
                Sign out
              </button>
            </div>
          </div>
        </dialog>
        <div className="shell-main">
          <div className="topbar">
            <form
              className="lookup"
              role="search"
              onSubmit={(event) => {
                event.preventDefault();
                if (lookup.trim()) router.push(`/inventory?q=${encodeURIComponent(lookup.trim())}`);
              }}
            >
              <label className="visually-hidden" htmlFor="lookup">
                Look up by tag or name
              </label>
              <input id="lookup" type="search" value={lookup} onChange={(event) => setLookup(event.target.value)} placeholder="Look up by tag or name" autoComplete="off" />
              <button type="submit" className="button" aria-label="Search inventory">
                <Icon name="search" />
              </button>
            </form>
            <Link className="button quiet bell" href="/notifications" aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"} data-testid="bell">
              <Icon name="info" /> <span className="bell-text">Notifications</span>
              {unread > 0 && <span className="bell-count">{unread}</span>}
            </Link>
            <button type="button" className="button quiet jump" onClick={openPalette} aria-keyshortcuts="Control+K">
              Jump to <kbd aria-hidden="true">Ctrl K</kbd>
            </button>
            {createMenu.length > 0 && (
              <details className="menu" ref={menuRef}>
                <summary className="button primary">
                  <Icon name="plus" /> Create
                </summary>
                <ul>
                  {createMenu.map((entry) => (
                    <li key={entry.label}>
                      <button
                        type="button"
                        onClick={() => {
                          if (menuRef.current) menuRef.current.open = false;
                          entry.run();
                        }}
                      >
                        <Icon name={entry.icon} /> {entry.label}
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            )}

            <span className="status-note" aria-live="polite">
              {pollFailed && (
                <span data-testid="poll-status">
                  <Icon name="clock" size={16} />
                  {connection.lastOkAt ? `Showing data from ${timeOf(connection.lastOkAt)}. Updating…` : "Updating…"}
                </span>
              )}
            </span>
          </div>
          <main id="main" tabIndex={-1}>
            {children}
          </main>
        </div>
      </div>

      <AddItemPanel open={addItemOpen} onClose={() => setAddItemOpen(false)} />

      {toast && (
        <div className="toast" role="status" key={toast.key} data-testid="toast">
          <span>{toast.message}</span>
          {toast.actionLabel && (
            <button
              type="button"
              className="button quiet"
              onClick={() => {
                toast.onAction?.();
                setToast(null);
              }}
            >
              {toast.actionLabel}
            </button>
          )}
          <button type="button" className="button quiet icon-button" onClick={() => setToast(null)} aria-label="Dismiss message">
            <Icon name="close" size={16} />
          </button>
        </div>
      )}

      <dialog ref={paletteRef} className="dialog palette" aria-label="Find or jump">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            runCommand(active);
          }}
        >
          <label className="visually-hidden" htmlFor="palette-input">
            Find an item or jump to a screen
          </label>
          <input
            id="palette-input"
            type="search"
            value={query}
            placeholder="Type a name, tag or screen"
            autoComplete="off"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={commands[active] ? `palette-${active}` : undefined}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActive((index) => Math.min(index + 1, commands.length - 1));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActive((index) => Math.max(index - 1, 0));
              }
            }}
          />
          <ul id="palette-list" role="listbox" aria-label="Results">
            {commands.map((command, index) => (
              <li key={command.label} id={`palette-${index}`} role="option" aria-selected={index === active} onMouseEnter={() => setActive(index)} onClick={() => runCommand(index)}>
                <Icon name={command.icon} />
                <span>{command.label}</span>
                {command.hint && <span className="muted">{command.hint}</span>}
              </li>
            ))}
          </ul>
          <button type="submit" className="visually-hidden">
            Go
          </button>
        </form>
      </dialog>

      <dialog ref={dialogRef} className="dialog" aria-labelledby="session-title" onCancel={(event) => event.preventDefault()}>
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
