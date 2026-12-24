"use client";

import type { Checkout } from "@/lib/client/types";
import { useForm } from "../ui/useForm";

/** The ticked loans, all back at once. Part of a loan is returned from the loan itself. */
export function ReturnMany({ loans, onClear, onSaved, onStale }: { loans: Checkout[]; onClear: () => void; onSaved: (result: { loans: number; units: number }) => void; onStale: () => void }) {
  const form = useForm("custody:returnMany", { note: "" });
  const units = loans.reduce((sum, loan) => sum + loan.outstanding, 0);
  const count = `${loans.length} ${loans.length === 1 ? "loan" : "loans"}`;
  return (
    <form
      className="stack"
      noValidate
      data-testid="bulk-bar"
      onSubmit={(event) => {
        event.preventDefault();
        void form.save<{ loans: number; units: number }>("checkout.returnMany", { loans: loans.map((loan) => ({ id: loan.id, expectedVersion: loan.version })), note: form.value.note }, onSaved, onStale);
      }}
    >
      <div className="bulk-bar">
        <strong>{count} selected{units !== loans.length ? `, ${units} units still out` : ""}</strong>
        <label className="bulk-note">
          <span>Note (optional)</span>
          <input type="text" value={form.value.note} onChange={(event) => form.set({ note: event.target.value })} autoComplete="off" />
        </label>
        <button type="submit" className="button small primary" disabled={form.busy}>
          {form.busy ? "Saving…" : `Record ${loans.length === 1 ? "the return" : `all ${loans.length} returns`}`}
        </button>
        <button type="button" className="button small quiet" disabled={form.busy} onClick={() => { form.abandon(); onClear(); }}>
          Clear selection
        </button>
      </div>
      {units !== loans.length && <p className="hint">Everything still out on these loans is recorded as back. If only some of it came back, use Record return on that loan.</p>}
      {form.problem}
    </form>
  );
}
