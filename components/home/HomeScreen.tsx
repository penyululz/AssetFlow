"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { formatDateTime } from "@/lib/client/format";
import type { HomeSummary, ItemRow } from "@/lib/client/types";
import { fridayOnOrAfter, todayIn } from "@/lib/domain/weeks";
import { activityLabel } from "@/lib/domain/activity";
import { useShell } from "../shell/AppShell";
import { Icon, type IconName } from "../ui/Icon";
import {Equipment,InspectionProgress,WorkShortcuts} from "./HomePanels";
import {FlowHeading,FlowPanel,FlowRow,longDate} from "../ui/FlowUI";
import { AttentionList } from "./NotificationsScreen";

/** The words for an activity line: a finished audit names its ref, other actions use activityLabel. */
export function activityWhat(entry: Pick<HomeSummary["activity"][number], "action" | "ref">): string {
  if (entry.action === "audit.finish" && entry.ref) return `Finished audit ${entry.ref}.`;
  return activityLabel(entry.action);
}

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
  const { summary } = shell;
  const [recent, setRecent] = useState<ItemRow[]>(summary.recentItems);
  const site=summary.labs.find(s=>s.id===summary.lastUsed?.labId)??summary.labs[0];
  useEffect(()=>shell.onItemSaved(()=>window.dispatchEvent(new Event("workspace-changes"))),[shell]);
  useEffect(() => shell.onItemSaved((item) => setRecent((current) => [...(item.archived ? [] : [item]), ...current.filter((row) => row.id !== item.id)].slice(0, 5))), [shell]);

  const friday = fridayOnOrAfter(todayIn());
  const severalLabs = summary.labs.length > 1;
  const records = summary.stats.equipment + summary.stats.tools + summary.stats.supplies;
  // Each figure is a count of records, never of units: ten chairs kept as one group are one record.
  const totals: { label: string; scope: string; value: number; href: string; icon: IconName }[] = [
    { label: "Equipment", scope: "records", value: summary.stats.equipment, href: "/inventory?kind=equipment", icon: "monitor" },
    { label: "Tools", scope: "records", value: summary.stats.tools, href: "/inventory?kind=tool", icon: "wrench" },
    { label: "Supplies", scope: "records", value: summary.stats.supplies, href: "/inventory?kind=supply", icon: "box" },
    { label: "Sites", scope: "active", value: summary.stats.labs, href: "/labs", icon: "building" },
  ];

  if (!site && records === 0) {
    return <div className="af-local-page">
      <FlowHeading title="Your first site" kicker="Standalone  /  On this PC"
        subtitle="Register your first item or bring in an existing workbook."/>
      <section className="af-panel af-first-site" aria-labelledby="start-title" data-testid="get-started">
        <img src="/branding/assetflow-v1/empty-inventory-360.png" width="170" height="170" alt=""/>
        <h2 id="start-title">Where do you keep your equipment?</h2>
        <p>Start with a site, such as an office, warehouse or workshop. You can add rooms and shelves later.</p>
        <div className="actions">
          <Link href="/labs?new=1" className="af-primary">Create a site</Link>
          <button type="button" className="button" onClick={shell.openAddItem} data-open-add-item="">Add first asset</button>
          <Link href="/import" className="button">Import workbook</Link>
        </div>
      </section>
    </div>;
  }

  return (
    <div className="af-local-page">
      <FlowHeading title={site?"My workspace":"Your workspace"} kicker="Standalone  /  On this PC"
        subtitle={longDate(todayIn())+(site?" · "+site.name:"")}/>
      {site&&<>
        <WorkShortcuts assets="/inventory" inspect="/labs?view=inspections" loans={summary.settings.hiddenParts.includes("checkouts")?undefined:"/checkouts"}/>
        <div className="af-home">
          <div className="af-stack">
            <InspectionProgress site={site} day={todayIn()} local/>
            <AttentionList/>
          </div>
          <div className="af-stack">
            <Equipment/>
            <FlowPanel title="Quick links">
              <FlowRow title="Report an issue" detail="Record a fault" icon="warning" href="/actions"/>
              <FlowRow title="Weekly reports" detail="Check earlier submissions" icon="file" href="/reports"/>
              <FlowRow title="Import workbook" detail="Bring in Excel records" icon="upload" href="/import"/>
            </FlowPanel>
          </div>
        </div>
      </>}

      {/* The counts lead: each one opens the list it counts. Zero is a real answer on a new installation. */}
      <ul className="metrics" aria-label="Totals">
        {totals.map((total) => (
          <li key={total.label}>
            <Link href={total.href}>
              <span className="total-label">
                <Icon name={total.icon} size={16} /> {total.label}
              </span>
              <span className="total-value">{total.value}</span>
              <span className="total-scope">{total.scope}</span>
              <span className="visually-hidden">View all</span>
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
              ) : (
                <Link className="button" href="/labs?new=1">
                  <Icon name="building" size={16} /> Create a site
                </Link>
              )}
            </li>
            <li>
              <h3>Add an asset</h3>
              <p className="muted">Register equipment, a tool or a supply with its site, classification and quantity. {summary.labs.length === 0 ? "Adding the first item also creates the first site." : ""}</p>
              <button type="button" className="button primary" onClick={shell.openAddItem} data-open-add-item="">
                <Icon name="plus" size={16} /> Add your first item
              </button>
            </li>
            <li>
              <h3>Or bring in a workbook</h3>
              <p className="muted">Fill in the Excel workbook and import it. Nothing is saved until you confirm.</p>
              <Link className="button" href="/import">
                <Icon name="upload" size={16} /> Import a workbook
              </Link>
            </li>
          </ol>
        </section>
      )}

      {summary.labs.length === 0 && (
        <section className="card" aria-labelledby="setup-title">
          <h2 id="setup-title">Setup checklist</h2>
          <ul className="checklist">
            <li data-done={false}>
              <Icon name="info" />
              Create your first site. Add item does this for you.
            </li>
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
                      <td data-label="What">{entry.auditId ? <Link href={`/audits/${entry.auditId}`}>{activityWhat(entry)}</Link> : activityWhat(entry)}</td>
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
          {!site&&<AttentionList />}

          <section className="card" aria-labelledby="labs-title">
            <h2 id="labs-title">Sites</h2>
            {summary.labs.length === 0 ? (
              <p className="muted">No sites yet. Add item creates the first one.</p>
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
