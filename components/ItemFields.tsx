"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { read } from "@/lib/client/api";
import type { Duplicate } from "@/lib/client/types";
import { Icon } from "./Icon";

export const SPEC_FIELDS: [string, string][] = [
  ["cpu", "Processor"],
  ["ram", "Memory"],
  ["storage", "Storage"],
  ["gpu", "Graphics"],
  ["os", "Operating system"],
  ["screen", "Screen"],
  ["network", "Network"],
  ["other", "Other"],
];

export type DetailValues = {
  tag: string;
  location: string;
  model: string;
  serial: string;
  purchaseDate: string;
  notes: string;
  teachingUse: string;
  coreRole: string;
  ipAddress: string;
  anydeskId: string;
  specs: Record<string, string>;
};

export const emptyDetails = (): DetailValues => ({
  tag: "", location: "", model: "", serial: "", purchaseDate: "", notes: "", teachingUse: "", coreRole: "", ipAddress: "", anydeskId: "", specs: {},
});

/** True when the name reads like a computer, so its specification fields are offered without asking. */
export const looksLikeComputer = (name: string) => /\b(pc|computer|laptop|notebook|desktop|server|workstation|imac|macbook|chromebook)\b/i.test(name);

export function Stepper({ id, value, min, onChange, describedBy, invalid }: { id: string; value: number; min: number; onChange: (value: number) => void; describedBy?: string; invalid?: boolean }) {
  const clamp = (next: number) => onChange(Math.max(min, Math.min(1_000_000, Math.trunc(Number.isFinite(next) ? next : min))));
  return (
    <div className="stepper">
      <button type="button" className="button" onClick={() => clamp(value - 1)} aria-label="One fewer" disabled={value <= min}>
        −
      </button>
      <input id={id} type="number" inputMode="numeric" min={min} step={1} value={value} onChange={(event) => clamp(event.target.valueAsNumber)} aria-describedby={describedBy} aria-invalid={invalid} />
      <button type="button" className="button" onClick={() => clamp(value + 1)} aria-label="One more">
        +
      </button>
    </div>
  );
}

export function TextField(props: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  type?: string;
  mono?: boolean;
  error?: string;
  /** Shown under the field as a warning that does not stop saving. */
  notice?: ReactNode;
}) {
  const describedBy = [props.error ? `${props.id}-error` : null, props.hint ? `${props.id}-hint` : null, props.notice ? `${props.id}-notice` : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className="field">
      <label className="label" htmlFor={props.id}>
        {props.label}
      </label>
      <input
        id={props.id}
        type={props.type ?? "text"}
        className={props.mono ? "mono" : undefined}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        autoComplete="off"
        aria-invalid={Boolean(props.error)}
        aria-describedby={describedBy}
      />
      {props.hint && (
        <span className="hint" id={`${props.id}-hint`}>
          {props.hint}
        </span>
      )}
      {props.notice && (
        <span className="field-notice" id={`${props.id}-notice`} role="status">
          <Icon name="info" size={16} />
          <span>{props.notice}</span>
        </span>
      )}
      {props.error && (
        <span className="field-error" id={`${props.id}-error`}>
          <Icon name="warning" size={16} />
          {props.error}
        </span>
      )}
    </div>
  );
}

/**
 * The optional details of an item, shared by Add item and Edit item.
 * Serial, IP address and AnyDesk ID are checked against existing items while typing;
 * a match is shown as a hint and never blocks the save.
 */
