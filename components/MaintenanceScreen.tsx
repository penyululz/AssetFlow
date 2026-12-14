"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { read } from "@/lib/client/api";
import { saveFailureText } from "@/lib/client/save";
import type { InventoryPage, ItemRow } from "@/lib/client/types";
import { fridayOnOrAfter, todayIn } from "@/lib/domain/weeks";
import { useShell } from "./AppShell";
import { Icon } from "./Icon";
import { WHOLE_SITE_LABEL } from "@/lib/domain/whole-site";

/** Why an item is on the list, in plain words, from what the inventory row already carries. */
export function maintenanceReason(item: Pick<ItemRow, "assessment" | "activeWork">): string {
  const reasons: string[] = [];
  if (item.assessment?.groups.some((group) => group.functionalKey === "functional_condition.not_working")) reasons.push("Not working");
  if (item.activeWork > 0) reasons.push("Being repaired");
  return reasons.length ? reasons.join(", ") : "Open issue or work order";
}

/**
 * Everything about keeping equipment working, in one place: the items that need attention now,
 * and the way to the weekly inspection, issues and work orders, and tickets.
 */
export function MaintenanceScreen() {
  const { summary } = useShell();
  const [page, setPage] = useState<InventoryPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setPage(await read<InventoryPage>("/api/inventory?needs=1&sort=tag"));
      setError(null);
    } catch (failure) {
      setError(saveFailureText(failure));
    }
  }, []);
  useEffect(() => void load(), [load]);

  // With one site, this week's inspection is one click away; with several, the Sites screen lists them.
  const oneLab = summary.labs.length === 1 ? summary.labs[0]! : null;
  const weekHref = oneLab ? `/labs/${oneLab.id}/week/${fridayOnOrAfter(todayIn())}` : "/labs";
  const items = page?.items ?? [];

  return (
    <div className="stack-lg">
      <header className="page-head">
        <div>
          <h1>Maintenance</h1>
          <p className="muted">Items that need repair or checking, and the work to deal with them.</p>
        </div>
      </header>

      <nav aria-label="Maintenance work" className="actions">
        <Link href={weekHref} className="button">
          <Icon name="clipboard" size={16} /> Weekly inspection
        </Link>
        <Link href="/actions" className="button">
          <Icon name="warning" size={16} /> Issues and work orders
        </Link>
        {!summary.settings.hiddenParts.includes("tickets") && (
          <Link href="/tickets" className="button">
            <Icon name="ticket" size={16} /> Tickets
          </Link>
        )}
      </nav>

      <section className="stack" aria-labelledby="maintenance-items">
        <div className="section-head">
          <h2 id="maintenance-items">Items needing maintenance</h2>
          {page && page.total > 0 && (
            <Link href="/inventory?needs=1" className="button quiet small">
              Open in Inventory
            </Link>
          )}
        </div>
        {error ? (
          // A failed load is never shown as an empty list.
          <p className="notice" role="status">
            <Icon name="info" /> {error}
            <button type="button" className="button quiet" onClick={() => void load()}>
              Try again
            </button>
          </p>
        ) : !page ? (
          <div className="skeleton" role="status" aria-busy="true" aria-label="Loading items needing maintenance" />
        ) : items.length === 0 ? (
          <p className="muted">Nothing needs maintenance. An item appears here when an issue is reported for it, a work order is open, or an inspection finds a unit not working.</p>
        ) : (
          <>
            <p className="muted">
              {page.total} {page.total === 1 ? "item" : "items"}
              {items.length < page.total ? `, showing the first ${items.length}` : ""}
            </p>
            <div className="table-wrap">
              <table className="plain-table" data-testid="maintenance-items">
                <thead>
                  <tr>
                    <th scope="col">Tag</th>
                    <th scope="col">Item</th>
                    {!oneLab && <th scope="col">Site</th>}
                    <th scope="col">Place</th>
                    <th scope="col">Why</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <span className="tag">{item.tag}</span>
                      </td>
                      <th scope="row">
                        <Link href={`/inventory/${item.id}`}>{item.name}</Link>
                      </th>
                      {!oneLab && <td>{item.labCode}</td>}
                      <td>{item.place?.path ?? (item.wholeSite ? WHOLE_SITE_LABEL : <span className="muted">Not recorded</span>)}</td>
                      <td>{maintenanceReason(item)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
