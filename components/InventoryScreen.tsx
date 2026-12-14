"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, newRequestId, read, write } from "@/lib/client/api";
import { useClassification } from "@/lib/client/reference";
import { formatDate } from "@/lib/client/format";
import { deriveAvailability } from "@/lib/domain/availability";
import type { InventoryPage, ItemRow, RefOption } from "@/lib/client/types";
import { useShell } from "./AppShell";
import { BulkArchiveJob } from "./BulkArchive";
import { BulkBar } from "./BulkBar";
import { ColumnChooser, MultiFilter, SavedViews, useHiddenColumns } from "./ListTools";
import { Icon } from "./Icon";
import { BatchPanel } from "./BatchPanel";
import { ItemEditPanel } from "./ItemEditPanel";
import { StockPanel, TransferDialog } from "./StockPanel";
import { DeleteDialog } from "./DeleteDialog";
import { WHOLE_SITE_LABEL } from "@/lib/domain/whole-site";

export const KIND_LABEL = { equipment: "Equipment", tool: "Tool", supply: "Supply" } as const;

export const quantityText = (item: ItemRow) =>
  item.tracking === "individual" ? "1" : item.tracking === "stock" ? `${item.quantity} ${item.stockUnit ?? ""}`.trim() : `${item.quantity} in group`;

const COLUMNS = [
  { key: "lab", label: "Site" },
  { key: "kind", label: "Kind, model and location" },
  { key: "condition", label: "Condition" },
];
const FILTERS = ["lab", "q", "kind", "pgroup", "pcat", "ptype", "place", "cond", "issue", "action", "needs", "sort", "archived"] as const;

/** The availability summary, with the fact it rests on as a tooltip and for screen readers. */
export function AvailabilityChip({ item }: { item: Pick<ItemRow, "lifecycle" | "inTransit" | "quantity" | "activeWork" | "checkedOut" | "assessment" | "place"> }) {
  const availability = deriveAvailability({ lifecycle: item.lifecycle, inTransit: item.inTransit, quantity: item.quantity, activeWork: item.activeWork, checkedOut: item.checkedOut, inStorage: item.place?.storage, matchesPool: item.assessment?.matchesPool, groups: item.assessment?.groups ?? null });
  const tone = availability.key === "available" ? "good" : availability.key === null ? "muted" : availability.key === "limited_use" || availability.key === "under_maintenance" ? "warn" : availability.key === "in_use" || availability.key === "in_storage" ? "info" : "bad";
  return (
    <span className="status-chip assessed-on" data-tone={tone} title={availability.reason} data-testid="availability">
      {availability.key ? availability.label : "Availability not established"}
      {item.checkedOut > 0 && item.checkedOut < item.quantity ? `, ${item.checkedOut} checked out` : ""}
      <span className="visually-hidden">. {availability.reason}</span>
    </span>
  );
}

/** One line for the list: the conditions found in the latest assessment, with unit counts when they differ. */
export function conditionText(assessment: NonNullable<ItemRow["assessment"]>): string {
  const counts = new Map<string, number>();
  for (const group of assessment.groups) counts.set(group.functional ?? "Not recorded", (counts.get(group.functional ?? "Not recorded") ?? 0) + group.quantity);
  return counts.size === 1 ? [...counts.keys()][0]! : [...counts].map(([label, quantity]) => `${quantity} ${label}`).join(", ");
}

