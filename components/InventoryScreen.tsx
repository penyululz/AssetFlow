"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, read } from "@/lib/client/api";
import type { InventoryPage, ItemRow } from "@/lib/client/types";
import { useShell } from "./AppShell";
import { Icon } from "./Icon";

const KIND_LABEL = { equipment: "Equipment", tool: "Tool", supply: "Supply" } as const;

const quantityText = (item: ItemRow) =>
  item.tracking === "individual" ? "1" : item.tracking === "stock" ? `${item.quantity} ${item.stockUnit ?? ""}`.trim() : `${item.quantity} in group`;

export function InventoryScreen() {
  const shell = useShell();
  const { summary } = shell;
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const lab = params.get("lab") ?? "";
  const q = params.get("q") ?? "";
  const highlight = params.get("highlight");

  const [items, setItems] = useState<ItemRow[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [fresh, setFresh] = useState<Set<string>>(new Set(highlight ? [highlight] : []));
  const [search, setSearch] = useState(q);
  const generation = useRef(0);

  const load = useCallback(async () => {
    const mine = ++generation.current;
    try {
      const page = await read<InventoryPage>(`/api/inventory?lab=${encodeURIComponent(lab)}&q=${encodeURIComponent(q)}`);
      if (mine !== generation.current) return;
      // Rows saved here but not yet in this answer (a slow host) are kept on top, never dropped.
      setItems((current) => {
        const ids = new Set(page.items.map((row) => row.id));
        const pending = (current ?? []).filter((row) => freshRef.current.has(row.id) && !ids.has(row.id));
        return [...pending, ...page.items];
      });
      setNextCursor(page.nextCursor);
      setLoadError(null);
    } catch (error) {
      if (mine !== generation.current) return;
      setLoadError(error instanceof ApiError ? error.message : "Could not refresh the latest list.");
      setItems((current) => current ?? []);
    }
  }, [lab, q]);

  const freshRef = useRef(fresh);
  freshRef.current = fresh;

  useEffect(() => {
    void load();
  }, [load]);

  // A save anywhere in the app shows up here at once, whatever the next refresh does.
  useEffect(
    () =>
      shell.onItemSaved((item) => {
        if (lab && item.labId !== lab) return;
        setItems((current) => [item, ...(current ?? []).filter((row) => row.id !== item.id)]);
        setFresh((current) => new Set(current).add(item.id));
      }),
    [shell, lab],
  );
  useEffect(() => shell.onChanges(() => void load()), [shell, load]);

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await read<InventoryPage>(`/api/inventory?lab=${encodeURIComponent(lab)}&q=${encodeURIComponent(q)}&cursor=${encodeURIComponent(nextCursor)}`);
      setItems((current) => {
        const seen = new Set((current ?? []).map((row) => row.id));
        return [...(current ?? []), ...page.items.filter((row) => !seen.has(row.id))];
      });
      setNextCursor(page.nextCursor);
    } catch {
      setLoadError("Could not load more items.");
    } finally {
      setLoadingMore(false);
    }
  }

  function setFilter(next: { lab?: string; q?: string }) {
    const query = new URLSearchParams();
    const nextLab = next.lab ?? lab;
    const nextQ = next.q ?? q;
    if (nextLab) query.set("lab", nextLab);
    if (nextQ) query.set("q", nextQ);
    router.replace(query.size ? `${pathname}?${query}` : pathname);
  }

  const filtered = Boolean(lab || q);

  return (
    <div className="stack-lg">
      <header className="page-head">
        <h1>Inventory</h1>
        <button type="button" className="button primary" onClick={shell.openAddItem} data-open-add-item="" disabled={!summary.canAddItems}>
          <Icon name="plus" /> Add item
        </button>
      </header>

      <form
        className="filters"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          setFilter({ q: search.trim() });
        }}
      >
        <div className="field grow">
          <label className="label" htmlFor="inventory-search">
            Search
          </label>
          <input id="inventory-search" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name, tag, serial, model, IP or AnyDesk" />
        </div>
        {summary.labs.length > 1 && (
          <div className="field">
            <label className="label" htmlFor="inventory-lab">
              Lab
            </label>
            <select id="inventory-lab" value={lab} onChange={(event) => setFilter({ lab: event.target.value })}>
              <option value="">All labs</option>
              {summary.labs.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.code} – {entry.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <button type="submit" className="button">
          <Icon name="search" /> Search
        </button>
      </form>

      {loadError && (
        <p className="notice" role="status" data-testid="list-error">
          <Icon name="info" /> {loadError}
          <button type="button" className="button quiet" onClick={() => void load()}>
            Refresh
          </button>
        </p>
      )}

      {items === null ? (
        <div className="skeleton" aria-busy="true" aria-label="Loading inventory" />
      ) : items.length === 0 ? (
        <div className="empty">
          {filtered ? (
            <>
              <p>No items match.</p>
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
              <p>No items yet.</p>
              {summary.canAddItems && (
                <button type="button" className="button primary" onClick={shell.openAddItem} data-open-add-item="">
                  Add your first item
                </button>
              )}
            </>
          )}
        </div>
      ) : (
        <>
          <p className="muted" aria-live="polite">
            {items.length}
            {nextCursor ? "+" : ""} {items.length === 1 ? "item" : "items"}
          </p>
          <table className="inventory" data-testid="inventory">
            <thead>
              <tr>
                <th scope="col">Tag</th>
                <th scope="col">Name</th>
                <th scope="col">Lab</th>
                <th scope="col">Category</th>
                <th scope="col">Model and location</th>
                <th scope="col" className="num">
                  Quantity
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} data-fresh={fresh.has(item.id) || undefined}>
                  <td data-label="Tag">
                    <span className="tag">{item.tag}</span>
                  </td>
                  <th scope="row" data-label="Name">
                    {item.name}
                  </th>
                  <td data-label="Lab">
                    {item.labCode} – {item.labName}
                  </td>
                  <td data-label="Category">{KIND_LABEL[item.kind]}</td>
                  <td data-label="Model and location">{[item.model, item.location].filter(Boolean).join(", ") || "Not recorded"}</td>
                  <td data-label="Quantity" className="num">
                    {quantityText(item)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {nextCursor && (
            <button type="button" className="button" onClick={loadMore} disabled={loadingMore}>
              {loadingMore ? "Loading…" : "Show more items"}
            </button>
          )}
        </>
      )}
    </div>
  );
}
