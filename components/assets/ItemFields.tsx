"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { read } from "@/lib/client/api";
import { looksLikeComputer, showsItFields } from "@/lib/client/item-kind";
import { useClassification } from "@/lib/client/reference";
import type { Duplicate } from "@/lib/client/types";
import { Icon } from "../ui/Icon";
import { PersonOptions } from "./ItemPersonPanel";
import { PlaceField, RequiredMark } from "../sites/PlaceField";
import { usePeople } from "../sites/PeopleScreen";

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
  brand: string;
  model: string;
  serial: string;
  /** The institution's own number for the item; empty means none. */
  assetNumber: string;
  purchaseDate: string;
  notes: string;
  teachingUse: string;
  coreRole: string;
  ipAddress: string;
  anydeskId: string;
  specs: Record<string, string>;
  /** The chosen product type; empty means not recorded. */
  productTypeId: string;
  /** Answers to the custom fields of the product type, keyed by field ID. */
  custom: Record<string, string>;
  /** The place in the site where it is kept; empty means not recorded. */
  placeId: string;
  /** The person in charge; empty means no one. */
  personId: string;
};

export const emptyDetails = (): DetailValues => ({
  tag: "", location: "", brand: "", model: "", serial: "", assetNumber: "", purchaseDate: "", notes: "", teachingUse: "", coreRole: "", ipAddress: "", anydeskId: "", specs: {}, productTypeId: "", custom: {}, placeId: "", personId: "",
});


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
 * Who is in charge of the item, chosen from the people in charge, for Add item, Edit item and Add multiple.
 * Only active people are offered; the item's own person stays listed, marked inactive, if they have since been made inactive.
 */
export function PersonField({ value, onChange, fieldId, error, current }: { value: string; onChange: (personId: string) => void; fieldId: (path: string) => string; error?: string; current?: { id: string; name: string; active: boolean } | null }) {
  const { people } = usePeople();
  const id = fieldId("personId");
  return (
    <div className="field">
      <label className="label" htmlFor={id}>
        Person in charge (optional)
      </label>
      <select id={id} value={value} onChange={(event) => onChange(event.target.value)} disabled={!people} aria-invalid={Boolean(error)} aria-describedby={[`${id}-hint`, error ? `${id}-error` : null].filter(Boolean).join(" ")}>
        <PersonOptions people={people ?? []} current={current ?? null} />
      </select>
      <span className="hint" id={`${id}-hint`}>
        <Link href="/people">Manage people in charge</Link>
      </span>
      {error && (
        <span className="field-error" id={`${id}-error`}>
          <Icon name="warning" size={16} />
          {error}
        </span>
      )}
    </div>
  );
}

/**
 * What the item is and where it is kept: product type, its custom fields, the place and the spot within it.
 * Shared by Add item, Edit item and Add multiple. Add item and Add multiple require the type and the place.
 */