export function InventoryScreen() {
  const shell = useShell();
  const { summary } = shell;
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [search, setSearch] = useState(params.get("q") ?? "");
  type Filter = Record<(typeof FILTERS)[number], string>;
  const urlKey = FILTERS.map((key) => params.get(key) ?? "").join("\u0000");
  // Controls answer at once; the address bar follows. Back and forward bring the controls with them.
  const [filter, setFilterState] = useState<Filter>(() => Object.fromEntries(FILTERS.map((key) => [key, params.get(key) ?? ""])) as Filter);
  useEffect(() => {
    setFilterState(Object.fromEntries(FILTERS.map((key) => [key, params.get(key) ?? ""])) as Filter);
    setSearch(params.get("q") ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlKey]);
  const highlight = params.get("highlight");
  // "Not recorded" is asked of the product type: an item with no type has no group or category either.
  const queryString = FILTERS.map((key) => `${key}=${encodeURIComponent(filter[key])}`).join("&").replace("pgroup=none", "pgroup=&ptype=none");
  const showArchived = filter.archived === "1";
  const canWrite = summary.canAddItems;
  const reference = useClassification();
  // The choices for the assessment filters. If they cannot be loaded the filters are simply not offered; the list still works.
  const [findings, setFindings] = useState<{ conditions: RefOption[]; issueTypes: RefOption[]; actions: RefOption[] } | null>(null);
  useEffect(() => {
    read<{ options: RefOption[] }>("/api/reference?field=functional_condition,issue_types,required_actions", { timeoutMs: 8_000 })
      .then(({ options }) => setFindings({ conditions: options.filter((o) => o.field === "functional_condition"), issueTypes: options.filter((o) => o.field === "issue_types"), actions: options.filter((o) => o.field === "required_actions") }))
      .catch(() => undefined);
  }, []);

  const [items, setItems] = useState<ItemRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [fresh, setFresh] = useState<Set<string>>(new Set(highlight ? [highlight] : []));
  const [editing, setEditing] = useState<string | null>(null);
  const [stock, setStock] = useState<{ item: ItemRow; mode: "receive" | "use" } | null>(null);
  const [moving, setMoving] = useState<ItemRow | null>(null);
  // An archived item being deleted (administrators only): the confirmation is open while this is set.
  const [deleting, setDeleting] = useState<ItemRow | null>(null);
  const [batch, setBatch] = useState(false);
  const [hidden, setHidden] = useHiddenColumns("inventory");
  // Rows ticked for a bulk action. It is always the rows on this page that were ticked, never "everything that matches".
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const generation = useRef(0);
  const lastQuery = useRef<string | null>(null);
  const freshRef = useRef(fresh);
  freshRef.current = fresh;
  // The filters as they are in this very render: an answer for other filters is recognised even before the reload starts.
  const queryRef = useRef(queryString);
  queryRef.current = queryString;

  const load = useCallback(async () => {
    const mine = ++generation.current;
    // Rows kept from an earlier save belong to the filters they were saved under.
    if (lastQuery.current !== queryString) {
      lastQuery.current = queryString;
      freshRef.current = new Set();
      setFresh(new Set());
      // Ticked rows and a half-loaded next page belong to the filters they were made under.
      setSelected(new Set());
      setLoadingMore(false);
    }
    try {
      const page = await read<InventoryPage>(`/api/inventory?${queryString}`);
      if (mine !== generation.current) return;
      // Rows saved here but not yet in this answer (a slow host) are kept on top, never dropped.
      setItems((current) => {
        const ids = new Set(page.items.map((row) => row.id));
        const pending = (current ?? []).filter((row) => freshRef.current.has(row.id) && !ids.has(row.id) && (!row.archived || showArchived));
        return [...pending, ...page.items];
      });
      setTotal(page.total);
      setNextCursor(page.nextCursor);
      setLoadError(null);
    } catch (error) {
      if (mine !== generation.current) return;
      setLoadError(error instanceof ApiError ? error.message : "Could not refresh the latest list.");
      setItems((current) => current ?? []);
    }
  }, [queryString, showArchived]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Puts a saved or changed row into the list at once, whatever the next refresh does. */
  const merge = useCallback(
    (item: ItemRow) => {
      if (filter.lab && item.labId !== filter.lab) {
        setItems((current) => (current ?? []).filter((row) => row.id !== item.id));
        return;
      }
      setItems((current) => {
        const list = current ?? [];
        const exists = list.some((row) => row.id === item.id);
        if ((item.archived || item.lifecycle !== "active") && !showArchived) return list.filter((row) => row.id !== item.id);
        return exists ? list.map((row) => (row.id === item.id ? item : row)) : [item, ...list];
      });
      setTotal((count) => count); // the true count arrives with the next refresh
      setFresh((current) => new Set(current).add(item.id));
    },
    [filter.lab, showArchived],
  );
  useEffect(() => shell.onItemSaved(merge), [shell, merge]);
  useEffect(() => shell.onChanges(() => void load()), [shell, load]);

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    // A page asked for under one set of filters is thrown away if the filters (or the list) have been reloaded since.
    const mine = generation.current;
    const forQuery = queryString;
    setLoadingMore(true);
    try {
      const page = await read<InventoryPage>(`/api/inventory?${queryString}&cursor=${encodeURIComponent(nextCursor)}`);
      if (mine !== generation.current || forQuery !== queryRef.current) return;
      setItems((current) => {
        const seen = new Set((current ?? []).map((row) => row.id));
        return [...(current ?? []), ...page.items.filter((row) => !seen.has(row.id))];
      });
      setNextCursor(page.nextCursor);
    } catch {
      if (mine === generation.current) setLoadError("Could not load more items.");
    } finally {
      if (mine === generation.current) setLoadingMore(false);
    }
  }

  function setFilter(patch: Partial<typeof filter>) {
    const next = { ...filter, ...patch };
    setFilterState(next);
    const query = new URLSearchParams();
    for (const key of FILTERS) if (next[key]) query.set(key, next[key]);
    router.replace(query.size ? `${pathname}?${query}` : pathname);
  }

  async function setArchived(item: ItemRow, archived: boolean, viaUndo = false) {
    try {
      const result = await write<{ item: ItemRow }>(archived ? "item.archive" : "item.restore", { id: item.id, expectedVersion: item.version }, newRequestId());
      merge(result.item);
      if (viaUndo) return;
      shell.toast(
        archived
          ? { message: `Archived ${item.name} ${item.tag}.`, actionLabel: "Undo", onAction: () => void setArchived(result.item, false, true) }
          : { message: `Restored ${item.name} ${item.tag}.` },
      );
    } catch (error) {
      shell.toast({ message: error instanceof ApiError ? error.message : "AssetFlow did not answer. Nothing was changed." });
    }
  }

  const filtered = FILTERS.some((key) => key !== "sort" && filter[key]);

  return (
    <div className="stack-lg">
      <header className="page-head">
        <div>
          <h1>Inventory</h1>
          <p className="muted">Equipment, tools and supplies in {summary.labs.length === 1 ? summary.labs[0]!.name : "your sites"}.</p>
        </div>
        <div className="actions">
          <button type="button" className="button" onClick={() => setBatch(true)} disabled={!canWrite}>
            <Icon name="stack" /> Add multiple assets
          </button>
        </div>
      </header>

      <div className="card workspace-tools">
      <form
        className="toolbar"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          setFilter({ q: search.trim() });
        }}
      >
        <div className="tool-group">
        <div className="field grow">
          <label className="label" htmlFor="inventory-search">
            Search
          </label>
          <div className="search-row">
            <input id="inventory-search" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name, tag, serial, model, IP or AnyDesk" />
            <button type="submit" className="button">
              <Icon name="search" /> Search
            </button>
          </div>
        </div>
        {summary.labs.length > 1 && (
          <div className="field">
            <label className="label" htmlFor="inventory-lab">
              Site
            </label>
            <select id="inventory-lab" value={filter.lab} onChange={(event) => setFilter({ lab: event.target.value })}>
              <option value="">All sites</option>
              {summary.labs.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.code} – {entry.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label className="label" htmlFor="inventory-kind">
            Category
          </label>
          <select id="inventory-kind" value={filter.kind} onChange={(event) => setFilter({ kind: event.target.value })}>
            <option value="">All categories</option>
            <option value="equipment">Equipment</option>
            <option value="tool">Tools</option>
            <option value="supply">Supplies</option>
          </select>
        </div>
        <div className="field">
          <label className="label" htmlFor="inventory-sort">
            Sort by
          </label>
          <select id="inventory-sort" value={filter.sort} onChange={(event) => setFilter({ sort: event.target.value })}>
            <option value="">Newest first</option>
            <option value="tag">Tag</option>
            <option value="name">Name</option>
            <option value="updated">Last updated</option>
          </select>
        </div>
        </div>
        <div className="tool-group" role="group" aria-labelledby="inventory-narrow">
        <p className="tool-title" id="inventory-narrow">
          Narrow by classification, condition and status
        </p>
        {reference && (
          <>
            <div className="field">
              <label className="label" htmlFor="inventory-pgroup">
                Product group
              </label>
              {/* Changing a parent clears the narrower choices under it, so no hidden filter is left behind. */}
              <select id="inventory-pgroup" value={filter.pgroup} onChange={(event) => setFilter({ pgroup: event.target.value, pcat: "", ptype: "" })}>
                <option value="">All groups</option>
                <option value="none">Not recorded</option>
                {reference.groups.filter((option) => !option.archived).map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            {filter.pgroup && filter.pgroup !== "none" && (
              <div className="field">
                <label className="label" htmlFor="inventory-pcat">
                  Product category
                </label>
                <select id="inventory-pcat" value={filter.pcat} onChange={(event) => setFilter({ pcat: event.target.value, ptype: "" })}>
                  <option value="">All in this group</option>
                  {reference.categories.filter((option) => option.parentId === filter.pgroup && !option.archived).map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {filter.pcat && (
              <div className="field">
                <label className="label" htmlFor="inventory-ptype">
                  Product type
                </label>
                <select id="inventory-ptype" value={filter.ptype} onChange={(event) => setFilter({ ptype: event.target.value })}>
                  <option value="">All in this category</option>
                  {reference.types.filter((option) => option.parentId === filter.pcat && !option.archived).map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </>
        )}
        {findings && filter.kind !== "supply" && (
          <>
            <MultiFilter id="inventory-cond" label="Condition" value={filter.cond} onChange={(cond) => setFilter({ cond })} choices={[{ value: "none", label: "Not assessed yet" }, ...findings.conditions.map((option) => ({ value: option.id, label: option.label }))]} />
            <MultiFilter id="inventory-issue" label="Issue type" value={filter.issue} onChange={(issue) => setFilter({ issue })} choices={findings.issueTypes.map((option) => ({ value: option.id, label: option.label }))} />
            <MultiFilter id="inventory-action" label="Action needed" value={filter.action} onChange={(action) => setFilter({ action })} choices={findings.actions.map((option) => ({ value: option.id, label: option.label }))} />
          </>
        )}
        {findings && (filter.cond || filter.issue || filter.action) && (
          <p className="hint" id="inventory-cond-hint">
            Condition, issue type and action all use each item&apos;s latest assessment.
          </p>
        )}
        <label className="choice">
          <input type="checkbox" checked={filter.needs === "1"} onChange={(event) => setFilter({ needs: event.target.checked ? "1" : "" })} />
          Needs maintenance only
        </label>
        <label className="choice">
          <input type="checkbox" checked={showArchived} onChange={(event) => setFilter({ archived: event.target.checked ? "1" : "" })} />
          Show archived and retired
        </label>
        {filtered && (
          <button
            type="button"
            className="button quiet"
            data-testid="clear-filters"
            onClick={() => {
              setSearch("");
              router.replace(pathname);
            }}
          >
            <Icon name="close" size={16} /> Reset all filters
          </button>
        )}
        </div>
      </form>

      <div className="list-tools">
        <SavedViews
          screen="inventory"
          query={FILTERS.filter((key) => filter[key]).map((key) => `${key}=${encodeURIComponent(filter[key])}`).join("&")}
          hiddenColumns={hidden}
          onApply={(view) => {
            setHidden(view.hiddenColumns);
            setSearch(new URLSearchParams(view.query).get("q") ?? "");
            router.replace(view.query ? `${pathname}?${view.query}` : pathname);
          }}
        />
        <ColumnChooser columns={COLUMNS} hidden={hidden} onChange={setHidden} />
      </div>
      </div>

      {loadError && (
        <p className="notice" role="status" data-testid="list-error">
          <Icon name="info" /> {loadError}
          <button type="button" className="button quiet" onClick={() => void load()}>
            Refresh
          </button>
        </p>
      )}

      <BulkArchiveJob userId={shell.user.id} onChanged={load} />
      {items === null ? (
        <div className="skeleton" role="status" aria-busy="true" aria-label="Loading inventory" />
      ) : items.length === 0 ? (
        <div className="empty">
          {filtered ? (
            <>
              <Icon name="box" size={32} />
              <p>No items match these filters.</p>
              <button
                type="button"
                className="button"
                onClick={() => {
                  setSearch("");
                  router.replace(pathname);
                }}
              >
                Clear filters
              </button>
            </>
          ) : (
            <>
              {/* Decorative: the words and the action beside it say the same thing. Shown only when the inventory is empty. */}
              <img className="empty-art" src="/branding/assetflow-v1/empty-inventory-360.png" alt="" width={150} height={150} />
              <p>No items yet.</p>
              {canWrite && (
                <button type="button" className="button primary" onClick={shell.openAddItem} data-open-add-item="">
                  Add your first item
                </button>
              )}
              {shell.user.role === "administrator" && <Link href="/import">Or import a workbook</Link>}
            </>
          )}
        </div>
      ) : (
        <>
          <div className="list-status">
            <p className="muted" aria-live="polite" data-testid="result-count">
              {Math.max(total, items.length)} {Math.max(total, items.length) === 1 ? "item" : "items"}
              {items.length < total ? `, showing ${items.length}` : ""}
            </p>
            {canWrite && selected.size === 0 && <p className="muted">Tick rows to archive, send or assess several at once.</p>}
          </div>
          {canWrite && selected.size > 0 && (
            <BulkBar items={items.filter((item) => selected.has(item.id))} labs={summary.labs} onClear={() => setSelected(new Set())} onDone={() => { setSelected(new Set()); void load(); }} merge={merge} />
          )}
          {/* With one site, the Site column would say the same thing on every row, so it is left out. */}
          {/* Only this region scrolls sideways when the columns need more room than the window has. */}
          <div className="table-wrap">
          <table className="inventory" data-testid="inventory" data-hidden={[...hidden, ...(summary.labs.length === 1 && !hidden.includes("lab") ? ["lab"] : [])].join(" ") || undefined}>
            <thead>
              <tr>
                {canWrite && (
                  <th scope="col" className="select-cell">
                    <input
                      type="checkbox"
                      aria-label={`Select all ${items.length} items shown on this page`}
                      checked={items.length > 0 && items.every((item) => selected.has(item.id))}
                      onChange={(event) => setSelected(event.target.checked ? new Set(items.map((item) => item.id)) : new Set())}
                    />
                  </th>
                )}
                {/* The two headers the list can be ordered by do what "Sort by" does; pressing the active one goes back to newest first. */}
                <th scope="col" aria-sort={filter.sort === "tag" ? "ascending" : undefined}>
                  <button type="button" className="th-sort" title={filter.sort === "tag" ? "Sorted by tag. Press for newest first" : "Sort by tag"} onClick={() => setFilter({ sort: filter.sort === "tag" ? "" : "tag" })}>
                    Tag <Icon name={filter.sort === "tag" ? "down" : "sort"} size={14} />
                  </button>
                </th>
                <th scope="col" aria-sort={filter.sort === "name" ? "ascending" : undefined}>
                  <button type="button" className="th-sort" title={filter.sort === "name" ? "Sorted by name. Press for newest first" : "Sort by name"} onClick={() => setFilter({ sort: filter.sort === "name" ? "" : "name" })}>
                    Name <Icon name={filter.sort === "name" ? "down" : "sort"} size={14} />
                  </button>
                </th>
                <th scope="col" data-col="lab">Site</th>
                <th scope="col" data-col="kind">Kind, model and location</th>
                <th scope="col" data-col="condition">Condition</th>
                <th scope="col" className="num">
                  Quantity
                </th>
                {canWrite && <th scope="col">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} data-fresh={fresh.has(item.id) || undefined} data-archived={item.archived || undefined} data-selected={selected.has(item.id) || undefined}>
                  {canWrite && (
                    <td className="select-cell">
                      <input
                        type="checkbox"
                        aria-label={`Select ${item.name} ${item.tag}`}
                        checked={selected.has(item.id)}
                        onChange={(event) => {
                          const next = new Set(selected);
                          if (event.target.checked) next.add(item.id);
                          else next.delete(item.id);
                          setSelected(next);
                        }}
                      />
                    </td>
                  )}
                  <td data-label="Tag">
                    <span className="tag">{item.tag}</span>
                  </td>
                  <th scope="row" data-label="Name">
                    <Link href={`/inventory/${item.id}`}>{item.name}</Link>
                    {item.productType && <span className="type-line muted">{item.productType}</span>}
                    {item.archived && (
                      <span className="chip-status">
                        <Icon name="archive" size={16} /> Archived
                      </span>
                    )}
                    {item.lifecycle !== "active" && (
                      <span className="chip-status">
                        <Icon name="info" size={16} /> {item.lifecycle === "retired" ? "Retired" : item.lifecycle === "lost" ? "Lost" : "Disposed of"}
                      </span>
                    )}
                    {item.inTransit && (
                      <span className="chip-status" data-tone="info">
                        <Icon name="move" size={16} /> In transit
                      </span>
                    )}
                  </th>
                  <td data-label="Site" data-col="lab">
                    {item.labCode} – {item.labName}
                  </td>
                  <td data-label="Kind, model and location" data-col="kind">{[KIND_LABEL[item.kind], item.model, item.place?.path ?? (item.wholeSite ? WHOLE_SITE_LABEL : null), item.location].filter(Boolean).join(", ")}</td>
                  <td data-label="Condition" data-col="condition">
                    {item.tracking === "stock" ? (
                      <span className="muted">Not applicable</span>
                    ) : item.assessment ? (
                      <>
                        {conditionText(item.assessment)}
                        {item.assessment.issueTypes.length > 0 && <span className="muted">; {item.assessment.issueTypes.join(", ")}</span>}
                        <span className="muted assessed-on"> Assessed {formatDate(item.assessment.assessedAt)}</span>
                      </>
                    ) : (
                      <span className="muted">Not assessed</span>
                    )}
                    {item.tracking !== "stock" && <AvailabilityChip item={item} />}
                  </td>
                  <td data-label="Quantity" className="num">
                    {quantityText(item)}
                  </td>
                  {canWrite && (
                    <td className="row-actions">
                      {/* Positions are fixed: Edit first, then Archive or Restore, then Delete on an archived row. */}
                      {item.tracking === "stock" && !item.archived && item.lifecycle === "active" && (
                        <>
                          <button type="button" className="button small" onClick={() => setStock({ item, mode: "receive" })} aria-label={`Receive stock of ${item.name} ${item.tag}`} title="Receive stock of">
                            <Icon name="plus" size={16} /> <span className="action-text">Receive</span>
                          </button>
                          <button type="button" className="button small" onClick={() => setStock({ item, mode: "use" })} aria-label={`Use stock of ${item.name} ${item.tag}`} title="Use stock of">
                            <Icon name="minus" size={16} /> <span className="action-text">Use</span>
                          </button>
                        </>
                      )}
                      <button type="button" className="button small" onClick={() => setEditing(item.id)} disabled={item.archived} aria-label={`Edit ${item.name} ${item.tag}`} title="Edit">
                        <Icon name="pencil" size={16} /> <span className="action-text">Edit</span>
                      </button>
                      {summary.labs.length > 1 && (
                        <button type="button" className="button small" onClick={() => setMoving(item)} disabled={item.archived || item.inTransit || item.lifecycle !== "active"} aria-label={`Transfer ${item.name} ${item.tag}`} title="Transfer">
                          <Icon name="move" size={16} /> <span className="action-text">Transfer</span>
                        </button>
                      )}
                      {item.archived ? (
                        <button type="button" className="button small" onClick={() => void setArchived(item, false)} aria-label={`Restore ${item.name} ${item.tag}`} title="Restore">
                          <Icon name="undo" size={16} /> <span className="action-text">Restore</span>
                        </button>
                      ) : (
                        <button type="button" className="button small" onClick={() => void setArchived(item, true)} disabled={item.inTransit} aria-label={`Archive ${item.name} ${item.tag}`} title="Archive">
                          <Icon name="archive" size={16} /> <span className="action-text">Archive</span>
                        </button>
                      )}
                      {item.archived && shell.user.role === "administrator" && (
                        <button type="button" className="button small danger" onClick={() => setDeleting(item)} aria-label={`Delete ${item.name} ${item.tag}`} title="Delete">
                          <Icon name="trash" size={16} /> <span className="action-text">Delete</span>
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          {nextCursor && (
            <button type="button" className="button" onClick={loadMore} disabled={loadingMore}>
              {loadingMore ? "Loading…" : "Show more items"}
            </button>
          )}
        </>
      )}

      {editing && <ItemEditPanel itemId={editing} onClose={() => setEditing(null)} onSaved={merge} />}
      {stock && <StockPanel item={stock.item} initialMode={stock.mode} onClose={() => setStock(null)} onSaved={merge} />}
      {moving && <TransferDialog item={moving} onClose={() => setMoving(null)} onSaved={merge} />}
      {deleting && (
        <DeleteDialog kind="item" id={deleting.id} version={deleting.version} onClose={() => setDeleting(null)} onDeleted={() => setItems((current) => (current ?? []).filter((row) => row.id !== deleting.id))} />
      )}
      {batch && <BatchPanel onClose={() => setBatch(false)} />}
    </div>
  );
}
