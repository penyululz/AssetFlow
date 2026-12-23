import { timeZone } from "@/lib/domain/zone";
import { resolveCustom } from "../assets/custom-fields";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { storedPlace, WHOLE_SITE } from "@/lib/domain/whole-site";
import { isIpAddress } from "@/lib/domain/ip";
import { normalizeName, tidyName } from "@/lib/domain/names";
import { formatTag, KINDS, type Kind } from "@/lib/domain/tags";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, validation, type Issue } from "../errors";
import { placesGuard } from "../guards";
import { getItemRow, type ItemRow } from "../assets/inventory";
import { auditPlace, checkPlace } from "../sites/places";
import { auditItemPerson, choosePerson } from "../sites/people";
import { resolveProductType } from "./reference";

const text = (max: number) =>
  z.preprocess(
    (value) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") || undefined : (value ?? undefined)),
    z.string().max(max, `Use ${max} characters or fewer.`).optional(),
  );

/** Like `text`, but blank and null mean "clear it" (null) and not sent means "leave it" (undefined). */
const clearable = (max: number) =>
  z.preprocess(
    (value) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") || null : value),
    z.string().max(max, `Use ${max} characters or fewer.`).nullable().optional(),
  );

const SPEC_FIELDS = ["cpu", "ram", "storage", "gpu", "os", "screen", "network", "other"] as const;

/** Fields shared by adding and editing an item. */
export const detailFields = {
  name: z.string("Enter the item name."),
  quantity: z.number("Enter a whole number.").int("Enter a whole number.").max(1_000_000, "That quantity is too large.").optional(),
  tag: text(40),
  location: text(120),
  brand: clearable(120),
  model: text(120),
  // The institution's own asset number. Unique among live items once spaces and case are ignored.
  assetNumber: clearable(60),
  serial: text(120),
  purchaseDate: z.preprocess(
    (value) => (value === "" ? undefined : (value ?? undefined)),
    z.iso.date("Enter the date as year-month-day.").optional(),
  ),
  notes: z.preprocess((value) => (typeof value === "string" ? value.trim() || undefined : (value ?? undefined)), z.string().max(2000, "Use 2,000 characters or fewer.").optional()),
  teachingUse: text(120),
  coreRole: text(120),
  ipAddress: text(45),
  anydeskId: text(40),
  specs: z.preprocess((value) => value ?? undefined, z.object(Object.fromEntries(SPEC_FIELDS.map((key) => [key, text(200)]))).optional()),
  // Product classification: the most specific level. Blank or null means not recorded; on an edit, leaving it out keeps the current value.
  productTypeId: z.preprocess((value) => (value === "" ? null : value), z.uuid("Choose a product type from the list.").nullable().optional()),
  // The person in charge, from the directory. Blank or null means no one; on an edit, leaving it out keeps the current person.
  personId: z.preprocess((value) => (value === "" ? null : value), z.uuid("Choose a person from the list.").nullable().optional()),
  // Where in its site the item is kept: a place of that site, or "site" for anywhere in the site (no fixed place).
  // Blank or null means not recorded; on an edit, leaving it out keeps the current place.
  placeId: z.preprocess((value) => (value === "" ? null : value), z.union([z.literal(WHOLE_SITE), z.uuid("Choose a place from the list.")], { error: "Choose a place from the list." }).nullable().optional()),
  // Answers to the custom fields of its product type, keyed by field ID. On an edit, leaving it out keeps what is stored.
  custom: z.preprocess((value) => value ?? undefined, z.record(z.string(), z.unknown()).optional()),
};

const shape = z.object({
  labId: z.uuid("Choose a site."),
  kind: z.enum(KINDS, "Choose equipment, tool or supply."),
  tracking: z.enum(["individual", "group"], "Choose one individual asset or a grouped quantity.").optional(),
  stockUnit: text(30),
  // For a record of something the lab already had: the date from which the lab says it has had it.
  inLabSince: z.preprocess((value) => (value === "" ? undefined : (value ?? undefined)), z.iso.date("Enter the date as year-month-day.").optional()),
  ...detailFields,
});