export function PlacementFields({
  values,
  onChange,
  labId,
  fieldId,
  issueFor,
  required,
  canAddPlace,
}: {
  values: Pick<DetailValues, "productTypeId" | "custom" | "placeId" | "location">;
  onChange: (patch: Partial<DetailValues>) => void;
  labId: string;
  fieldId: (path: string) => string;
  issueFor: (path: string) => string | undefined;
  required: boolean;
  canAddPlace: boolean;
}) {
  return (
    <div className="stack">
      <ClassificationFields productTypeId={values.productTypeId} onChange={(productTypeId) => onChange({ productTypeId })} fieldId={fieldId} error={issueFor("productTypeId")} required={required} />
      <CustomFieldInputs productTypeId={values.productTypeId} values={values.custom} onChange={(custom) => onChange({ custom })} fieldId={fieldId} issueFor={issueFor} />
      <PlaceField labId={labId} value={values.placeId} onChange={(placeId) => onChange({ placeId })} fieldId={fieldId} error={issueFor("placeId")} required={required} canAdd={canAddPlace} />
      <TextField id={fieldId("location")} label="Spot (optional)" hint="For example Row A or bench 3." value={values.location} onChange={(location) => onChange({ location })} error={issueFor("location")} />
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
  kind,
  name,
  tagHint,
  currentPerson,
}: {
  values: DetailValues;
  onChange: (patch: Partial<DetailValues>) => void;
  fieldId: (path: string) => string;
  issueFor: (path: string) => string | undefined;
  excludeId?: string;
  /** Equipment, tool or supply, and the item's name: together with the product type they decide whether the IT-only fields are shown. */
  kind: string;
  name: string;
  tagHint: string;
  /** The item's person in charge as saved, so they stay listed after being made inactive. */
  currentPerson?: { id: string; name: string; active: boolean } | null;
}) {
  const classification = useClassification();
  const [duplicates, setDuplicates] = useState<Duplicate[]>([]);
  const [specsOpen, setSpecsOpen] = useState(false);
  const { serial, ipAddress, anydeskId } = values;

  useEffect(() => {
    if (!serial.trim() && !ipAddress.trim() && !anydeskId.trim()) {
      setDuplicates([]);
      return;
    }
    let current = true; // an answer about values that have changed since is ignored
    const timer = setTimeout(() => {
      const query = new URLSearchParams({ serial, ip: ipAddress, anydesk: anydeskId, exclude: excludeId ?? "" });
      read<{ duplicates: Duplicate[] }>(`/api/duplicates?${query}`, { timeoutMs: 5_000 })
        .then((result) => { if (current) setDuplicates(result.duplicates); })
        .catch(() => undefined); // a hint that cannot load is simply not shown
    }, 400);
    return () => { current = false; clearTimeout(timer); };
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
  const hasSpecs = Object.values(values.specs).some(Boolean);
  // IP address, AnyDesk ID and specifications belong to IT equipment; anything already typed or stored stays shown.
  const itFields = showsItFields({ kind, name, productTypeId: values.productTypeId, stored: Boolean(ipAddress.trim() || anydeskId.trim() || hasSpecs) }, classification);
  const showSpecs = itFields && ((kind === "equipment" && looksLikeComputer(name)) || specsOpen || hasSpecs);

  return (
    <div className="stack">
      <TextField id={fieldId("tag")} label="Tag" hint={tagHint} mono value={values.tag} onChange={(tag) => onChange({ tag })} error={issueFor("tag")} />
      <TextField id={fieldId("brand")} label="Brand" value={values.brand} onChange={(brand) => onChange({ brand })} error={issueFor("brand")} />
      <TextField id={fieldId("model")} label="Model" value={values.model} onChange={(model) => onChange({ model })} error={issueFor("model")} />
      <TextField id={fieldId("serial")} label="Serial number" value={values.serial} onChange={(next) => onChange({ serial: next })} error={issueFor("serial")} notice={notice("serial")} />
      <TextField id={fieldId("assetNumber")} label="Asset number (optional)" hint="Your organisation's own number, for example HQ-ICT-001. Capitals and spaces do not matter." mono value={values.assetNumber} onChange={(assetNumber) => onChange({ assetNumber })} error={issueFor("assetNumber")} />
      {/* A supply is counted, not looked after by a person. */}
      {kind !== "supply" && <PersonField value={values.personId} onChange={(personId) => onChange({ personId })} fieldId={fieldId} error={issueFor("personId")} current={currentPerson} />}
      <TextField id={fieldId("purchaseDate")} label="Purchase date" type="date" value={values.purchaseDate} onChange={(purchaseDate) => onChange({ purchaseDate })} error={issueFor("purchaseDate")} />
      {itFields && (
        <>
          <TextField id={fieldId("ipAddress")} label="IP address" hint="IPv4 or IPv6, for example 10.1.2.30." value={values.ipAddress} onChange={(next) => onChange({ ipAddress: next })} error={issueFor("ipAddress")} notice={notice("ipAddress")} />
          <TextField id={fieldId("anydeskId")} label="AnyDesk ID" hint="The number shown in AnyDesk on that computer." value={values.anydeskId} onChange={(next) => onChange({ anydeskId: next })} error={issueFor("anydeskId")} notice={notice("anydeskId")} />
        </>
      )}
      <TextField id={fieldId("teachingUse")} label="Used for" hint="For example staff training, deliveries or site work." value={values.teachingUse} onChange={(teachingUse) => onChange({ teachingUse })} error={issueFor("teachingUse")} />
      <TextField id={fieldId("coreRole")} label="Main role" hint="For example delivery van, backup generator or file server." value={values.coreRole} onChange={(coreRole) => onChange({ coreRole })} error={issueFor("coreRole")} />
      {!itFields ? null : showSpecs ? (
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

/**
 * Product group, then category, then product type. Choosing a parent narrows the next list;
 * changing a parent clears a choice that no longer belongs under it, and says so.
 */
export function ClassificationFields({ productTypeId, onChange, fieldId, error, required = false }: { productTypeId: string; onChange: (productTypeId: string) => void; fieldId: (path: string) => string; error?: string; required?: boolean }) {
  const reference = useClassification();
  const [groupId, setGroupId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [cleared, setCleared] = useState<string | null>(null);

  // Show the saved type's ancestors once the lists arrive.
  useEffect(() => {
    if (!reference || !productTypeId) return;
    const type = reference.types.find((option) => option.id === productTypeId);
    const category = reference.categories.find((option) => option.id === type?.parentId);
    if (category) {
      setCategoryId(category.id);
      setGroupId(category.parentId ?? "");
    }
  }, [reference, productTypeId]);

  if (!reference) return null;
  const usable = (option: { archived: boolean; id: string }, current: string) => !option.archived || option.id === current;
  const categories = reference.categories.filter((option) => option.parentId === groupId && usable(option, categoryId));
  const types = reference.types.filter((option) => option.parentId === categoryId && usable(option, productTypeId));
  const dropType = (reason: string) => {
    if (productTypeId) {
      setCleared(reason);
      onChange("");
    }
  };

  return (
    <fieldset className="field classification">
      <legend className="label">What kind of product is it?</legend>
      <div className="form-grid">
        <div className="field">
          <label className="label" htmlFor={fieldId("productGroup")}>
            Product group
          </label>
          <select
            id={fieldId("productGroup")}
            value={groupId}
            onChange={(event) => {
              setGroupId(event.target.value);
              setCategoryId("");
              dropType("The product type was cleared because the group changed.");
            }}
          >
            <option value="">Not recorded</option>
            {reference.groups.filter((option) => usable(option, groupId)).map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="label" htmlFor={fieldId("productCategory")}>
            Category
          </label>
          <select
            id={fieldId("productCategory")}
            value={categoryId}
            disabled={!groupId}
            onChange={(event) => {
              setCategoryId(event.target.value);
              dropType("The product type was cleared because the category changed.");
            }}
          >
            <option value="">{groupId ? "Not recorded" : "Choose a group first"}</option>
            {categories.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="label" htmlFor={fieldId("productTypeId")}>
            Product type
            {required && <RequiredMark />}
          </label>
          <select
            id={fieldId("productTypeId")}
            value={productTypeId}
            disabled={!categoryId}
            aria-required={required || undefined}
            aria-invalid={Boolean(error)}
            aria-describedby={fieldId("productTypeId-note")}
            onChange={(event) => {
              setCleared(null);
              onChange(event.target.value);
            }}
          >
            <option value="">{categoryId ? "Not recorded" : "Choose a category first"}</option>
            {types.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
                {option.archived ? " (archived)" : ""}
              </option>
            ))}
          </select>
        </div>
      </div>
      <span id={fieldId("productTypeId-note")} className={error ? "field-error" : "hint"} role="status">
        {error ?? cleared ?? (required ? "Required. It describes what the item is." : productTypeId ? "It describes what the item is, separately from how it is tracked or its condition." : "Not recorded yet. It describes what the item is.")}
      </span>
    </fieldset>
  );
}

type CustomFieldDef = { id: string; label: string; kind: "text" | "number" | "whole" | "date" | "yes_no" | "choice"; choices: string[]; required: boolean; scope: string };

/** The extra fields defined for the chosen product type. Nothing is shown when there are none. */
export function CustomFieldInputs({ productTypeId, values, onChange, fieldId, issueFor }: { productTypeId: string; values: Record<string, string>; onChange: (custom: Record<string, string>) => void; fieldId: (path: string) => string; issueFor: (path: string) => string | undefined }) {
  const [fields, setFields] = useState<CustomFieldDef[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!productTypeId) {
      setFields([]);
      return;
    }
    let cancelled = false;
    setFailed(false);
    read<{ fields: CustomFieldDef[] }>(`/api/custom-fields?type=${productTypeId}`)
      .then((result) => !cancelled && setFields(result.fields))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [productTypeId]);
  if (failed) return <p className="hint" role="status">The extra fields for this product type could not be loaded. What is already recorded in them is kept.</p>;
  if (fields.length === 0) return null;
  const set = (id: string, value: string) => onChange({ ...values, [id]: value });
  return (
    <fieldset className="field" data-testid="custom-fields">
      <legend className="label">More about this kind of item</legend>
      <div className="stack">
        {fields.map((field) => {
          const id = fieldId(`custom.${field.id}`);
          const error = issueFor(`custom.${field.id}`);
          const value = values[field.id] ?? "";
          const label = field.required ? field.label : `${field.label} (optional)`;
          if (field.kind === "text" || field.kind === "number" || field.kind === "whole" || field.kind === "date")
            return <TextField key={field.id} id={id} label={label} type={field.kind === "date" ? "date" : undefined} value={value} onChange={(next) => set(field.id, next)} error={error} />;
          const options = field.kind === "yes_no" ? [["yes", "Yes"], ["no", "No"]] : field.choices.map((choice) => [choice, choice]);
          return (
            <div className="field" key={field.id}>
              <label className="label" htmlFor={id}>
                {label}
              </label>
              <select id={id} value={value} onChange={(event) => set(field.id, event.target.value)} aria-invalid={Boolean(error) || undefined}>
                <option value="">Not recorded</option>
                {options.map(([key, text]) => (
                  <option key={key} value={key}>
                    {text}
                  </option>
                ))}
              </select>
              {error && <span className="field-error">{error}</span>}
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}