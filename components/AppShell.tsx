"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError, getConnection, onConnection, post, read, setSessionGate, type Connection } from "@/lib/client/api";
import { clearAllDrafts, hasDrafts } from "@/lib/client/drafts";
import type { Actor, ChangePage, HomeSummary, ItemRow, Kind, LabRef } from "@/lib/client/types";
import { hiddenHrefs } from "@/lib/domain/parts";
import { fridayOnOrAfter, todayIn } from "@/lib/domain/weeks";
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
  // The shell stays mounted from page to page, so settings saved since it first loaded (for example the parts shown in the menu)
  // are taken from each newly served page rather than kept from the first one.
  useEffect(() => setSummary((current) => ({ ...current, settings: initial.settings })), [initial.settings]);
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
    if (user.localWorkspace) {
      setSessionGate(null);
      return;
    }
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
  }, [user.localWorkspace]);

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
      setSignInError(error instanceof ApiError ? error.message : "AssetFlow did not answer. Your entries are kept. Try again.");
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
        // A minimised or hidden window does not ask; it asks again the moment it is shown.
        if (!stopped && !document.hidden) timer = setTimeout(poll, delay);
      }
    }
    const onFocus = () => void poll();
    const onVisible = () => {
      if (!document.hidden) void poll();
    };
    void poll();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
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
  // `short` is the name used on the tablet rail and the phone's bottom bar, where the full one does not fit.
  type NavEntry = { href: string; label: string; short?: string; icon: IconName; primary?: boolean };
  // With one lab, this week's inspection is one click away; with several, the Labs screen lists them.
  const oneLab = summary.labs.length === 1 ? summary.labs[0]! : null;
  const weekHref = oneLab ? `/labs/${oneLab.id}/week/${fridayOnOrAfter(todayIn())}` : null;
  // An account for tickets only is shown tickets only. The server refuses it everything else whatever is drawn here.
  const ticketsOnly = user.role === "requester";
  // In the order the work is done: set up the sites and their places, record what is there, keep it working,
  // move it, then the records. The owner asked for this order on 14 December 2026, and for the groups to read as
  // numbered steps so a new person sees where to start. `crumb` is the group's short name in the page header.
  const staffGroups: { heading?: string; crumb?: string; step?: number; entries: NavEntry[] }[] = [
    { entries: [{ href: "/", label: "Home", icon: "home", primary: true }] },
    {
      heading: "Set up where things are",
      crumb: "Sites and places",
      entries: [
        // "Site" is the name on screen for the top-level container the records call a lab; the address stays /labs.
        { href: "/labs", label: user.role === "technician" ? "My sites" : "Sites", icon: "building", primary: true },
        { href: "/places", label: "Places", icon: "pin" },
      ],
    },
    { heading: "Add your items", crumb: "Inventory", entries: [{ href: "/inventory", label: "Inventory", icon: "box", primary: true }] },
    {
      heading: "Keep them working",
      crumb: "Maintenance",
      entries: [
        { href: "/maintenance", label: "Needs maintenance", short: "Repairs", icon: "wrench" },
        ...(weekHref ? [{ href: weekHref, label: "Weekly inspection", icon: "clipboard" as const }] : []),
        { href: "/actions", label: "Issues and work orders", short: "Issues", icon: "warning", primary: true },
        { href: "/tickets", label: "Tickets", icon: "ticket" },
      ],
    },
    {
      heading: "Move and lend",
      crumb: "Movement",
      entries: [
        { href: "/transfers", label: "Transfers", icon: "move" },
        { href: "/checkouts", label: "Checkouts", icon: "people" },
        { href: "/purchases", label: "Procurement", short: "Buying", icon: "cart" },
      ],
    },
    {
      heading: "Records",
      entries: [
        { href: "/reports", label: "Reports", icon: "file" },
        { href: "/licences", label: "Licences", icon: "key" },
        // Background work (/jobs) is not in the menu (owner's request, 14 Dec 2026). It opens from where work is started:
        // the "Open it" link after a monthly export, and the Import page.
      ],
    },
  ];
  // Pairing a computer exists only where there are accounts to pair it with: never in the local workspace.
  const devicesEntry: NavEntry[] = user.localWorkspace ? [] : [{ href: "/devices", label: "Paired computers", icon: "monitor" }];
  const records = staffGroups[staffGroups.length - 1]!;
  // On this computer, the way to an organisation's team workspace, if one is linked or is to be.
  if (user.localWorkspace) records.entries.push({ href: "/team", label: "Team workspace", short: "Team", icon: "people" });
  if (devicesEntry.length) records.entries.push(...devicesEntry);
  // Parts the organisation does not use are left out of the menu (Settings). A requester's account is only ever shown its tickets.
  const hidden = hiddenHrefs(summary.settings.hiddenParts);
  // Steps are numbered after hiding, so the numbers never skip.
  const shownGroups = staffGroups
    .map((group) => ({ ...group, entries: group.entries.filter((entry) => !hidden.has(entry.href)) }))
    .filter((group) => group.entries.length > 0)
    .map((group, index) => (group.heading ? { ...group, step: index } : group));
  const navGroups = ticketsOnly ? [{ heading: "Workspace", entries: [{ href: "/tickets", label: "Tickets", icon: "ticket", primary: true } as NavEntry, ...devicesEntry] }] : shownGroups;
  const adminEntries: NavEntry[] =
    user.role === "administrator"
      ? [
          ...(!user.localWorkspace ? [{ href: "/users", label: "Users", icon: "people" as const }] : []),
          { href: "/checklists", label: "Checklists", icon: "check" },
          { href: "/reference", label: "Reference data", icon: "stack" },
          { href: "/custom-fields", label: "Custom fields", icon: "pencil" },
          { href: "/import", label: "Import a workbook", icon: "upload" },
          { href: "/settings", label: "Settings", icon: "gear" },
        ]
      : [];
  const nav = [...navGroups.flatMap((group) => group.entries), ...adminEntries];
  // Where the person is, for the header: the group and the screen, taken from the same list the sidebar draws.
  const here = (() => {
    if (pathname === "/notifications") return { group: "Records", page: "Notifications" };
    if (pathname === "/jobs") return { group: "Records", page: "Background work" };
    for (const group of navGroups) {
      const entry = group.entries.find((candidate) => isCurrentPath(candidate.href));
      if (entry) return { group: group.crumb ?? group.heading ?? "", page: pathname.startsWith("/inventory/") ? "Inventory › Asset" : entry.label };
    }
    const admin = adminEntries.find((candidate) => pathname.startsWith(candidate.href));
    return admin ? { group: "Configuration", page: admin.label } : null;
  })();
  function isCurrentPath(href: string) {
    const week = weekHref !== null && pathname.includes("/week/");
    return href === "/" ? pathname === "/" : href === weekHref ? week : href === "/labs" ? pathname.startsWith("/labs") && !week : pathname.startsWith(href);
  }
  const isCurrent = isCurrentPath;

  // ---- the administration screens fold away under one entry; the choice is remembered on this device ----
  const onAdminPage = adminEntries.some((entry) => pathname.startsWith(entry.href));
  const [adminOpen, setAdminOpen] = useState(false);
  useEffect(() => {
    try {
      setAdminOpen(window.localStorage.getItem("am-admin-nav") === "open");
    } catch {
      // storage unavailable: the group simply starts closed
    }
  }, []);
  const adminShown = adminOpen || onAdminPage;
  const toggleAdmin = () => {
    const next = !adminShown;
    setAdminOpen(next);
    try {
      window.localStorage.setItem("am-admin-nav", next ? "open" : "closed");
    } catch {
      // not remembered, nothing else is affected
    }
  };
  const navLink = (entry: NavEntry, inDrawer: boolean) => (
    <li key={entry.href} data-primary={(!inDrawer && entry.primary) || undefined}>
      <Link
        href={entry.href}
        className="nav-link"
        aria-current={isCurrent(entry.href) ? "page" : undefined}
        title={!inDrawer && collapsed ? entry.label : undefined}
        onClick={inDrawer ? () => drawerRef.current?.close() : undefined}
      >
        <Icon name={entry.icon} />
        <span data-short={inDrawer ? undefined : entry.short}>{entry.label}</span>
      </Link>
    </li>
  );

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
    if (ticketsOnly || !hidden.has("/tickets")) all.push({ label: "New ticket", icon: "ticket", run: () => router.push("/tickets?new=1") });
    if (user.role === "administrator") {
      all.push({ label: "Create a site", icon: "building", run: () => router.push("/labs?new=1") });
      if (!user.localWorkspace) all.push({ label: "Create a staff account", icon: "people", run: () => router.push("/users?new=1") });
    }
    for (const entry of nav) all.push({ label: `Go to ${entry.label}`, icon: entry.icon, run: () => router.push(entry.href) });
    for (const lab of ticketsOnly ? [] : summary.labs) {
      all.push({ label: `Inventory of ${lab.code} – ${lab.name}`, icon: "box", run: () => router.push(`/inventory?lab=${lab.id}`) });
    }
    const typed = query.trim();
    const matching = typed ? all.filter((command) => command.label.toLowerCase().includes(typed.toLowerCase())) : all;
    if (typed && !ticketsOnly) {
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
            <img className="brand-icon" src="/branding/assetflow-v1/app-icon-96.png" alt="" width={28} height={28} />
            <span className="nav-brand-name">AssetFlow</span>
            {/* At the top, beside the name: where a person looks for it, and always in view however long the menu is. */}
            <button type="button" className="button quiet nav-collapse" onClick={toggleCollapsed} aria-pressed={collapsed} aria-label={collapsed ? "Show the menu names" : "Fold the menu to icons"} title={collapsed ? "Show the menu names" : "Fold the menu to icons"}>
              <Icon name="panel" />
            </button>
          </div>
          <ul className="nav-list">
            {navGroups.map((group) => (
              <Fragment key={group.heading ?? "main"}>
                {group.heading && (
                  <li className="nav-heading" aria-hidden="true">
                    <span>
                      {"step" in group && group.step ? <b className="nav-step">{group.step}</b> : null}
                      {group.heading}
                    </span>
                  </li>
                )}
                {group.entries.map((entry) => navLink(entry, false))}
              </Fragment>
            ))}
            {adminEntries.length > 0 && (
              <>
                <li className="nav-admin">
                  <button type="button" className="nav-link" onClick={toggleAdmin} aria-expanded={adminShown} title={collapsed ? "Configuration" : undefined}>
                    <Icon name="sliders" />
                    <span data-short="Setup">Configuration</span>
                    <Icon name={adminShown ? "down" : "chevron"} size={16} />
                  </button>
                </li>
                {adminShown && adminEntries.map((entry) => navLink(entry, false))}
              </>
            )}
            <li className="nav-more">
              <button type="button" className="nav-link" onClick={openDrawer} aria-haspopup="dialog" data-testid="nav-menu">
                <Icon name="stack" />
                <span>Menu</span>
              </button>
            </li>
          </ul>
          {/* Who is signed in, and Sign out. On this computer's own workspace nobody signs in, so there is nothing to show. */}
          {!user.localWorkspace && (
            <div className="nav-user">
              <span className="nav-user-name">{user.name}</span>
              <span className="nav-user-role">{user.role}</span>
              <button type="button" className="button quiet" onClick={signOut}>
                Sign out
              </button>
            </div>
          )}
        </nav>
        <dialog className="drawer" ref={drawerRef} aria-label="Menu" data-testid="drawer" onClick={(event) => event.target === event.currentTarget && drawerRef.current?.close()}>
          <div className="drawer-body">
            <div className="section-head">
              <strong className="auth-brand"><img className="brand-icon" src="/branding/assetflow-v1/app-icon-96.png" alt="" width={28} height={28} /> AssetFlow</strong>
              <button type="button" className="button quiet" onClick={() => drawerRef.current?.close()}>
                Close
              </button>
            </div>
            <ul className="nav-list">
              {[...navGroups, ...(adminEntries.length > 0 ? [{ heading: "Configuration", entries: adminEntries }] : [])].map((group) => (
                <Fragment key={group.heading ?? "main"}>
                  {group.heading && (
                    <li className="nav-heading" aria-hidden="true">
                      <span>
                        {"step" in group && group.step ? <b className="nav-step">{group.step}</b> : null}
                        {group.heading}
                      </span>
                    </li>
                  )}
                  {group.entries.map((entry) => navLink(entry, true))}
                </Fragment>
              ))}
            </ul>
            {!user.localWorkspace && (
              <div className="drawer-user">
                <span className="nav-user-name">{user.name}</span>
                <span className="nav-user-role">{user.role}</span>
                <button type="button" className="button" onClick={signOut}>
                  Sign out
                </button>
              </div>
            )}
          </div>
        </dialog>
        <div className="shell-main">
          <div className="topbar">
            {here && (
              <p className="topbar-context" data-testid="page-context">
                {here.group && <span className="topbar-group">{here.group} /</span>}
                <span className="topbar-page">{here.page}</span>
              </p>
            )}
            {/* Opens the same list as Ctrl+K or /: it jumps to a screen or runs a command, and hands a typed word to the inventory search. */}
            <button type="button" className="palette-trigger" onClick={openPalette} aria-keyshortcuts="Control+K /" title="Jump to a screen, run a command, or search the inventory (Ctrl+K or /)">
              <Icon name="search" size={16} />
              <span>{ticketsOnly ? "Jump to a screen or run a command" : "Jump to a screen or search inventory"}</span>
              <span className="keys" aria-hidden="true">
                <kbd>Ctrl+K</kbd>
                <kbd>/</kbd>
              </span>
            </button>
            <span className="status-note" aria-live="polite">
              {pollFailed && (
                <span data-testid="poll-status">
                  <Icon name="clock" size={16} />
                  {connection.lastOkAt ? `Showing data from ${timeOf(connection.lastOkAt)}. Updating…` : "Updating…"}
                </span>
              )}
            </span>
            <Link className="button quiet icon-button bell" href="/notifications" aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"} data-testid="bell">
              <Icon name="bell" />
              {unread > 0 && <span className="bell-count">{unread}</span>}
            </Link>
            {/* The one way to add an item, on every screen. It is the page's main action only where nothing else is. */}
            {!ticketsOnly && <button
              type="button"
              className="button"
              onClick={() => setAddItemOpen(true)}
              data-open-add-item=""
              disabled={!summary.canAddItems}
              aria-describedby={summary.canAddItems ? undefined : "add-item-why"}
            >
              <Icon name="plus" /> Add item
            </button>}
          </div>
          <main id="main" tabIndex={-1}>
            {children}
          </main>
        </div>
      </div>

      {!ticketsOnly && <AddItemPanel open={addItemOpen} onClose={() => setAddItemOpen(false)} />}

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
            placeholder="Type a screen or command, or a name or tag to search the inventory"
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
          <p className="palette-foot" aria-hidden="true">
            <span>
              <kbd>↑</kbd>
              <kbd>↓</kbd> move
            </span>
            <span>
              <kbd>Enter</kbd> open
            </span>
            <span>
              <kbd>Esc</kbd> close
            </span>
            <span>
              <kbd>Ctrl+K</kbd> or <kbd>/</kbd> opens this list
            </span>
          </p>
        </form>
      </dialog>

      {!user.localWorkspace && <dialog ref={dialogRef} className="dialog" aria-labelledby="session-title" onCancel={(event) => event.preventDefault()}>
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
      </dialog>}
    </ShellContext.Provider>
  );
}
