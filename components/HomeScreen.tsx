"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { formatDateTime } from "@/lib/client/format";
import type { ItemRow } from "@/lib/client/types";
import { fridayOnOrAfter, todayIn } from "@/lib/domain/weeks";
import { useShell } from "./AppShell";
import { Icon, type IconName } from "./Icon";
import { timeZone } from "@/lib/domain/zone";
import { AttentionList } from "./NotificationsScreen";

/** Friday that ends the current reporting week, in the reporting time zone. */
function weekEnding(): string {
  const now = new Date(new Date().toLocaleString("en-US", { timeZone: timeZone() }));
  now.setDate(now.getDate() + ((5 - now.getDay() + 7) % 7));
  const month = now.toLocaleString("en-GB", { month: "short" });
  return `Fri ${String(now.getDate()).padStart(2, "0")}-${month}-${now.getFullYear()}`;
}

export const ACTIVITY_LABEL: Record<string, string> = {
  "item.create": "Added",
  "item.update": "Edited",
  "item.archive": "Archived",
  "item.restore": "Restored",
  "item.delete": "Deleted",
  "item.retire": "Lifecycle changed",
  "stock.dispose": "Stock disposed of",
  "stock.transfer_out": "Stock sent",
  "stock.transfer_in": "Stock received",
  "item.transfer": "Moved in",
  "item.transferOut": "Moved out",
  "item.batchCreate": "Added several",
  "stock.receive": "Stock received",
  "stock.use": "Stock used",
  "stock.adjust": "Count corrected",
  "lab.create": "Site created",
  "lab.update": "Site edited",
  "lab.archive": "Site archived",
  "lab.restore": "Site restored",
  "lab.delete": "Site deleted",
};

/** Where this week's inspection of a site stands, in the words and the next step the person needs. */
const WEEK_STATE = {
  none: { label: "Not started", tone: "muted", verb: "Start", primary: true },
  draft: { label: "In progress", tone: "info", verb: "Continue", primary: true },
  returned: { label: "Returned for changes", tone: "warn", verb: "Continue", primary: true },
  submitted: { label: "Submitted, waiting for review", tone: "good", verb: "View", primary: false },
  approved: { label: "Approved", tone: "good", verb: "View", primary: false },
} as const;

