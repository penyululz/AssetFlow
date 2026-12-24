/**
 * What an import of somebody's own list would do, worked out before anything is saved.
 *
 * The same plan is used by the check the person reviews and by the import itself, so what was shown is what is done.
 * Three things can happen to a row: it becomes a record; it becomes a record with some of its values kept in the
 * notes, because they do not fit their field; or it is left out, with the reason. No value is dropped without a word.
 */
import { sql } from "drizzle-orm";
import {
  dateFrom, dateOrderOf, headingRowOf, kindFrom, moneyFrom, NEW_SITE, quantityFrom, SLASHED, textFrom,
  type ListCheck, type ListField, type ListKind, type ListNote, type ListSettings, type ListTab,
} from "@/lib/domain/asset-list";
import { isIpAddress } from "@/lib/domain/ip";
import { normalizeName, tidyName } from "@/lib/domain/names";
import { WHOLE_SITE, WHOLE_SITE_LABEL } from "@/lib/domain/whole-site";
import { parseItemCreate } from "../actions/item-create";
import { rows, type Tx } from "../db";
import { AppError, validation } from "../errors";
import { cellKey, type CellValue, type Grid } from "./workbook-load";
import { productTypeOf, type Lists } from "./workbook-map";

const MAX_ROWS = 5000;
const SHOWN = { tabs: 10, rows: 30, columns: 60, text: 80 };
const refuse = (message: string) => new AppError(400, "WORKBOOK_REFUSED", message);
const inOrder = <V>(map: Map<number, V>) => [...map].sort(([a], [b]) => a - b);
const cut = (text: string, most: number) => (text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text);

/** The tabs of a file for the matching screen: the first rows of each, and which row looks like the headings. */
export function listTabs(grids: Grid[]): ListTab[] {
  return grids.filter((grid) => grid.rows.size > 0).slice(0, SHOWN.tabs).map((grid) => {
    const columnCount = [...grid.rows.values()].reduce((most, row) => Math.max(most, ...row.keys()), 0);
    const first = inOrder(grid.rows).slice(0, SHOWN.rows).map(([row, cells]) => ({
      row,
      cells: Array.from({ length: Math.min(columnCount, SHOWN.columns) }, (_, index) => {
        const text = textFrom(cells.get(index + 1));
        return text && cut(text, SHOWN.text);
      }),
    }));
    return { tab: grid.name, rowCount: grid.rows.size, columnCount, headingRow: first[headingRowOf(first.map((row) => row.cells))]!.row, rows: first };
  });
}

export type PlannedRow = {
  row: number;
  /** What to call the row when something is said about it. */
  item: string;
  name: string;
  /** The word in the Site column; null for the site chosen for the whole list. */
  siteWord: string | null;
  place: string | null;
  /** The heading of its room, for the notes when the list's words for it fit more than one room. */
  placeHeading: string | null;
  person: string | null;
  typeWord: string | null;
  typeLabel: string | null;
  kind: ListKind;
  quantity: number;
  /** What item.create is given, without its site, room and person. */
  create: Record<string, unknown>;
  purchase: { supplier: string | null; unitCost: string | null; currency: string | null } | null;
  warrantyEnd: string | null;
  /** Values that could not be used, in the list's own words. */
  notices: string[];
  /** Why no record can be made of it. */
  left: string | null;
};

const NOBODY = new Set(["unassigned", "not assigned", "nobody", "no one", "available", "spare"]);
const SIGNS: [string, string][] = [["€", "EUR"], ["£", "GBP"], ["₹", "INR"], ["₱", "PHP"], ["฿", "THB"], ["₫", "VND"], ["₩", "KRW"]];
/** The currency a price names itself, when it names one for certain. "RM" and "$" do not say which country's. */
const namedCurrency = (value: CellValue | undefined) => {
  if (typeof value !== "string") return null;
  return /(?:^|[^A-Za-z])([A-Z]{3})(?![A-Za-z])/.exec(value)?.[1] ?? SIGNS.find(([sign]) => value.includes(sign))?.[1] ?? null;
};

/** Names that only inactive people have: nobody can be put in charge under one of them. */
export async function inactiveNames(tx: Tx): Promise<Set<string>> {
  const people = rows<{ name: string; active: boolean }>(await tx.execute(sql`select name, active from people`));
  const active = new Set(people.filter((person) => person.active).map((person) => normalizeName(person.name)));
  return new Set(people.map((person) => normalizeName(person.name)).filter((name) => !active.has(name)));
}

