"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ApiError, read } from "@/lib/client/api";
import { formatDate, formatDateTime } from "@/lib/client/format";
import type { ItemDetail } from "@/lib/client/types";
import { useShell } from "./AppShell";
import { Icon } from "./Icon";
import { ItemEditPanel } from "./ItemEditPanel";
import { SPEC_FIELDS } from "./ItemFields";
import { KIND_LABEL, quantityText } from "./InventoryScreen";

const HISTORY_LABEL: Record<string, string> = {
  "item.create": "Added",
  "item.update": "Details changed",
  "item.archive": "Archived",
  "item.restore": "Restored",
};

export function ItemDetailScreen({ id }: { id: string }) {
  const { summary } = useShell();
  const [item, setItem] = useState<ItemDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [tab, setTab] = useState<"details" | "history">("details");

  const load = useCallback(async () => {
    try {
      setItem(await read<ItemDetail>(`/api/items/${id}`));
      setError(null);
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "Can't reach the LabReport host.");
    }
  }, [id]);
  useEffect(() => void load(), [load]);

  if (error && !item) {
    return (
      <div className="stack-lg">
        <p className="notice">
          <Icon name="info" /> {error}
          <button type="button" className="button quiet" onClick={() => void load()}>
            Try again
          </button>
        </p>
        <Link href="/inventory">Back to Inventory</Link>
      </div>
    );
  }
  if (!item) return <div className="skeleton" aria-busy="true" aria-label="Loading item" />;

  const facts: [string, string | null][] = [
    ["Lab", `${item.labCode} – ${item.labName}`],
    ["Category", KIND_LABEL[item.kind]],
    ["Quantity", quantityText(item)],
    ["Location", item.location],
    ["Model", item.model],
    ["Serial number", item.serial],
    ["Purchase date", item.purchaseDate ? formatDate(item.purchaseDate) : null],
    ["IP address", item.ipAddress],
    ["AnyDesk ID", item.anydeskId],
    ["Teaching use", item.teachingUse],
    ["Core-system role", item.coreRole],
    ["Notes", item.notes],
  ];
  const specs = SPEC_FIELDS.filter(([key]) => item.specs?.[key]);

  return (
    <div className="stack-lg">
      <nav aria-label="Breadcrumb">
        <Link href="/inventory" className="back-link">
          <Icon name="back" size={16} /> Inventory
        </Link>
      </nav>
      <header className="page-head">
        <div className="item-title">
          <span className="tag large">{item.tag}</span>
          <h1>{item.name}</h1>
          {item.archived && (
            <span className="chip-status">
              <Icon name="archive" size={16} /> Archived
            </span>
          )}
        </div>
        {summary.canAddItems && !item.archived && (
          <button type="button" className="button" onClick={() => setEditing(true)}>
            <Icon name="pencil" /> Edit
          </button>
        )}
      </header>

      <div className="tabs" role="tablist" aria-label="Item sections">
        {([["details", "Details"], ["history", `History (${item.history.length})`]] as const).map(([key, label]) => (
          <button key={key} type="button" role="tab" id={`tab-${key}`} aria-selected={tab === key} aria-controls={`panel-${key}`} tabIndex={tab === key ? 0 : -1} onClick={() => setTab(key)} onKeyDown={(event) => { if (event.key === "ArrowRight" || event.key === "ArrowLeft") { const next = key === "details" ? "history" : "details"; setTab(next); document.getElementById(`tab-${next}`)?.focus(); } }}>
            {label}
          </button>
        ))}
      </div>

      <div>
        <section className="card" aria-labelledby="facts-title" role="tabpanel" id="panel-details" hidden={tab !== "details"}>
          <h2 id="facts-title">Details</h2>
          <dl className="facts">
            {facts.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd className={value ? undefined : "muted"}>{value ?? "Not recorded"}</dd>
              </div>
            ))}
          </dl>
          {specs.length > 0 && (
            <>
              <h3>Computer specifications</h3>
              <dl className="facts">
                {specs.map(([key, label]) => (
                  <div key={key}>
                    <dt>{label}</dt>
                    <dd>{item.specs![key]}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
        </section>

        <section className="card" aria-labelledby="history-title" role="tabpanel" id="panel-history" hidden={tab !== "history"}>
          <h2 id="history-title">History</h2>
          <ol className="timeline">
            {item.history.map((entry, index) => (
              <li key={index}>
                <strong>{HISTORY_LABEL[entry.action] ?? entry.action}</strong>
                <span className="muted">
                  {entry.actor}, {formatDateTime(entry.at)}
                </span>
              </li>
            ))}
          </ol>
        </section>
      </div>

      {editing && <ItemEditPanel itemId={item.id} onClose={() => setEditing(false)} onSaved={() => void load()} />}
    </div>
  );
}