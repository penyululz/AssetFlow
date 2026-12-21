"use client";

import { useCallback, useEffect, useState } from "react";
import { read } from "@/lib/client/api";
import { saveFailureText, useKept, useSaveSettled } from "@/lib/client/save";
import type { Supplier } from "@/lib/client/types";
import { useManagement } from "../shell/AppShell";
import { TextField } from "../assets/ItemFields";
import { useForm } from "../ui/useForm";

export function useSuppliers(enabled=true,lab?:string) {
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    if(!enabled) return;
    try {
      setSuppliers((await read<{ suppliers: Supplier[] }>("/api/suppliers"+(lab?"?lab="+lab:""))).suppliers);
      setError("");
    } catch (failure) {
      setError(saveFailureText(failure));
    }
  }, [enabled,lab]);
  useEffect(() => void load(), [load]);
  useSaveSettled(load);
  return { suppliers, error, load, lab };
}

type Directory = ReturnType<typeof useSuppliers>;

export function SuppliersPanel({ directory }: { directory: Directory }) {
  const shell = useManagement();
  const open = useKept<string | null>(shell.user.id, "suppliers:open", null);
  const [search, setSearch] = useState("");
  const needle = search.trim().toLowerCase();
  const shown = directory.suppliers.filter(s => [s.name, s.contact, s.phone, s.email].some(value => value?.toLowerCase().includes(needle)));
  const selected = directory.suppliers.find(s => s.id === open.value);
  return (
    <section className="card stack" aria-label="Suppliers">
      <h2>Suppliers</h2>
      <div className="actions">
        <TextField id="supplier-search" type="search" label="Find a supplier" value={search} onChange={setSearch} />
        {!open.value && <button type="button" className="button" onClick={() => open.set("new")}>Add supplier</button>}
      </div>
      {(open.value === "new" || selected) && (
        <SupplierForm labId={directory.lab} key={open.value} supplier={selected} onCancel={open.clear} onStale={directory.load} onSaved={() => {
          open.clear();
          setSearch("");
          shell.toast({ message: "Supplier saved." });
          void directory.load();
        }} />
      )}
      {!shown.length ? <p className="muted">{needle ? "No matching suppliers." : "No saved suppliers yet."}</p> : (
        <ul className="resolution-list">
          {shown.map(s => (
            <li key={s.id} className="stack">
              <span><strong>{s.name}</strong>{s.active ? "" : " (inactive)"}</span>
              <span>{[s.contact, s.phone, s.email, s.address, s.notes].filter(Boolean).join(" · ")}</span>
              {!open.value && <button type="button" className="button small start" aria-label={`Edit ${s.name}`} onClick={() => open.set(s.id)}>Edit</button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function SupplierForm({ labId,supplier, onCancel, onStale, onSaved }: {
  labId?:string;
  supplier?: Supplier; onCancel: () => void; onStale: () => void; onSaved: () => void;
}) {
  const form = useForm(`supplier:${supplier?.id ?? "new"}`, {
    name: supplier?.name ?? "", contact: supplier?.contact ?? "", phone: supplier?.phone ?? "", email: supplier?.email ?? "",
    address: supplier?.address ?? "", notes: supplier?.notes ?? "", active: supplier?.active ?? true, expectedVersion: supplier?.version,
  });
  const { active, expectedVersion, ...fields } = form.value;
  return (
    <form className="stack inset" noValidate onSubmit={event => {
      event.preventDefault();
      void form.save("supplier.save", supplier ? { ...fields, labId, id: supplier.id, active, expectedVersion } : {...fields,labId}, onSaved, onStale);
    }}>
      <h3>{supplier ? "Edit supplier" : "New supplier"}</h3>
      <div className="form-grid">
        {([["name", "Supplier name"], ["contact", "Contact person"], ["phone", "Phone"], ["email", "Email"], ["address", "Address"], ["notes", "Supplier notes"]] as const)
          .map(([field, label]) => <TextField key={field} id={`supplier-${field}`} label={label} value={fields[field]}
            onChange={value => form.set({ ...form.value, [field]: value })} />)}
      </div>
      {supplier && <label className="choice">
        <input type="checkbox" checked={active} onChange={e => form.set({ ...form.value, active: e.target.checked })} />
        Available for new orders
      </label>}
      {form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy}>Save supplier</button>
        <button type="button" className="button quiet" disabled={form.busy} onClick={() => { form.abandon(); onCancel(); }}>Cancel</button>
      </div>
    </form>
  );
}