export function HomeScreen() {
  const shell = useShell();
  const { user, summary } = shell;
  const [recent, setRecent] = useState<ItemRow[]>(summary.recentItems);
  const [week, setWeek] = useState("");

  useEffect(() => setWeek(weekEnding()), []);
  useEffect(() => shell.onItemSaved((item) => setRecent((current) => [...(item.archived ? [] : [item]), ...current.filter((row) => row.id !== item.id)].slice(0, 5))), [shell]);

  const admins = summary.administrators.length ? summary.administrators.join(", ") : "An administrator";
  const isAdmin = user.role === "administrator";
  const friday = fridayOnOrAfter(todayIn());
  const severalLabs = summary.labs.length > 1;
  const records = summary.stats.equipment + summary.stats.tools + summary.stats.supplies;
  // Each figure is a count of records, never of units: ten chairs kept as one group are one record.
  const totals: { label: string; scope: string; value: number; href: string; icon: IconName }[] = [
    { label: "Equipment", scope: "records", value: summary.stats.equipment, href: "/inventory?kind=equipment", icon: "monitor" },
    { label: "Tools", scope: "records", value: summary.stats.tools, href: "/inventory?kind=tool", icon: "wrench" },
    { label: "Supplies", scope: "records", value: summary.stats.supplies, href: "/inventory?kind=supply", icon: "box" },
    { label: user.role === "technician" ? "My sites" : "Sites", scope: "active", value: summary.stats.labs, href: "/labs", icon: "building" },
    ...(summary.stats.staff !== null ? [{ label: "Staff", scope: "accounts", value: summary.stats.staff, href: "/users", icon: "people" as const }] : []),
  ];

  return (
    <div className="stack-lg">
      <header className="page-head">
        <div>
          <h1>{user.localWorkspace ? "Your workspace" : `Welcome, ${user.name.split(" ")[0]}`}</h1>
          <p className="muted">{week ? `Week ending ${week}` : " "}</p>
        </div>
      </header>

      {!summary.canAddItems && (
        <p className="notice" id="add-item-why" data-testid="add-item-why">
          <Icon name="info" />
          {summary.addItemBlock === "approver-read-only"
            ? `Inventory is read-only for your role. ${admins} can add items.`
            : `You have no site assigned. ${admins} can assign you.`}
        </p>
      )}

      {/* The counts lead: each one opens the list it counts. Zero is a real answer on a new installation. */}
      <ul className="metrics" aria-label="Totals">
        {totals.map((total) => (
          <li key={total.label}>
            <Link href={total.href} aria-label={`${total.value} ${total.label}. View all`}>
              <span className="total-label">
                <Icon name={total.icon} size={16} /> {total.label}
              </span>
              <span className="total-value">{total.value}</span>
              <span className="total-scope">{total.scope}</span>
            </Link>
          </li>
        ))}
      </ul>

      {/* Nothing recorded yet: how to begin, with the same entry points and the same conditions as everywhere else. */}
      {records === 0 && (
        <section className="card" aria-labelledby="start-title" data-testid="get-started">
          <h2 id="start-title">Get started</h2>
          <ol className="start-steps">
            <li>
              <h3>Set up a site</h3>
              <p className="muted">Where assets are kept and inspected, such as a building, department or workshop. Rooms and storage inside it are its places.</p>
              {summary.labs.length > 0 ? (
                <Link className="button" href="/labs">
                  <Icon name="check" size={16} /> {summary.labs.length === 1 ? "1 site ready" : `${summary.labs.length} sites ready`}
                </Link>
              ) : isAdmin ? (
                <Link className="button" href="/labs?new=1">
                  <Icon name="building" size={16} /> Create a site
                </Link>
              ) : (
                <p className="hint">{admins} can create a site and assign you to it.</p>
              )}
            </li>
            <li>
              <h3>Add an asset</h3>
              <p className="muted">Register equipment, a tool or a supply with its site, classification and quantity. {isAdmin && summary.labs.length === 0 ? "Adding the first item also creates the first site." : ""}</p>
              <button type="button" className="button primary" onClick={shell.openAddItem} data-open-add-item="" disabled={!summary.canAddItems} aria-describedby={summary.canAddItems ? undefined : "add-item-why"}>
                <Icon name="plus" size={16} /> Add your first item
              </button>
            </li>
            <li>
              <h3>Or bring in a workbook</h3>
              <p className="muted">Fill in the Excel workbook and import it. Nothing is saved until you confirm.</p>
              {isAdmin ? (
                <Link className="button" href="/import">
                  <Icon name="upload" size={16} /> Import a workbook
                </Link>
              ) : (
                <p className="hint">{admins} can import a workbook.</p>
              )}
            </li>
          </ol>
        </section>
      )}

      {isAdmin && (summary.labs.length === 0 || summary.techniciansWithoutLabs.length > 0) && (
        <section className="card" aria-labelledby="setup-title">
          <h2 id="setup-title">Setup checklist</h2>
          <ul className="checklist">
            <li data-done={summary.labs.length > 0}>
              <Icon name={summary.labs.length > 0 ? "check" : "info"} />
              {summary.labs.length > 0 ? "First site created" : "Create your first site. Add item does this for you."}
            </li>
            {summary.techniciansWithoutLabs.length > 0 && (
              <li data-testid="no-labs-flag">
                <Icon name="warning" />
                <span>
                  {summary.techniciansWithoutLabs.length === 1
                    ? `1 technician has no sites: ${summary.techniciansWithoutLabs[0]!.name}.`
                    : `${summary.techniciansWithoutLabs.length} technicians have no sites: ${summary.techniciansWithoutLabs.map((u) => u.name).join(", ")}.`}{" "}
                  They cannot add items yet. <Link href="/users">Assign sites</Link>
                </span>
              </li>
            )}
          </ul>
        </section>
      )}

      <div className="dash-grid">
        <div className="dash-col">
          {summary.labs.length > 0 && (
            <section className="card flush" aria-labelledby="weeks-title">
              <h2 id="weeks-title">Weekly inspections</h2>
              <ul className="week-list" data-testid="week-list">
                {summary.labs.map((lab) => {
                  const started = summary.weeks[lab.id];
                  const state = WEEK_STATE[started?.status ?? "none"];
                  return (
                    <li key={lab.id}>
                      <span className="tag plain">{lab.code}</span>
                      <span className="week-lab">
                        <span className="lab-name">{lab.name}</span>
                        <span className="muted">
                          {started ? `${started.checked} ${started.checked === 1 ? "item" : "items"} checked so far` : "Nothing checked yet this week"}
                        </span>
                      </span>
                      <span className="status-chip" data-tone={state.tone}>
                        {state.label}
                      </span>
                      <Link className={state.primary ? "button primary" : "button"} href={`/labs/${lab.id}/week/${friday}`}>
                        {state.verb} weekly report
                        {severalLabs && <span className="visually-hidden"> for {lab.code}</span>}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          <section className="card" aria-labelledby="activity-title">
            <h2 id="activity-title">Recent activity</h2>
            {summary.activity.length === 0 ? (
              <p className="muted">Nothing recorded yet. Changes to items and sites appear here.</p>
            ) : (
              <table className="plain-table" data-testid="activity">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Who</th>
                    <th scope="col">What</th>
                    <th scope="col">Item or site</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.activity.map((entry, index) => (
                    <tr key={index}>
                      <td data-label="When">{formatDateTime(entry.at)}</td>
                      <td data-label="Who">{entry.actor}</td>
                      <td data-label="What">{ACTIVITY_LABEL[entry.action] ?? entry.action}</td>
                      <td data-label="Item or site">
                        {entry.tag && <span className="tag small">{entry.tag}</span>}{" "}
                        {entry.itemId ? <Link href={`/inventory/${entry.itemId}`}>{entry.name}</Link> : (entry.name ?? entry.lab)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </div>

        <div className="dash-col">
          <AttentionList />

          <section className="card" aria-labelledby="labs-title">
            <h2 id="labs-title">{user.role === "technician" ? "My sites" : "Sites"}</h2>
            {summary.labs.length === 0 ? (
              <p className="muted">{isAdmin ? "No sites yet. Add item creates the first one." : "No sites to show yet."}</p>
            ) : (
              <ul className="lab-list">
                {summary.labs.map((lab) => (
                  <li key={lab.id}>
                    <span className="tag plain">{lab.code}</span>
                    <Link href={`/inventory?lab=${lab.id}`} className="lab-name">
                      {lab.name}
                    </Link>
                    <span className="muted">
                      {summary.labItemCounts[lab.id] ?? 0} {(summary.labItemCounts[lab.id] ?? 0) === 1 ? "item" : "items"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card" aria-labelledby="recent-title">
            <h2 id="recent-title">Recently added</h2>
            {recent.length === 0 ? (
              <p className="muted">Nothing yet. The items you add appear here.</p>
            ) : (
              <ul className="recent-list" data-testid="recent-list">
                {recent.map((item) => (
                  <li key={item.id}>
                    <span className="tag small">{item.tag}</span>
                    <Link href={`/inventory/${item.id}`}>{item.name}</Link>
                    <span className="muted">{item.labCode}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