export function OptionalFields({
  values,
  onChange,
  fieldId,
  issueFor,
  excludeId,
  suggestSpecs,
  tagHint,
}: {
  values: DetailValues;
  onChange: (patch: Partial<DetailValues>) => void;
  fieldId: (path: string) => string;
  issueFor: (path: string) => string | undefined;
  excludeId?: string;
  suggestSpecs: boolean;
  tagHint: string;
}) {
  const [duplicates, setDuplicates] = useState<Duplicate[]>([]);
  const [specsOpen, setSpecsOpen] = useState(false);
  const { serial, ipAddress, anydeskId } = values;

  useEffect(() => {
    if (!serial.trim() && !ipAddress.trim() && !anydeskId.trim()) {
      setDuplicates([]);
      return;
    }
    const timer = setTimeout(() => {
      const query = new URLSearchParams({ serial, ip: ipAddress, anydesk: anydeskId, exclude: excludeId ?? "" });
      read<{ duplicates: Duplicate[] }>(`/api/duplicates?${query}`, { timeoutMs: 5_000 })
        .then((result) => setDuplicates(result.duplicates))
        .catch(() => undefined); // a hint that cannot load is simply not shown
    }, 400);
    return () => clearTimeout(timer);
  }, [serial, ipAddress, anydeskId, excludeId]);

  const notice = (field: Duplicate["field"]) => {
    const hit = duplicates.find((entry) => entry.field === field);
    if (!hit) return undefined;
    return (
      <>
        Already used by {hit.name} <span className="tag small">{hit.tag}</span> in {hit.labName}.{" "}
        {hit.id && <Link href={`/inventory/${hit.id}`}>Open it</Link>}
      </>
    );
  };
  const showSpecs = suggestSpecs || specsOpen || Object.values(values.specs).some(Boolean);

  return (
    <div className="stack">
      <TextField id={fieldId("tag")} label="Tag" hint={tagHint} mono value={values.tag} onChange={(tag) => onChange({ tag })} error={issueFor("tag")} />
      <TextField id={fieldId("location")} label="Location" hint="Where in the lab, for example Row A or the store cupboard." value={values.location} onChange={(location) => onChange({ location })} error={issueFor("location")} />
      <TextField id={fieldId("model")} label="Model" value={values.model} onChange={(model) => onChange({ model })} error={issueFor("model")} />
      <TextField id={fieldId("serial")} label="Serial number" value={values.serial} onChange={(next) => onChange({ serial: next })} error={issueFor("serial")} notice={notice("serial")} />
      <TextField id={fieldId("purchaseDate")} label="Purchase date" type="date" value={values.purchaseDate} onChange={(purchaseDate) => onChange({ purchaseDate })} error={issueFor("purchaseDate")} />
      <TextField id={fieldId("ipAddress")} label="IP address" hint="IPv4 or IPv6, for example 10.1.2.30." value={values.ipAddress} onChange={(next) => onChange({ ipAddress: next })} error={issueFor("ipAddress")} notice={notice("ipAddress")} />
      <TextField id={fieldId("anydeskId")} label="AnyDesk ID" hint="The number shown in AnyDesk on that computer." value={values.anydeskId} onChange={(next) => onChange({ anydeskId: next })} error={issueFor("anydeskId")} notice={notice("anydeskId")} />
      <TextField id={fieldId("teachingUse")} label="Teaching use" hint="For example Year 2 networking practicals." value={values.teachingUse} onChange={(teachingUse) => onChange({ teachingUse })} error={issueFor("teachingUse")} />
      <TextField id={fieldId("coreRole")} label="Core-system role" hint="For example network switch, UPS or instructor PC." value={values.coreRole} onChange={(coreRole) => onChange({ coreRole })} error={issueFor("coreRole")} />
      {showSpecs ? (
        <fieldset className="field">
          <legend className="label">Computer specifications</legend>
          <div className="spec-grid">
            {SPEC_FIELDS.map(([key, label]) => (
              <TextField key={key} id={fieldId(`specs.${key}`)} label={label} value={values.specs[key] ?? ""} onChange={(value) => onChange({ specs: { ...values.specs, [key]: value } })} error={issueFor(`specs.${key}`)} />
            ))}
          </div>
        </fieldset>
      ) : (
        <button type="button" className="button quiet start" onClick={() => setSpecsOpen(true)}>
          <Icon name="monitor" /> Add computer specifications
        </button>
      )}
      <div className="field">
        <label className="label" htmlFor={fieldId("notes")}>
          Notes
        </label>
        <textarea id={fieldId("notes")} rows={3} value={values.notes} onChange={(event) => onChange({ notes: event.target.value })} />
        {issueFor("notes") && <span className="field-error">{issueFor("notes")}</span>}
      </div>
    </div>
  );
}