/** Every row of the list under its headings, as it would be recorded. Rows with nothing in them are passed over. */
export function planRows(grid: Grid, settings: ListSettings, lists: Lists, inactive: Set<string>): PlannedRow[] {
  const headings = grid.rows.get(settings.headingRow);
  if (!headings) throw refuse(`Row ${settings.headingRow} of ${grid.name} is empty, so it cannot hold the headings. Read the file again.`);
  const at = new Map<ListField, number>();
  const kept: number[] = [];
  for (const [column, field] of Object.entries(settings.columns)) {
    if (field === "keep") kept.push(Number(column));
    else if (field !== "skip") at.set(field, Number(column));
  }
  const used = [...at.values(), ...kept];
  const headingOf = (column: number) => cut(textFrom(headings.get(column)) ?? `Column ${column}`, 60);
  const typeById = new Map(lists.productTypes.map((choice) => [choice.id, choice]));

  const planned: PlannedRow[] = [];
  for (const [number, cells] of inOrder(grid.rows)) {
    if (number <= settings.headingRow) continue;
    const text = (column: number) => textFrom(cells.get(column));
    if (used.every((column) => text(column) === null)) continue;
    // A long printed list repeats its headings on every page.
    if (used.every((column) => text(column) === textFrom(headings.get(column)))) continue;
    if (planned.length >= MAX_ROWS) throw refuse(`This list has more than ${MAX_ROWS.toLocaleString("en-GB")} rows. Split it into smaller files.`);

    const raw = (field: ListField) => (at.has(field) ? cells.get(at.get(field)!) : undefined);
    const said = (field: ListField) => (at.has(field) ? text(at.get(field)!) : null);
    const notices: string[] = [];
    const keep: string[] = [];
    const inNotes = (field: ListField, message: string | null) => {
      const heading = headingOf(at.get(field)!);
      if (message) notices.push(`${heading} “${cut(said(field)!, 60)}” ${message}. What the list says is kept in the notes.`);
      keep.push(`${heading}: ${said(field)}`);
      return undefined;
    };
    /** A text for a field that holds at most `most` characters. */
    const fits = (field: ListField, most: number) => {
      const value = said(field);
      return value === null ? undefined : value.length <= most ? value : inNotes(field, `is longer than ${most} characters`);
    };

    const brand = said("brand");
    const typeWord = said("type");
    const fullName = said("name") ?? ([brand, said("model")].filter(Boolean).join(" ") || typeWord);
    const entry: PlannedRow = {
      row: number, item: cut(fullName ?? said("tag") ?? said("serial") ?? `Row ${number}`, 120), name: "", siteWord: said("site"), place: null, placeHeading: null, person: null, typeWord, typeLabel: null,
      kind: settings.kind, quantity: 1, create: {}, purchase: null, warrantyEnd: null, notices, left: null,
    };
    planned.push(entry);
    // One cell merged across the whole list is a heading between two parts of it ("ROOM 2"), not a thing.
    const filled = [...cells.keys()];
    if (filled.length > 2 && filled.filter((column) => !grid.aliases.has(cellKey(number, column))).length === 1) {
      entry.left = "It is one cell merged across the list, so it was read as a heading.";
      continue;
    }
    if (!fullName) {
      entry.left = "It has no item name.";
      continue;
    }
    if (fullName.length > 120) {
      entry.name = cut(tidyName(fullName), 120);
      notices.push("The item name is longer than 120 characters. It is shortened, and kept whole in the notes.");
      keep.push(`${said("name") ? headingOf(at.get("name")!) : "Item name"}: ${fullName}`);
    } else entry.name = tidyName(fullName);

    // What sort of thing: the row's own Kind, or a category that is one of those words, or what was chosen for the list.
    const kindWord = said("kind");
    entry.kind = kindFrom(kindWord) ?? kindFrom(typeWord) ?? settings.kind;
    if (kindWord && !kindFrom(kindWord)) inNotes("kind", null);
    const supply = entry.kind === "supply";
    const chosenType = typeWord ? typeById.get(settings.types[normalizeName(typeWord)] ?? "") : undefined;
    const type = chosenType ?? productTypeOf(typeWord, lists, entry.name)?.choice;
    entry.typeLabel = type?.label ?? null;
    if (typeWord && !(chosenType || productTypeOf(typeWord, lists)) && kindFrom(typeWord) === null) inNotes("type", null);

    const quantity = said("quantity") === null ? null : quantityFrom(raw("quantity"));
    if (supply && quantity === null) {
      entry.left = said("quantity") === null ? "It is a supply without a quantity. Enter how many there are; 0 is allowed." : `It is a supply, and its quantity “${cut(said("quantity")!, 40)}” is not a whole number.`;
      continue;
    }
    if (!supply && quantity === 0) {
      entry.left = "Its quantity is 0.";
      continue;
    }
    if (quantity === null && said("quantity") !== null) inNotes("quantity", "is not a whole number, so it is recorded as 1");
    entry.quantity = quantity ?? 1;

    const person = said("person");
    if (person && !NOBODY.has(normalizeName(person))) {
      if (supply) inNotes("person", null); // a supply has nobody in charge
      else if (inactive.has(normalizeName(person))) inNotes("person", "is an inactive person, so nobody is put in charge");
      else entry.person = fits("person", 120) ?? null;
    }
    entry.place = said("place");
    if (entry.place) entry.placeHeading = headingOf(at.get("place")!);

    const purchaseDate = said("purchaseDate") === null ? null : dateFrom(raw("purchaseDate"), settings.dates);
    if (said("purchaseDate") !== null && !purchaseDate) inNotes("purchaseDate", "is not a full date");
    const ownCurrency = said("currency");
    const currency = ownCurrency ? (/^[A-Za-z]{3}$/.test(ownCurrency) ? ownCurrency.toUpperCase() : null) : settings.currency;
    let unitCost = said("cost") === null ? null : moneyFrom(raw("cost"));
    const named = namedCurrency(raw("cost"));
    if (said("cost") !== null && (!unitCost || !currency || (named && named !== currency))) {
      inNotes("cost", `is not a price in ${currency ?? "a known currency"}`);
      if (ownCurrency) inNotes("currency", null);
      unitCost = null;
    } else if (unitCost && supply) {
      keep.push(`${headingOf(at.get("cost")!)}: ${currency} ${unitCost}`);
      unitCost = null;
    }
    const supplier = said("supplier") === null || supply ? null : (fits("supplier", 160) ?? null);
    if (supply && said("supplier")) inNotes("supplier", null);
    const warrantyEnd = said("warrantyEnd") === null ? null : dateFrom(raw("warrantyEnd"), settings.dates);
    if (said("warrantyEnd") !== null && (!warrantyEnd || supply)) inNotes("warrantyEnd", supply ? null : "is not a full date");
    entry.warrantyEnd = supply ? null : warrantyEnd;
    if (unitCost || supplier) entry.purchase = { supplier, unitCost, currency: unitCost ? currency : null };

    const ip = said("ipAddress");
    const create: Record<string, unknown> = {
      kind: entry.kind, name: entry.name, tracking: supply ? undefined : entry.quantity > 1 ? "group" : "individual", quantity: entry.quantity,
      stockUnit: supply ? (fits("unit", 30) ?? "units") : undefined,
      tag: fits("tag", 40), assetNumber: fits("assetNumber", 60), serial: fits("serial", 120), brand: fits("brand", 120), model: fits("model", 120), location: fits("location", 120),
      productTypeId: type?.id, purchaseDate: purchaseDate ?? undefined,
      ipAddress: ip === null || isIpAddress(ip) ? (ip ?? undefined) : inNotes("ipAddress", "is not an IP address"),
    };
    if (!supply && said("unit")) inNotes("unit", null);
    for (const column of kept) if (text(column) !== null) keep.push(`${headingOf(column)}: ${text(column)}`);
    const notes = [said("notes"), ...keep].filter(Boolean).join("\n");
    if (notes.length > 2000) notices.push("Its notes are longer than 2,000 characters, so the end is cut off.");
    entry.create = { ...create, notes: notes ? cut(notes, 2000) : undefined };
    try {
      parseItemCreate({ ...entry.create, labId: "00000000-0000-4000-8000-000000000000" });
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      entry.left = error.issues[0]?.message ?? error.message;
    }
  }
  return planned;
}