/** Zod issues as field issues, first message per field. */
export function fieldIssues(error: z.ZodError): Issue[] {
  const seen = new Set<string>();
  const issues: Issue[] = [];
  for (const issue of error.issues) {
    const path = issue.path.join(".") || "form";
    if (!seen.has(path)) issues.push({ path, message: issue.message });
    seen.add(path);
  }
  return issues;
}

export type ItemCreateInput = Omit<z.infer<typeof shape>, "tracking" | "quantity" | "specs"> & {
  name: string;
  tracking: "individual" | "group" | "stock";
  quantity: number;
  specs: Record<string, string> | null;
};

export function parseItemCreate(payload: unknown): ItemCreateInput {
  const parsed = shape.safeParse(payload);
  if (!parsed.success) {
    const seen = new Set<string>();
    const issues: Issue[] = [];
    for (const issue of parsed.error.issues) {
      const path = issue.path.join(".") || "form";
      if (!seen.has(path)) issues.push({ path, message: issue.message });
      seen.add(path);
    }
    throw validation(issues);
  }
  const data = parsed.data;
  const issues: Issue[] = [];
  const name = tidyName(data.name);
  if (!name) issues.push({ path: "name", message: "Enter the item name." });
  else if (name.length > 120) issues.push({ path: "name", message: "Use 120 characters or fewer." });

  let tracking: ItemCreateInput["tracking"];
  let quantity: number;
  if (data.kind === "supply") {
    tracking = "stock";
    quantity = data.quantity ?? -1;
    if (data.quantity === undefined) issues.push({ path: "quantity", message: "Enter the opening quantity. 0 is allowed." });
    else if (data.quantity < 0) issues.push({ path: "quantity", message: "Opening quantity cannot be below 0." });
    if (!data.stockUnit) issues.push({ path: "stockUnit", message: "Choose the stock unit, for example boxes or units." });
  } else if (data.tracking === "group") {
    tracking = "group";
    quantity = data.quantity ?? 0;
    if (quantity < 1) issues.push({ path: "quantity", message: "A grouped quantity must be 1 or more." });
  } else if (data.tracking === "individual") {
    tracking = "individual";
    quantity = 1;
  } else {
    tracking = "individual";
    quantity = 1;
    issues.push({ path: "tracking", message: "Choose one individual asset or a grouped quantity." });
  }
  if (data.ipAddress && !isIpAddress(data.ipAddress)) {
    issues.push({ path: "ipAddress", message: "IP address must be IPv4 or IPv6." });
  }
  if (issues.length) throw validation(issues);

  const specEntries = Object.entries(data.specs ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string");
  return {
    ...data,
    name,
    tracking,
    quantity,
    stockUnit: data.kind === "supply" ? data.stockUnit : undefined,
    specs: specEntries.length ? Object.fromEntries(specEntries) : null,
  };
}

export async function tagOwner(tx: Tx, tag: string) {
  // item_tags holds current and former tags: a tag stays with its first item for good.
  return rows<{ id: string; name: string; lab: string; tag: string }>(
    await tx.execute(sql`
      select i.id, n.name, l.name as lab, i.tag from item_tags r join items i on i.id = r.item_id
      join item_names n on n.id = i.name_id join labs l on l.id = i.lab_id
      where r.tag_lower = lower(${tag})`),
  )[0];
}

/** The live (not archived) item that holds this asset number, spaces and case ignored. Retired and disposed items still hold theirs. */
export async function assetNumberHolder(tx: Tx, assetNumber: string, excludeId?: string): Promise<{ id: string; tag: string; name: string } | null> {
  const exclude = excludeId ? sql`and i.id <> ${excludeId}::uuid` : sql``;
  return (
    rows<{ id: string; tag: string; name: string }>(
      await tx.execute(sql`
        select i.id, i.tag, n.name from items i join item_names n on n.id = i.name_id
        where i.archived_at is null and i.asset_number is not null
          and lower(regexp_replace(i.asset_number, '\\s', '', 'g')) = lower(regexp_replace(${assetNumber}::text, '\\s', '', 'g')) ${exclude}
        limit 1`),
    )[0] ?? null
  );
}

export const assetNumberTaken = (assetNumber: string, holder: { tag: string; name: string }, row?: number): Issue => ({
  path: "assetNumber",
  message: `Asset number ${assetNumber} is already used by ${holder.tag} ${holder.name}.`,
  ...(row === undefined ? {} : { row }),
});

export const duplicateTag = (tag: string, owner?: { name: string; lab: string }) =>
  conflict("DUPLICATE_TAG", `Tag ${tag} is already used. Choose another tag, or leave it blank to get the next one.`, [
    {
      path: "tag",
      message: owner ? `Tag ${tag} is already used by ${owner.name} in ${owner.lab}.` : `Tag ${tag} is already used.`,
    },
  ]);

/** Finds the shared name or creates it. Runs inside the item's transaction, so a failed save leaves no name behind. */
export async function resolveName(tx: Tx, actor: Actor, name: string): Promise<string> {
  const normalized = normalizeName(name);
  for (let attempt = 0; attempt < 2; attempt++) {
    const existing = rows<{ id: string; name: string; archived: boolean }>(
      await tx.execute(sql`select id, name, archived_at is not null as archived from item_names where normalized = ${normalized}`),
    )[0];
    if (existing?.archived) {
      throw conflict("NAME_ARCHIVED", `The name “${existing.name}” is archived, so it cannot be used for a new record.`, [
        { path: "name", message: `“${existing.name}” is archived, so it cannot be used for a new record.` },
      ]);
    }
    if (existing) return existing.id;
    const created = rows<{ id: string }>(
      await tx.execute(sql`
        insert into item_names (name, normalized, created_by) values (${name}, ${normalized}, ${actor.id})
        on conflict (normalized) do nothing returning id`),
    )[0];
    if (created) return created.id;
  }
  throw new Error(`Could not resolve item name ${normalized}`);
}

const typePrefix = async (tx: Tx, productTypeId: string | null) => productTypeId
  ? (rows<{ prefix: string | null }>(await tx.execute(sql`select tag_prefix as prefix from ref_options where id = ${productTypeId} and field = 'product_type'`))[0]?.prefix ?? null)
  : null;

/**
 * The next free tags, to be read and checked before saving. Nothing is reserved: saving names the tags that were shown,
 * and is refused if one has been taken since.
 */
export async function previewTags(tx: Tx, labId: string, kind: Kind, productTypeId: string | null, count: number): Promise<string[]> {
  const lab = rows<{ code: string }>(await tx.execute(sql`select code from labs where id = ${labId}`))[0];
  if (!lab) return [];
  const prefix = await typePrefix(tx, productTypeId);
  const counter = prefix ? `prefix:${prefix}` : kind;
  const last = rows<{ n: number }>(await tx.execute(sql`select last_number as n from tag_counters where lab_id = ${labId} and kind = ${counter}`))[0]?.n ?? 0;
  const tags: string[] = [];
  for (let next = last + 1; tags.length < count && next <= last + count + 500; next++) {
    const candidate = formatTag(lab.code, kind, next, prefix);
    if (!(await tagOwner(tx, candidate))) tags.push(candidate);
  }
  return tags;
}

/**
 * The next free tag in a site. A product type with a tag prefix has its own sequence (L1-PC-001, L1-PC-002),
 * shared by every type with the same prefix; anything else counts on by kind (L1-E-001).
 */
export async function allocateTag(tx: Tx, labId: string, labCode: string, kind: Kind, productTypeId: string | null = null): Promise<string> {
  const prefix = await typePrefix(tx, productTypeId);
  // The counter for a prefix is kept beside the kind counters under its own key. Prefixes are at least two characters, so "prefix:PC" never meets "equipment".
  const counter = prefix ? `prefix:${prefix}` : kind;
  for (let attempt = 0; attempt < 500; attempt++) {
    // The counter row stays locked until commit, so two saves can never draw the same number.
    const next = rows<{ n: number }>(
      await tx.execute(sql`
        insert into tag_counters (lab_id, kind, last_number) values (${labId}, ${counter}, 1)
        on conflict (lab_id, kind) do update set last_number = tag_counters.last_number + 1
        returning last_number as n`),
    )[0]!.n;
    const candidate = formatTag(labCode, kind, next, prefix);
    if (!(await tagOwner(tx, candidate))) return candidate;
  }
  throw new Error(`No free tag found for site ${labCode} ${prefix ?? kind}`);
}

export async function runItemCreate(tx: Tx, actor: Actor, input: ItemCreateInput): Promise<{ item: ItemRow }> {
  const lab = rows<{ id: string; code: string; archived: boolean }>(
    await tx.execute(sql`select id, code, archived_at is not null as archived from labs where id = ${input.labId}`),
  )[0];
  if (!lab || lab.archived) throw validation([{ path: "labId", message: "Choose a site." }]);

  if (input.assetNumber) {
    const holder = await assetNumberHolder(tx, input.assetNumber);
    if (holder) throw validation([assetNumberTaken(input.assetNumber, holder)]);
  }
  const nameId = await resolveName(tx, actor, input.name);
  const productTypeId = await resolveProductType(tx, input.productTypeId, null);
  if (input.inLabSince) {
    const today = rows<{ ok: boolean }>(await tx.execute(sql`select ${input.inLabSince}::date <= (now() at time zone ${timeZone()})::date as ok`))[0]!;
    if (!today.ok) throw validation([{ path: "inLabSince", message: "That date is in the future." }]);
  }
  const custom = await resolveCustom(tx, productTypeId, input.custom ?? {}, null);
  const person = input.personId ? await choosePerson(tx, input.personId) : null;
  const choice = input.placeId ?? null;
  const { placeId, wholeSite } = storedPlace(choice);
  if (placeId) {
    await placesGuard(tx);
    await checkPlace(tx, placeId, lab.id);
  }

  let tag: string;
  if (input.tag) {
    const owner = await tagOwner(tx, input.tag);
    if (owner) throw duplicateTag(input.tag, owner);
    tag = input.tag;
  } else {
    tag = await allocateTag(tx, lab.id, lab.code, input.kind, productTypeId);
  }

  const created = rows<{ id: string }>(
    await tx.execute(sql`
      insert into items (lab_id, name_id, kind, tracking, quantity, stock_unit, tag, location, brand, model, serial, asset_number,
        purchase_date, notes, teaching_use, core_role, specs, ip_address, anydesk_id, product_type_id, custom, in_lab_since, place_id, whole_site, person_id, created_by)
      values (${lab.id}, ${nameId}, ${input.kind}, ${input.tracking}, ${input.quantity}, ${input.stockUnit ?? null}, ${tag},
        ${input.location ?? null}, ${input.brand ?? null}, ${input.model ?? null}, ${input.serial ?? null}, ${input.assetNumber ?? null}, ${input.purchaseDate ?? null},
        ${input.notes ?? null}, ${input.teachingUse ?? null}, ${input.coreRole ?? null},
        ${input.specs ? JSON.stringify(input.specs) : null}::jsonb, ${input.ipAddress ?? null}, ${input.anydeskId ?? null}, ${productTypeId}, ${custom ? JSON.stringify(custom) : null}::jsonb, ${input.inLabSince ?? null}, ${placeId}, ${wholeSite}, ${person?.id ?? null}, ${actor.id})
      returning id`),
  )[0]!;
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, 'item.create', 'item', ${created.id}, ${lab.id}, ${JSON.stringify({ tag, name: input.name, kind: input.kind, quantity: input.quantity })}::jsonb)`);
  await auditPlace(tx, actor, { id: created.id, labId: lab.id }, null, choice);
  if (person) await auditItemPerson(tx, actor, { id: created.id, labId: lab.id }, { id: null, name: null }, person, null);
  if (input.tracking === "stock") {
    // The ledger starts with the opening quantity, so the balance is always the sum of its movements.
    await tx.execute(sql`insert into stock_movements (item_id, kind, delta, balance_after, actor_id) values (${created.id}, 'opening', ${input.quantity}, ${input.quantity}, ${actor.id})`);
  }
  const item = await getItemRow(tx, created.id);
  if (!item) throw new Error("Created item could not be read back");
  return { item };
}
