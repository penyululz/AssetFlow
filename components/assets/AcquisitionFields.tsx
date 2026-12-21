"use client";

import { useState } from "react";
import Link from "next/link";
import { formatDate } from "@/lib/client/format";
import type { ItemDetail } from "@/lib/client/types";
import { useShell } from "../shell/AppShell";
import { TextField } from "./ItemFields";
import { useForm } from "../ui/useForm";

export const blankWarranty = { provider: "", start: "", end: "", reference: "", notes: "" };
type Terms = typeof blankWarranty;

export function WarrantyFields({ id, value, onChange }: { id: string; value: Terms; onChange: (w: Terms) => void }) {
  return (
    <fieldset className="stack">
      <legend>Warranty (optional)</legend>
      <div className="form-grid">
        {([["provider", "Warranty provider"], ["start", "Warranty start"], ["end", "Warranty end"], ["reference", "Warranty reference"], ["notes", "Warranty notes"]] as const)
          .map(([key, label]) => <TextField key={key} id={`${id}-warranty-${key}`} label={label} type={key === "start" || key === "end" ? "date" : "text"}
            value={value[key]} onChange={next => onChange({ ...value, [key]: next })} />)}
      </div>
    </fieldset>
  );
}

export function ItemAcquisition({ item, canWrite, onChanged }: { item: ItemDetail; canWrite: boolean; onChanged: () => void }) {
  const shell = useShell();
  const [editing, setEditing] = useState(false);
  const { purchase: p, warranty: w } = item;
  const price = p.unitCostMinor === null ? "" : (p.unitCostMinor / 100).toFixed(2);
  const form = useForm(`acquisition:${item.id}`, {
    expectedVersion: item.version,
    purchase: { supplier: p.supplier ?? "", orderReference: p.orderReference ?? "", invoiceNumber: p.invoiceNumber ?? "",
      unitCost: price, currency: p.currency ?? shell.summary.settings.defaultCurrency },
    warranty: { provider: w.provider ?? "", start: w.start ?? "", end: w.end ?? "", reference: w.reference ?? "", notes: w.notes ?? "" },
  });
  const rows = [
    ["Supplier", p.supplier], ["Order reference", p.orderReference], ["Invoice number", p.invoiceNumber],
    ["Unit cost", price ? `${p.currency} ${price}` : null], ["Warranty provider", w.provider],
    ["Warranty start", w.start && formatDate(w.start)], ["Warranty end", w.end && formatDate(w.end)],
    ["Warranty reference", w.reference], ["Warranty notes", w.notes],
  ] as const;
  const linked = Boolean(p.requestId);
  const value = form.value;
  return (
    <div className="stack">
      <dl className="facts">
        {p.requestId && <div><dt>Purchase request</dt><dd><Link href={`/purchases?id=${p.requestId}`}>{p.ref}</Link></dd></div>}
        {rows.map(([label, text]) => text && <div key={label}><dt>{label}</dt><dd>{text}</dd></div>)}
      </dl>
      {canWrite && !editing && <button type="button" className="button small start" onClick={() => setEditing(true)}>
        {linked ? "Edit warranty" : "Edit purchase and warranty"}
      </button>}
      {canWrite && editing && (
        <form className="stack inset" noValidate onSubmit={event => {
          event.preventDefault();
          void form.save("item.acquisition", { id: item.id, expectedVersion: value.expectedVersion, warranty: value.warranty,
            ...(!linked && { purchase: value.purchase }) }, () => {
              setEditing(false);
              shell.toast({ message: "Item details saved." });
              onChanged();
            }, onChanged);
        }}>
          {!linked && <div className="form-grid">
            {([["supplier", "Supplier"], ["orderReference", "Order reference"], ["invoiceNumber", "Invoice number"], ["unitCost", "Unit cost"], ["currency", "Currency"]] as const)
              .map(([key, label]) => <TextField key={key} id={`purchase-${key}`} label={label} value={value.purchase[key]}
                onChange={next => form.set({ ...value, purchase: { ...value.purchase, [key]: next } })} />)}
          </div>}
          <WarrantyFields id="item" value={value.warranty} onChange={warranty => form.set({ ...value, warranty })} />
          <div className="actions">
            <button type="submit" className="button primary" disabled={form.busy}>Save details</button>
            <button type="button" className="button quiet" disabled={form.busy} onClick={() => form.set({ ...value, warranty: blankWarranty })}>Clear warranty fields</button>
            <button type="button" className="button quiet" disabled={form.busy} onClick={() => { form.abandon(); setEditing(false); }}>Cancel</button>
          </div>
          {form.problem}
        </form>
      )}
    </div>
  );
}