/**
 * The order rows are held against the records and added in: those that bring their own tag first. Otherwise a row
 * without one could be given, as the next automatic tag, the very tag a later row of the list carries.
 */
export const addingOrder = (planned: PlannedRow[]) => [...planned.filter((entry) => entry.create.tag), ...planned.filter((entry) => !entry.create.tag)];

/** Whether every date in the list, not only its first rows, agrees with the order chosen for them. */
export function dateDoubtOf(grid: Grid, settings: ListSettings): ListCheck["dateDoubt"] {
  const columns = Object.entries(settings.columns).filter(([, field]) => field === "purchaseDate" || field === "warrantyEnd").map(([column]) => Number(column));
  const values = [...grid.rows].filter(([number]) => number > settings.headingRow).flatMap(([, cells]) => columns.map((column) => cells.get(column) ?? null));
  // Dates such as 2024-04-03 read the same either way, so there is nothing to choose.
  if (!values.some((value) => typeof value === "string" && SLASHED.test(value.trim()))) return null;
  const { order, sure } = dateOrderOf(values);
  return !sure ? "unsure" : order === settings.dates ? null : "other";
}

// ---- rooms --------------------------------------------------------------------

export type KnownPlace = { id: string; parentId: string | null; name: string };
/** What a list's words for a room come to: a room there is, the rooms to make for it (outermost first), or no single answer. */
export function placeIn(places: KnownPlace[], words: string): { wholeSite: true } | { id: string } | { under: string | null; make: string[] } | null {
  if (normalizeName(words) === normalizeName(WHOLE_SITE_LABEL)) return { wholeSite: true };
  const parts = words.split(/\s*[›>]\s*/).map((part) => tidyName(part).slice(0, 80)).filter(Boolean);
  if (parts.length === 0) return null;
  const named = (name: string) => places.filter((place) => normalizeName(place.name) === normalizeName(name));
  if (parts.length === 1) {
    const found = named(parts[0]!);
    const outer = found.find((place) => place.parentId === null);
    if (outer ?? found[0]) return found.length === 1 || outer ? { id: (outer ?? found[0]!).id } : null; // two shelves called "2": nothing says which
    return { under: null, make: parts };
  }
  let under: string | null = null;
  for (const [index, part] of parts.entries()) {
    const next: KnownPlace | undefined = named(part).find((place) => place.parentId === under);
    if (!next) return { under, make: parts.slice(index) };
    under = next.id;
  }
  return { id: under! };
}

