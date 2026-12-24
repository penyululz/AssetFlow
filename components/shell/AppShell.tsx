"use client";
import { WorkspaceHelp } from "./WorkspaceNav";
import { destinations, pageMatches, type HostedPage } from "@/lib/domain/hosted-path";

import { setTimeZone } from "@/lib/domain/zone";
import Link from "next/link";
import {backupPage} from "../backup/BackupFrame";
import {LocalPreferences,localSettings} from "./LocalPreferences";
import {FlowBrand,FlowRow,Glyph,type GlyphName} from "../ui/FlowUI";
import { usePathname, useRouter,useSearchParams } from "next/navigation";
import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getConnection, onConnection, read, type Connection } from "@/lib/client/api";
import { hasDrafts } from "@/lib/client/drafts";
import type { Actor, ChangePage, HomeSummary, ItemRow, Kind, LabRef } from "@/lib/client/types";
import { hiddenHrefs } from "@/lib/domain/parts";

import dynamic from "next/dynamic";
import { Icon, type IconName } from "../ui/Icon";

const AddItemPanel = dynamic(() => import("../assets/AddItemPanel").then(module => module.AddItemPanel), {
  loading: () => <div className="toast" role="status">Opening item form…</div>,
});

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
type Management = Pick<Shell,"user"|"toast"|"addLab"|"removeLab"> & {
  hosted?:boolean;
  onChanges?:Shell["onChanges"];
  summary:{labs:LabRef[];canAddItems:boolean;settings?:{defaultCurrency:string;licenceWarningDays:number}};
};
export const ManagementContext = createContext<Management|null>(null);
export function useManagement():Management {
  const local=useContext(ShellContext);
  const managed=useContext(ManagementContext);
  const value=managed ?? local;
  if(!value) throw new Error("Missing form context.");
  return value;
}
export function SharedForms({lab,name,write,children}:{lab:LabRef;name:string;write:boolean;children:ReactNode}){
  const [notice,toast]=useState<Toast>();
  const context=useMemo(()=>({user:{id:"site-"+lab.id,name},hosted:true,summary:{labs:[lab],canAddItems:write},
    addLab:()=>{},removeLab:()=>{},toast}),[lab,name,write]);
  return <ManagementContext.Provider value={context}>
    {notice && <p role="status">{notice.message}</p>}
    <div className="ws-management">{children}</div>
  </ManagementContext.Provider>;
}
export function useFormChanges(load:()=>void){
  const {onChanges}=useManagement();
  useEffect(()=>{
    if(onChanges) return onChanges(()=>load());
    const refresh=()=>load();
    window.addEventListener("workspace-changes",refresh);
    return ()=>window.removeEventListener("workspace-changes",refresh);
  },[onChanges,load]);
}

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
  // Dates on every screen are shown, and weeks counted, in the organisation's time zone (Settings).
  setTimeZone(summary.settings.timeZone);
  // The shell stays mounted from page to page, so settings saved since it first loaded (for example the parts shown in the menu)
  // are taken from each newly served page rather than kept from the first one.
  useEffect(() => setSummary((current) => ({ ...current, settings: initial.settings })), [initial.settings]);
  const user = summary.user;
  const pathname = usePathname();
  const router = useRouter();
  // Load on first use and retain the panel after close so a kept draft can be reopened.
  const [addItemOpen, setAddItemOpen] = useState<boolean | null>(null);
  const [connection, setConnection] = useState<Connection>(getConnection());
  const [pollFailed, setPollFailed] = useState(false);
  const [toast, setToast] = useState<(Toast & { key: number }) | null>(null);
  const itemListeners = useRef(new Set<ItemListener>());
  const changeListeners = useRef(new Set<ChangeListener>());

  // ---- change poll: serialised, backs off, and only ever updates the status note ----
  useEffect(() => onConnection(setConnection), []);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let cursor: number | null = null;
    let delay = POLL_MS;

    async function poll() {
      if (running || stopped || document.hidden) return;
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
      if (document.hidden) clearTimeout(timer);
      else void poll();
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

  type NavEntry={href:string; label:string; detail:string; icon:GlyphName & IconName};
  const hidden=hiddenHrefs(summary.settings.hiddenParts);
  const groups:{heading:string;entries:NavEntry[]}[]=[
    {heading:"Daily work",entries:[
      {href:"/",label:"Home",detail:"What needs doing today",icon:"home"},
      {href:"/inventory",label:"Assets",detail:"Everything you own, and where it is",icon:"box"},
      {href:"/labs?view=inspections",label:"Inspections",detail:"Weekly checks of each site",icon:"clipboard"},
      {href:"/maintenance",label:"Maintenance",detail:"Items that need repair or checking",icon:"wrench"},
      {href:"/checkouts",label:"Loans",detail:"Who has borrowed what",icon:"handout"},
      {href:"/reports",label:"Reports",detail:"Weekly and monthly reports",icon:"file"},
    ]},
    {heading:"Manage",entries:[
      {href:"/labs?view=sites",label:"Sites & people",detail:"Locations and who looks after them",icon:"pin"},
      {href:"/inventory?view=stock",label:"Stock",detail:"Supplies you use up, such as paper",icon:"stack"},
      {href:"/transfers",label:"Transfers",detail:"Items moving between sites",icon:"move"},
      {href:"/purchases",label:"Purchases",detail:"Requests to buy, and deliveries",icon:"cart"},
      {href:"/licences",label:"Licences",detail:"Software licences and end dates",icon:"key"}
    ]}
  ];
  const navGroups=groups.map(g=>({...g,entries:g.entries.filter(e=>!hidden.has(e.href))}));
  const adminEntries:NavEntry[]=[
    {href:"/places",label:"Rooms and storage",detail:"Rooms, stores and cabinets in a site",icon:"pin"},
    {href:"/people",label:"People in charge",detail:"Names you can put against an asset",icon:"people"},
    {href:"/audits",label:"Asset audits",detail:"Count what is really in each room",icon:"clipboard"},
    {href:"/actions",label:"Issues and work orders",detail:"Problems found, and the work to fix them",icon:"warning"},
    {href:"/checklists",label:"Checklists",detail:"Questions asked in an inspection",icon:"list"},
    {href:"/reference",label:"Reference data",detail:"The choices offered in lists",icon:"sliders"},
    {href:"/custom-fields",label:"Custom fields",detail:"Extra details to record on assets",icon:"pencil"},
    {href:"/import",label:"Import a list or workbook",detail:"Bring in records from Excel or a .csv file",icon:"upload"},
    {href:localSettings,label:"Settings",detail:"This PC, backups and preferences",icon:"gear"},
  ];
  const nav=[...navGroups.flatMap(g=>g.entries),...adminEntries];
  const currentQuery=useSearchParams();
  const preferencesPage=pathname==="/settings"&&currentQuery.get("view")==="local";
  const current=pathname==="/settings"?localSettings:pathname.includes("/week/")?"/labs?view=inspections":
    pathname==="/inventory"&&currentQuery.get("view")==="stock"?"/inventory?view=stock":
    pathname==="/labs"&&["inspections","review","checklist"].includes(currentQuery.get("view")??"")?"/labs?view=inspections":
    pathname==="/labs"?"/labs?view=sites":pathname.startsWith("/inventory/")?"/inventory":pathname;
  const navLink=({href,label,detail,icon}:Omit<NavEntry,'icon'|'detail'>&{icon:GlyphName;detail?:string})=><Link key={href} href={href} prefetch={false}
    onClick={()=>drawerRef.current?.close()} aria-label={label} title={detail?label+": "+detail:label} aria-current={current===href?"page":undefined}>
    <Glyph name={icon}/><span>{label}</span></Link>;
  const help=useRef<HTMLDialogElement>(null);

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

  const drawerRef=useRef<HTMLDialogElement>(null);
  const openDrawer=()=>drawerRef.current?.showModal();
  useEffect(()=>{drawerRef.current?.close();help.current?.close();},[pathname,currentQuery]);

  // ---- command palette (Ctrl+K or /) ----
  const paletteRef = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const commands = useMemo(() => {
    const all: { label: string; hint?: string; page?: string; icon: IconName; run: () => void }[] = [];
    if (summary.canAddItems) all.push({ label: "Add asset", icon: "plus", run: () => setAddItemOpen(true) });
    all.push({ label: "Create a site", icon: "building", run: () => router.push("/labs?new=1") });
    for (const entry of nav) all.push({ label: `Go to ${entry.label}`, page: entry.href.slice(1).split("?")[0], icon: entry.icon, run: () => router.push(entry.href) });
    for (const lab of summary.labs) {
      all.push({ label: `Assets of ${lab.code} – ${lab.name}`, icon: "box", run: () => router.push(`/inventory?lab=${lab.id}`) });
    }
    const typed = query.trim();
    const matching = typed ? all.filter((command) => command.label.toLowerCase().includes(typed.toLowerCase()) || (command.page && command.page in destinations && pageMatches(command.page as HostedPage, typed))) : all;
    if (typed) {
      if (!hidden.has("/checkouts")) matching.unshift({ label: `Find “${typed}” in loans`, hint: "who has it, what it is or CO number", icon: "handout", run: () => router.push(`/checkouts?q=${encodeURIComponent(typed)}`) });
      matching.unshift({ label: `Find “${typed}” in assets`, hint: "name, tag, serial, model, IP or AnyDesk", icon: "search", run: () => router.push(`/inventory?q=${encodeURIComponent(typed)}`) });
    }
    return matching.slice(0, 9);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, summary]);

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

  if(pathname==="/settings"&&backupPage(currentQuery.get("backups"))){
    return <ShellContext.Provider value={shell}>{children}</ShellContext.Provider>;
  }
  return (
    <ShellContext.Provider value={shell}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div className={"shell af-local"+(collapsed?" ws-compact":"")} data-collapsed={collapsed || undefined}>
        <nav className="af-rail" aria-label="Main">
          <div className="af-product">
            {collapsed?<FlowBrand/>:<Link href="/"><FlowBrand/></Link>}
            <button type="button" aria-label={collapsed?"Show the menu names":"Fold the menu to icons"} aria-expanded={!collapsed} onClick={toggleCollapsed}><Glyph name="panel"/></button>
          </div>
          <div className="af-scroll">
            {navGroups.map(g=><Fragment key={g.heading}><div className="af-group">{g.heading}</div>{g.entries.map(navLink)}</Fragment>)}
            <div className="af-spacer"/>
            <button type="button" aria-label="All tools" title="All tools: every screen, with a short explanation" onClick={openDrawer}><Glyph name="list"/><span>All tools</span></button>
            {navLink(adminEntries[adminEntries.length-1]!)}
            <button type="button" aria-label="Help centre" title="Help centre" onClick={()=>help.current?.showModal()}><Glyph name="info"/><span>Help centre</span></button>
          </div>
          <Link href={localSettings} className="af-person" title="Local workspace"><b>LW</b><span><strong>Local workspace</strong><small>On this PC</small></span></Link>
        </nav>
        <nav className="af-mobile" aria-label="Mobile workspace">
          {navLink({href:"/",icon:"home22",label:"Home"})}
          {navLink({href:"/inventory",icon:"box22",label:"Assets"})}
          {navLink({href:"/inventory?scan=1",icon:"scan22",label:"Scan"})}
          {navLink({href:"/maintenance",icon:"clipboard22",label:"Repairs"})}
          <button type="button" onClick={openDrawer} data-testid="nav-menu"><Glyph name="menu22"/>Menu</button>
        </nav>
        <dialog className="af-directory" ref={drawerRef} aria-label="Menu" data-testid="drawer">
          <div className="af-panel-title"><h2>All tools</h2><button type="button" className="button" onClick={()=>drawerRef.current?.close()}>Close</button></div>
          {[...navGroups,{heading:"Setup and records",entries:adminEntries}].map(g=><Fragment key={g.heading}><h3 className="af-group">{g.heading}</h3>
            <div className="af-index-links">{g.entries.map(({href,label,detail,icon})=>
              <Link key={href} className="af-row" href={href} prefetch={false} onClick={()=>drawerRef.current?.close()} aria-current={current===href?"page":undefined}>
                <Glyph name={icon}/><span className="af-copy"><strong>{label}</strong><small>{detail}</small></span></Link>)}</div></Fragment>)}
          <button type="button" className="button" onClick={()=>{drawerRef.current?.close();help.current?.showModal();}}>Help centre</button>
        </dialog>
        <dialog className="af-directory" ref={help} aria-label="Help centre">
          <div className="af-panel-title"><h2>Help centre</h2><button type="button" className="button" onClick={()=>help.current?.close()}>Close</button></div>
          <FlowRow href="/labs" icon="pin" title="Set up a site" detail="Add a location for equipment and inspections"/>
          <FlowRow href="/inventory?scan=1" icon="scan" title="Find an asset" detail="Scan a label or type a tag"/>
          <FlowRow href="/import" icon="upload" title="Import a list or workbook" detail="Review the records before saving"/>
          <FlowRow href="/settings?backups=history#settings-google" icon="archive" title="Backup history" detail="Check recent copies and schedules"/>
        </dialog>
        <div className="shell-main">
          <header className="af-bar">
            <FlowBrand/>
            <button type="button" className="af-local-search" onClick={openPalette} aria-keyshortcuts="Control+K /" title="Search records and screens">
              <Glyph name="search"/><span>Search assets or screens</span><kbd>Ctrl K</kbd>
            </button>
            <span className="status-note" aria-live="polite">{pollFailed&&<span data-testid="poll-status">{connection.lastOkAt?"Showing data from "+timeOf(connection.lastOkAt)+". Updating…":"Updating…"}</span>}</span>
            <Link href="/notifications" aria-label={unread?"Notifications, "+unread+" unread":"Notifications"} className="bell" data-testid="bell">
              <Glyph name="bell22"/>{unread>0&&<span className="bell-count">{unread}</span>}
            </Link>
            <Link href="/inventory?scan=1" className="af-outline"><Glyph name="scan18"/>Scan asset</Link>
            {!preferencesPage&&(pathname!=="/"||summary.labs.length>0)&&<button type="button" className="af-primary" onClick={()=>setAddItemOpen(true)} aria-label="Add asset" data-open-add-item=""><Glyph name="plus18"/><span>Add asset</span></button>}
          </header>

          <main id="main" tabIndex={-1}>
            {preferencesPage?<LocalPreferences summary={summary}/>:<WorkspaceHelp.Provider value={()=>help.current?.showModal()}>{children}</WorkspaceHelp.Provider>}
          </main>
        </div>
      </div>

      {addItemOpen !== null && <AddItemPanel open={addItemOpen} onClose={() => setAddItemOpen(false)} />}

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
            placeholder="Type a screen or command, or a name or tag to search the assets"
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

    </ShellContext.Provider>
  );
}