// ---- against the records ------------------------------------------------------

export type Site = { id: string; code: string; name: string; archived: boolean };
export const allSites = async (tx: Tx) => rows<Site>(await tx.execute(sql`select id, code, name, archived_at is not null as archived from labs order by archived_at is not null, number`));

/** Which site a row belongs to: one there is, the name of one to add, or why there is none. */
export function siteOf(word: string | null, settings: ListSettings, sites: Site[]): { id: string } | { add: string } | { why: string } {
  if (word === null) return settings.labId ? { id: settings.labId } : settings.newSite ? { add: settings.newSite } : { why: "It names no site." };
  const told = settings.sites[normalizeName(word)];
  if (told && told !== NEW_SITE) return { id: told };
  const same = sites.find((site) => normalizeName(site.name) === normalizeName(word)) ?? sites.find((site) => site.code.toLowerCase() === word.toLowerCase());
  if (same?.archived) return { why: `${same.name} is an archived site. Restore it under Settings, or choose another site for “${word}”.` };
  return same ? { id: same.id } : { add: tidyName(word).slice(0, 80) };
}

/** More than 50 new sites is a column that was taken for the site by mistake, not a list of sites. */
export function refuseManySites(names: string[]) {
  const count = new Set(names.map(normalizeName)).size;
  if (count > 50) throw refuse(`The Site column holds ${count} different names that are not sites here. Check that it is the right column.`);
}
export const squash = (text: string) => text.toLowerCase().replace(/\s+/g, "");
export const nameTaken = (site: string, name: string) => `${site} already has a record called ${name}, and this row has no asset tag, asset number or serial number to tell them apart.`;
export const tagTaken = (tag: string, holder: { name: string; lab: string }) => `Asset tag ${tag} is already used by ${holder.name} at ${holder.lab}.`;
export const numberTaken = (assetNumber: string, holder: { tag: string; name: string }) => `Asset number ${assetNumber} is already used by ${holder.tag} ${holder.name}.`;
export const serialTaken = (serial: string, holder: { tag: string; name: string }) => `Serial number ${serial} is already on ${holder.tag} ${holder.name}.`;

/** A room's names from the outermost inwards. */
function pathOf(places: KnownPlace[], place: KnownPlace): string {
  const outer = places.find((other) => other.id === place.parentId);
  return outer ? `${pathOf(places, outer)} › ${place.name}` : place.name;
}

/** Everything the review says about a list, held against the records as they are now. Reads only. */
export async function checkList(tx: Tx, fileName: string, settings: ListSettings, planned: PlannedRow[], lists: Lists, dateDoubt: ListCheck["dateDoubt"]): Promise<ListCheck> {
  const sites = await allSites(tx);
  const siteName = new Map(sites.map((site) => [site.id, site.name]));
  const tags = new Map(rows<{ tag: string; name: string; lab: string }>(await tx.execute(sql`
    select r.tag_lower as tag, n.name, l.name as lab from item_tags r join items i on i.id = r.item_id join item_names n on n.id = i.name_id join labs l on l.id = i.lab_id`)).map((row) => [row.tag, row]));
  const live = rows<{ tag: string; name: string; normalized: string; lab: string; number: string | null; serial: string | null }>(await tx.execute(sql`
    select i.tag, n.name, n.normalized, i.lab_id as lab, i.asset_number as number, i.serial from items i join item_names n on n.id = i.name_id where i.archived_at is null`));
  const numbers = new Map(live.filter((item) => item.number).map((item) => [squash(item.number!), item]));
  const serials = new Map(live.filter((item) => item.serial).map((item) => [squash(item.serial!), item]));
  const names = new Set(live.map((item) => `${item.lab} ${item.normalized}`));
  const people = new Set(rows<{ name: string }>(await tx.execute(sql`select name from people`)).map((person) => normalizeName(person.name)));
  const places = new Map<string, KnownPlace[]>();
  for (const place of rows<KnownPlace & { labId: string }>(await tx.execute(sql`select id, lab_id as "labId", parent_id as "parentId", name from places where archived_at is null`))) places.set(place.labId, [...(places.get(place.labId) ?? []), place]);

  const skipped: ListNote[] = [];
  const notices: ListNote[] = [];
  const words = new Map<string, ListCheck["sites"][number]>();
  const types = new Map<string, ListCheck["types"][number]>();
  const newSites = new Map<string, string>();
  const newPlaces: string[] = [];
  const newPeople = new Map<string, string>();
  const earlier = { tag: new Map<string, number>(), number: new Map<string, number>(), serial: new Map<string, number>() };
  const sample: ListCheck["sample"] = [];
  let add = 0;
  let units = 0;
  let sameName = 0;

  for (const entry of addingOrder(planned)) {
    const site = siteOf(entry.siteWord, settings, sites);
    if (entry.siteWord !== null) {
      const key = normalizeName(entry.siteWord);
      const word = words.get(key) ?? { word: entry.siteWord, rows: 0, labId: "id" in site ? site.id : null };
      words.set(key, { ...word, rows: word.rows + 1 });
    }
    if (entry.typeWord !== null) {
      const key = normalizeName(entry.typeWord);
      const word = types.get(key) ?? { word: entry.typeWord, rows: 0, typeId: null, label: null };
      const told = lists.productTypes.find((choice) => choice.id === settings.types[key]);
      const match = told ?? productTypeOf(entry.typeWord, lists)?.choice;
      types.set(key, { ...word, rows: word.rows + 1, typeId: match?.id ?? null, label: match?.label ?? null });
    }
    const why = entry.left ?? leftOut();
    if (why) {
      skipped.push({ row: entry.row, item: entry.item, message: why });
      continue;
    }
    add++;
    units += entry.quantity;
    const where = site as Exclude<typeof site, { why: string }>;
    if ("add" in where) newSites.set(normalizeName(where.add), newSites.get(normalizeName(where.add)) ?? where.add);
    const siteKey = "id" in where ? where.id : `add:${normalizeName(where.add)}`;
    const siteLabel = "id" in where ? (siteName.get(where.id) ?? "that site") : where.add;
    const said = [...entry.notices];
    if (entry.place) {
      const known = places.get(siteKey) ?? [];
      const found = placeIn(known, entry.place);
      if (!found) said.push(`${entry.placeHeading} “${cut(entry.place, 60)}” is the name of more than one room at ${siteLabel}, so none is chosen. What the list says is kept in the notes.`);
      else if ("make" in found) {
        let under = found.under;
        for (const name of found.make) {
          const made: KnownPlace = { id: `new:${newPlaces.length}`, parentId: under, name };
          known.push(made);
          newPlaces.push(`${siteLabel}: ${pathOf(known, made)}`);
          under = made.id;
        }
        places.set(siteKey, known);
      }
    }
    const person = entry.person && normalizeName(entry.person);
    if (person && !people.has(person) && !newPeople.has(person)) newPeople.set(person, tidyName(entry.person!));
    for (const message of said) notices.push({ row: entry.row, item: entry.item, message });
    const own = entry.create as { tag?: string; assetNumber?: string; serial?: string; stockUnit?: string; purchaseDate?: string; notes?: string };
    sample.push({
      row: entry.row, name: entry.name, tag: own.tag ?? null, assetNumber: own.assetNumber ?? null, kind: entry.kind, quantity: entry.quantity, unit: own.stockUnit ?? null, type: entry.typeLabel,
      site: siteLabel, place: entry.place, person: entry.person, serial: own.serial ?? null,
      purchaseDate: own.purchaseDate ?? null, price: entry.purchase?.unitCost ? `${entry.purchase.currency} ${entry.purchase.unitCost}` : null, supplier: entry.purchase?.supplier ?? null, warrantyEnd: entry.warrantyEnd,
      notes: own.notes ? cut(own.notes, 200) : null,
    });

    /** Why the row is not a new record, held against the records and the rows above it. */
    function leftOut(): string | null {
      if ("why" in site) return site.why;
      const { tag, assetNumber, serial } = entry.create as { tag?: string; assetNumber?: string; serial?: string };
      if (tag) {
        const holder = tags.get(tag.toLowerCase());
        if (holder) return tagTaken(tag, holder);
        const row = earlier.tag.get(tag.toLowerCase());
        if (row) return `Asset tag ${tag} is also on row ${row}. One tag is one asset.`;
      }
      if (assetNumber) {
        const holder = numbers.get(squash(assetNumber));
        if (holder) return numberTaken(assetNumber, holder);
        const row = earlier.number.get(squash(assetNumber));
        if (row) return `Asset number ${assetNumber} is also on row ${row}. One number is one asset.`;
      }
      if (serial && !tag && !assetNumber) {
        const holder = serials.get(squash(serial));
        if (holder) return serialTaken(serial, holder);
        const row = earlier.serial.get(squash(serial));
        if (row) return `Serial number ${serial} is also on row ${row}.`;
      }
      if (!tag && !assetNumber && !serial && !settings.sameName && "id" in site && names.has(`${site.id} ${normalizeName(entry.name)}`)) {
        sameName++;
        return nameTaken(siteName.get(site.id) ?? "That site", entry.name);
      }
      if (tag) earlier.tag.set(tag.toLowerCase(), entry.row);
      if (assetNumber) earlier.number.set(squash(assetNumber), entry.row);
      if (serial) earlier.serial.set(squash(serial), entry.row);
      return null;
    }
  }
  refuseManySites([...newSites.values()]);
  // Shown in the order of the list.
  for (const shown of [skipped, notices, sample]) shown.sort((a, b) => a.row - b.row);
  return {
    settings, fileName, dateDoubt, rows: planned.length, add, units, skipped: skipped.slice(0, 300), skippedCount: skipped.length, sameName,
    notices: notices.slice(0, 100), noticeCount: notices.length, sites: [...words.values()], newSites: [...newSites.values()],
    newPlaces: newPlaces.slice(0, 100), newPlaceCount: newPlaces.length, newPeople: [...newPeople.values()].slice(0, 100), newPeopleCount: newPeople.size, typeCount: types.size,
    types: [...types.values()].sort((a, b) => Number(Boolean(a.typeId)) - Number(Boolean(b.typeId)) || b.rows - a.rows).slice(0, 60), sample: sample.slice(0, 25),
  };
}
