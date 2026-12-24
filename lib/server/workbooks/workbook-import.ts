/**
 * Importing a weekly-report workbook, as two pieces of background work:
 *
 *  workbook.read    Reads the file and says what is in it and what cannot be used. Changes nothing.
 *  workbook.import  After the operator has said which room is which lab and which Friday each tab is
 *                   for: makes a record for each item the lab does not have yet, records each tab's
 *                   results in that week's inspection, and raises the problems and the work its rows report.
 *
 * What the import will not do:
 *  - change or overwrite anything that exists: an item already recorded is used as it is, a result already
 *    recorded for a week is left alone, a week that has been submitted is not touched, and a problem or a
 *    piece of work that is already open is not raised again;
 *  - submit, resolve or close anything: imported weeks are drafts for a person to review and submit;
 *  - guess: a row that cannot be used is skipped and listed with the reason.
 * Every write goes through the ordinary save path under an identity derived from the job and the step, so
 * a job that is interrupted and resumed never does a step twice.
 *
 * Asset IDs. A register row that gives one asset ID is one particular record, found by that ID or made with
 * it. A row that gives none gets the lab's next ID automatically, as any new record does; either can be
 * changed afterwards on the record itself. An ID on a weekly row identifies a record only when the register
 * (or, for something the register does not list, the row itself) says which record it is.
 */
import { edition } from "@/lib/edition/server";
import {siteUpload,reviewSite,confirmSite,applySite,type SiteRead,type Confirmation} from "./site-workbook";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { normalizeName } from "@/lib/domain/names";
import { timeZone } from "@/lib/domain/zone";
import { isDate, isFriday } from "@/lib/domain/weeks";
import type { Actor } from "../auth";
import { rows, type Db } from "../db";
import { AppError, validation } from "../errors";
import { requireFileRead } from "../files";
import { getWeek, type WeekView } from "../inspections/inspections";
import { registerJob } from "../jobs";
import type { EnsureItemResult } from "../actions/import-item";
import type { EnsureWorkResult } from "../actions/import-work";
import { executeMutation, lookupMutation } from "../mutations";
import { localPrincipal } from "../principal";
import { assetNumberHolder } from "../actions/item-create";
import { inactivePersonOnImport, normalizePersonName, peopleNamed } from "../sites/people";
import { NEW_SITE, type ListTab } from "@/lib/domain/asset-list";
import { gridsOf, newSiteName } from "./list-import";
import { listTabs } from "./list-plan";
import { stepId } from "./step-id";
import { readGrids, type EntryRow, type RegisterRow, type Workbook } from "./workbook";
import type { Grid } from "./workbook-load";
import { loadLists, mapRow, productTypeOf, type Lists, type Mapped } from "./workbook-map";
import { isUuid } from "../query-helpers";

const lower = (text: string) => text.toLowerCase();
/**
 * A room and an item, and its asset ID if it has its own, as one key. Encoded as a list, so "Lab|A" + "B" and
 * "Lab" + "A|B" can never be the same key. Without an asset ID the key is the one it has always been.
 */
const pairKey = (room: string, item: string, tag = "") => JSON.stringify(tag ? [lower(room), lower(item), lower(tag)] : [lower(room), lower(item)]);
const addDays = (date: string, days: number) => new Date(new Date(`${date}T00:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);

export { stepId };

async function workbookOf(db: Db, actor: Actor, fileId: string): Promise<{ book: Workbook; grids: Grid[]; name: string }> {
  const { grids, name } = await gridsOf(db, actor, fileId);
  return { book: readGrids(grids), grids, name };
}

type Spec = {
  room: string; item: string; tag: string; type: string | null; model: string | null; baseline: number | null; largestWeek: number; since: string | null; inRegister: boolean; quantity: number;
  detail: Pick<RegisterRow, "kind" | "serial" | "location" | "teachingUse" | "notes" | "ipAddress" | "specs" | "unitText" | "assetNumber" | "person"> | null;
};

/**
 * What the workbook says each lab has, and which record each weekly row is about.
 * How many of each: the register's baseline, or the most any one week logged if that is more.
 */
function planOf(book: Workbook, sheets?: Set<string>) {
  const found = new Map<string, Omit<Spec, "quantity">>();
  const at = (room: string, item: string, tag = "") => {
    const id = pairKey(room, item, tag);
    if (!found.has(id)) found.set(id, { room, item, tag, type: null, model: null, baseline: null, largestWeek: 0, since: null, inRegister: false, detail: null });
    return found.get(id)!;
  };
  // Names the register lists unit by unit (every row with its own asset ID) and names it lists as a quantity.
  const tagged = new Map<string, Set<string>>();
  const untagged = new Set<string>();
  // An asset ID is one asset. The same ID on two register rows is never added up into two of them, and never
  // settled by taking the later row: the workbook is refused until it is put right.
  const registerTags = new Map<string, number>();
  for (const row of book.register) {
    if (!row.active) continue;
    if (row.assetId) {
      const previous = registerTags.get(lower(row.assetId));
      if (previous !== undefined) throw validation([{ path: "fileId", message: `Asset ID ${row.assetId} is on register rows ${previous} and ${row.row}. One ID is one asset: correct the register and read the workbook again.` }]);
      registerTags.set(lower(row.assetId), row.row);
    }
    const name = pairKey(row.room, row.item);
    if (row.assetId) tagged.set(name, (tagged.get(name) ?? new Set()).add(lower(row.assetId)));
    else untagged.add(name);
    const entry = at(row.room, row.item, row.assetId ?? "");
    const baseline = row.assetId ? (row.baseline ?? 1) : row.baseline;
    Object.assign(entry, { type: row.type, model: row.model, baseline: (entry.baseline ?? 0) + (baseline ?? 0) || baseline, since: row.since, inRegister: true, detail: row });
  }
  const weeks = book.weeks.filter((week) => !sheets || sheets.has(week.sheet));
  // Something the register does not list at all, that the weekly tabs always give the same single asset ID and never more than one of: that ID is its own.
  const loose = new Map<string, { ids: Set<string>; most: number; id: string }>();
  for (const week of weeks) {
    const totals = new Map<string, number>();
    for (const row of week.rows) {
      const name = pairKey(row.room, row.item);
      if (tagged.has(name) || untagged.has(name) || row.explicitId) continue;
      totals.set(name, (totals.get(name) ?? 0) + row.quantity);
      const entry = loose.get(name) ?? { ids: new Set<string>(), most: 0, id: "" };
      entry.ids.add(lower(row.assetId ?? ""));
      if (row.assetId) entry.id = row.assetId;
      loose.set(name, entry);
    }
    for (const [name, total] of totals) loose.get(name)!.most = Math.max(loose.get(name)!.most, total);
  }
  /** The asset ID that says which record a weekly row is about, "" for the record held as a quantity, or null when the row cannot be placed. */
  const UNPLACED = {
    none: "the register lists these one by one, each with its asset ID, and this row does not give one of them",
    other: (id: string) => `it gives asset ID ${id}, which the register does not list for this item. The row is not matched by name instead: correct the ID, or add that asset to the register`,
  };
  /** Which record a weekly row is about: `tag` is its asset ID, "" for the record held as a quantity. `why` when the row cannot be placed. */
  const placeOf = (row: EntryRow): { tag: string } | { why: string } => {
    const name = pairKey(row.room, row.item);
    if (row.assetId && tagged.get(name)?.has(lower(row.assetId))) return { tag: row.assetId };
    if (row.assetId && row.explicitId) {
      // From an Asset ID column: it names one record. Where the register says otherwise the row is not placed
      // at all; where the register does not list the item, the ID is the record's own.
      return tagged.has(name) || untagged.has(name) ? { why: UNPLACED.other(row.assetId) } : { tag: row.assetId };
    }
    if (untagged.has(name)) return { tag: "" };
    if (tagged.has(name)) return { why: UNPLACED.none };
    // An older workbook's unit-ID cell, for something the register does not list: its own ID only if the tabs always give that one ID, for one unit.
    const own = loose.get(name);
    return { tag: own && own.ids.size === 1 && own.most === 1 && own.id ? own.id : "" };
  };
  const tagOf = (row: EntryRow): string | null => {
    const placed = placeOf(row);
    return "tag" in placed ? placed.tag : null;
  };
  const whyNot = (row: EntryRow): string => {
    const placed = placeOf(row);
    return "why" in placed ? placed.why : "";
  };
  for (const week of weeks) {
    const totals = new Map<string, number>();
    const placed = week.rows.map((row) => ({ row, tag: tagOf(row) })).filter((entry): entry is { row: EntryRow; tag: string } => entry.tag !== null);
    for (const { row, tag } of placed) totals.set(pairKey(row.room, row.item, tag), (totals.get(pairKey(row.room, row.item, tag)) ?? 0) + row.quantity);
    for (const { row, tag } of placed) {
      const entry = at(row.room, row.item, tag);
      entry.largestWeek = Math.max(entry.largestWeek, totals.get(pairKey(row.room, row.item, tag))!);
    }
  }
  const items: Spec[] = [...found.values()].map((entry) => ({ ...entry, quantity: Math.max(entry.baseline ?? 0, entry.largestWeek) })).sort((a, b) => a.room.localeCompare(b.room) || a.item.localeCompare(b.item) || a.tag.localeCompare(b.tag));
  return { items, tagOf, whyNot };
}

/** The rows of one tab that report a problem or ask for work, with what each will be recorded as. Rows the workbook marks as dealt with are listed too, and raise nothing. */
function workOf(week: { rows: EntryRow[] }, lists: Lists) {
  return week.rows.map((row) => ({ row, mapped: mapRow(row, lists) })).filter(({ mapped }) => mapped.issueType || mapped.workTitle || mapped.unavailable);
}

/**
 * What the register's Asset number and Person in charge columns will do, for the preview. Nothing is written.
 * A row is a problem when its asset number is held by a live item (retired ones included, archived ones not) or
 * by an earlier row of the workbook, or when its person matches only an inactive person. A name nobody has is
 * listed as a person that will be made when the import is run.
 */
async function profileProblems(db: Db, book: Workbook): Promise<{ problems: WorkbookPreview["problems"]; newPeople: string[] }> {
  const problems: WorkbookPreview["problems"] = [];
  const newPeople = new Map<string, string>();
  const numbers = new Map<string, number>();
  const squash = (text: string) => text.toLowerCase().replace(/\s+/g, "");
  const labs = rows<{ id: string; code: string; name: string }>(await db.execute(sql`select id, code, name from labs where archived_at is null`));
  /** The lab a row will land in, as the preview suggests it: the lab whose code or name is the room. */
  const labOf = (room: string) => labs.find((lab) => lower(lab.code) === lower(room) || lower(lab.name) === lower(room))?.id ?? null;
  /** Whether the import would find a record for the row rather than make one, as import.ensureItem looks for it. */
  const exists = async (row: RegisterRow, labId: string | null) => {
    if (row.assetId) return rows<{ one: number }>(await db.execute(sql`select 1 as one from item_tags where tag_lower = lower(${row.assetId})`)).length > 0;
    if (!labId) return false;
    return (
      rows<{ one: number }>(
        await db.execute(sql`
          select 1 as one from items i join item_names n on n.id = i.name_id
          where i.lab_id = ${labId} and n.normalized = ${normalizeName(row.item)} and i.archived_at is null and i.kind <> 'supply'`),
      ).length > 0
    );
  };
  for (const row of book.register) {
    if (!row.active || (!row.assetNumber && !row.person)) continue;
    const labId = labOf(row.room);
    let refused = false;
    if (row.assetNumber) {
      const earlier = numbers.get(squash(row.assetNumber));
      const holder = earlier === undefined ? await assetNumberHolder(db, row.assetNumber) : null;
      // The record the row is about already holding its own number is no conflict: the import uses that record as it is.
      // It is the same record by its asset ID, or by its name in the lab the row will land in.
      let same = Boolean(holder && row.assetId && holder.tag.toLowerCase() === row.assetId.toLowerCase());
      if (holder && !same && labId) {
        const at = rows<{ lab_id: string; normalized: string }>(await db.execute(sql`select i.lab_id, n.normalized from items i join item_names n on n.id = i.name_id where i.id = ${holder.id}`))[0];
        same = Boolean(at && at.lab_id === labId && at.normalized === normalizeName(row.item));
      }
      if (earlier !== undefined) {
        problems.push({ sheet: row.sheet, row: row.row, message: `${row.item}: asset number ${row.assetNumber} is also on row ${earlier}. One number is one asset: correct it. The row is left out.` });
        refused = true;
      } else if (holder && !same) {
        problems.push({ sheet: row.sheet, row: row.row, message: `Asset number ${row.assetNumber} is already used by ${holder.tag} ${holder.name}.` });
        refused = true;
      } else numbers.set(squash(row.assetNumber), row.row);
    }
    // The person is only used when the row makes a record.
    if (row.person && !refused && !(await exists(row, labId))) {
      const found = await peopleNamed(db, row.person);
      if (!found.some((person) => person.active)) {
        if (found[0]) problems.push({ sheet: row.sheet, row: row.row, message: inactivePersonOnImport(found[0].name) });
        else if (!newPeople.has(normalizePersonName(row.person))) newPeople.set(normalizePersonName(row.person), row.person);
      }
    }
  }
  return { problems, newPeople: [...newPeople.values()] };
}

// ---- workbook.read ------------------------------------------------------------

export type WorkbookPreview = {
  fileId: string;
  fileName: string;
  rooms: { room: string; items: number; suggestedLabId: string | null }[];
  weeks: { sheet: string; weekEnding: string | null; dateNote: string | null; nameDate: string | null; statedDate: string | null; checkedDates: string[]; preparedBy: string | null; rows: number; skipped: number }[];
  /** `since` is the date the register gives for the item, if it gives one. Without it, a new record starts with the first imported week that lists the item, as an assumption. `tag` is its asset ID if the workbook gives one; "" means the lab's next ID is given automatically. */
  items: { room: string; item: string; tag: string; type: string | null; baseline: number | null; largestWeek: number; quantity: number; inRegister: boolean; since: string | null; productType?: string | null; productTypeBy?: "type" | "name" | null }[];
  /** What the fault and action columns will be recorded as. Nothing is raised for a row the workbook marks as resolved. */
  work: { sheet: string; row: number; room: string; item: string; tag: string | null; quantity: number; fault: string | null; issueType: string | null; unknownFault: boolean; action: string | null; actionChoice: string | null; priority: string | null; due: string | null; owner: string | null; resolved: boolean }[];
  workCount: number;
  problems: { sheet: string; row: number | null; message: string }[];
  problemCount: number;
  /** People named in the register's Person in charge column that are not in the directory: made when the import is run, not before. */
  newPeople: string[];
  /** Every tab as it stands, for a list in a layout of somebody's own (see list-import.ts). */
  list?: ListTab[];
};

registerJob<{ fileId: string; scoped?:SiteRead }, never>("workbook.read", {
  permission:"imports.run",
  title: () => "Reading a workbook for import",
  async accept(tx, actor, payload) {
    if(await edition.sharedWorkspace(tx)){
      const scoped=await siteUpload(tx,actor,payload);
      return {labId:scoped.labId,payload:{fileId:scoped.fileId,scoped}};
    }
    const fileId = (payload as { fileId?: unknown } | null)?.fileId;
    if (!isUuid(fileId)) throw validation([{ path: "fileId", message: "Choose a workbook." }]);
    const file = await requireFileRead(tx, actor, fileId);
    if (file.purpose !== "import") throw validation([{ path: "fileId", message: "Choose a workbook that was sent for import." }]);
    return { payload: { fileId } };
  },
  async run({ db, actor, payload, progress }) {
    await progress({ done: 0, total: 1, message: "Reading the workbook." });
    const { book, grids, name } = await workbookOf(db, actor, payload.fileId);
    if(payload.scoped){
      const result=await db.transaction(tx=>reviewSite(tx,actor,payload.scoped!,book,name),{isolationLevel:"repeatable read"});
      return {result,message:"Review the proposed changes."};
    }
    const labs = rows<{ id: string; code: string; name: string }>(await db.execute(sql`select id, code, name from labs where archived_at is null`));
    const lists = await loadLists(db);
    const { items, tagOf, whyNot } = planOf(book);
    // A tab that lists an item for a week before the date the register says it was added: both cannot be right.
    const profile = await profileProblems(db, book);
    const problems = [...book.problems, ...profile.problems];
    const work: WorkbookPreview["work"] = [];
    for (const week of book.weeks) {
      for (const row of week.rows) {
        if (tagOf(row) === null) problems.push({ sheet: week.sheet, row: row.row, message: `${row.item}: ${whyNot(row)}. It is left out.` });
      }
      for (const { row, mapped } of workOf(week, lists)) {
        if (mapped.unavailable) {
          if (!mapped.resolved) problems.push({ sheet: week.sheet, row: row.row, message: `${row.item}: what this row reports cannot be raised, because ${mapped.unavailable}. Restore that choice under Reference lists, or raise it by hand.` });
          continue;
        }
        work.push({
          sheet: week.sheet, row: row.row, room: row.room, item: row.item, tag: tagOf(row), quantity: row.quantity, fault: row.fault, issueType: mapped.issueType?.label ?? null, unknownFault: mapped.unknownFault,
          action: mapped.workTitle, actionChoice: mapped.action?.label ?? null, priority: mapped.workTitle ? (mapped.priority?.label ?? null) : null, due: row.targetDate,
          owner: row.owner, resolved: mapped.resolved,
        });
      }
      if (!week.weekEnding) continue;
      const seen = new Set<string>();
      for (const row of week.rows) {
        const tag = tagOf(row);
        if (tag === null) continue;
        const id = pairKey(row.room, row.item, tag);
        const spec = items.find((item) => pairKey(item.room, item.item, item.tag) === id);
        if (!spec?.since || seen.has(id) || spec.since <= week.weekEnding) continue;
        seen.add(id);
        problems.push({ sheet: week.sheet, row: row.row, message: `${row.item}: the register says it was added on ${spec.since}, after this week. A new record would start on the register's date, so this week's result for it would not be imported. Correct the register or the tab if that is wrong.` });
      }
    }
    const preview: WorkbookPreview = {
      fileId: payload.fileId,
      fileName: name,
      // A lab is suggested only when its code or its name is exactly the room's name. The operator still confirms it.
      rooms: book.rooms.map((room) => ({ room, items: items.filter((item) => item.room === room).length, suggestedLabId: labs.find((lab) => lower(lab.code) === lower(room) || lower(lab.name) === lower(room))?.id ?? null })),
      weeks: book.weeks.map(({ rows: entries, ...week }) => ({ ...week, rows: entries.length })),
      // The product type each new record would be given, and whether the equipment type or the item's name decided it.
      items: items.map(({ model: _model, detail: _detail, ...item }) => {
        const found = productTypeOf(item.type, lists, item.item);
        return { ...item, productType: found?.choice.label ?? null, productTypeBy: found?.by ?? null };
      }),
      work: work.slice(0, 2000),
      workCount: work.length,
      problems: problems.slice(0, 300),
      problemCount: problems.length,
      newPeople: profile.newPeople,
      list: listTabs(grids),
    };
    if (!book.rooms.length) return { result: preview, message: "Read the file. Say what each of its columns is. Nothing has been imported yet." };
    return { result: preview, message: `Read ${book.weeks.length} weekly ${book.weeks.length === 1 ? "tab" : "tabs"} and ${items.length} items. Nothing has been imported yet.` };
  },
});

// ---- workbook.import ----------------------------------------------------------

/** `raise`: whether the problems and work the rows report are raised as issues and work orders. Absent on jobs begun before that existed, which did not. */
type ImportPayload = { scoped?:Confirmation; reviewId?:string; fileId: string; rooms: Record<string, string>; weeks: Record<string, string>; raise?: boolean };
type Skipped = { sheet: string | null; room: string; item: string; reason: string };
/** `v` is the format of the step identities. A job begun under an older format keeps it when it is resumed, so its finished steps are still recognised. */
/**
 * `planVersion` says which reading of the workbook the step list, and so the number in `next`, belongs to. It
 * goes up whenever the reader or the order of steps changes what the list contains (version 1: merged cells
 * are read for every row they cover; version 2: asset IDs identify records, and problems and work are steps).
 */
const PLAN_VERSION = 2;
type ImportState = {
  planVersion?: number; v?: number; next: number; created: number; existing: number; recorded: number; skipped: Skipped[]; items?: Record<string, string>;
  issuesRaised?: number; workRaised?: number; alreadyOpen?: number;
  /** Names of the people the import made for the Person in charge column. */
  peopleCreated?: string[];
  /** What the list of steps and the mappings behind it were when the job began. A resumed job whose list has changed since does not carry on from its saved place. */
  planFingerprint?: string;
  /** The day the job began, used wherever a date has to be assumed, so a job resumed after midnight assumes the same one. */
  effectiveDate?: string;
};
export type ImportResult = Omit<ImportState, "next" | "v" | "items" | "planVersion" | "planFingerprint" | "effectiveDate"> & { weeks: { sheet: string; weekEnding: string }[]; note: string; /** Sites the import added. Absent from imports made before it could. */ sites?: { id: string; code: string; name: string }[]; /** The sites the weeks were recorded for. */ labIds?: string[] };

type Step =
  | { kind: "item"; room: string; item: string; tag: string }
  | { kind: "result"; sheet: string; room: string; item: string; tag: string }
  | { kind: "work"; sheet: string; room: string; item: string; tag: string; group: string };

registerJob<ImportPayload, ImportState>("workbook.import", {
  permission:"imports.run",
  title: (payload) => `Importing a workbook: ${Object.keys(payload.weeks).length} ${Object.keys(payload.weeks).length === 1 ? "week" : "weeks"}`,
  async accept(tx, actor, payload) {
    if(await edition.sharedWorkspace(tx)){
      const scoped=await confirmSite(tx,actor,payload);
      return {labId:scoped.labId,payload:{fileId:scoped.fileId,reviewId:scoped.reviewId,scoped,rooms:{},weeks:{week:scoped.week}}};
    }
    const source = (payload ?? {}) as Record<string, unknown>;
    if (!isUuid(source.fileId)) throw validation([{ path: "fileId", message: "Choose a workbook." }]);
    const file = await requireFileRead(tx, actor, source.fileId);
    if (file.purpose !== "import") throw validation([{ path: "fileId", message: "Choose a workbook that was sent for import." }]);
    const rooms = Object.fromEntries(Object.entries((source.rooms ?? {}) as Record<string, unknown>).filter((entry): entry is [string, string] => isUuid(entry[1]) || entry[1] === NEW_SITE));
    if (Object.keys(rooms).length === 0) throw validation([{ path: "rooms", message: "Say which site at least one room is." }]);
    const labs = rows<{ id: string }>(await tx.execute(sql`select id from labs where archived_at is null`)).map((lab) => lab.id);
    const chosen = Object.values(rooms).filter((labId) => labId !== NEW_SITE);
    if (chosen.some((labId) => !labs.includes(labId))) throw validation([{ path: "rooms", message: "Choose sites that are in use." }]);
    // A room of the workbook may become a new site with the room's own name, so an import does not have to wait for one.
    for (const [room, choice] of Object.entries(rooms)) {
      if (choice !== NEW_SITE) continue;
      if (room.length > 80) throw validation([{ path: "rooms", message: "A site's name can be up to 80 characters. Create the site first, then choose it here." }]);
      await newSiteName(tx, room, "rooms");
    }
    // Two rooms may be the same lab, but then an item named in both could not be told apart.
    if (new Set(chosen).size !== chosen.length) throw validation([{ path: "rooms", message: "Each room must be a different site: two rooms cannot be imported into one site." }]);
    const weeks = Object.fromEntries(Object.entries((source.weeks ?? {}) as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== ""));
    const today = rows<{ today: string }>(await tx.execute(sql`select to_char((now() at time zone ${timeZone()})::date, 'YYYY-MM-DD') as today`))[0]!.today;
    for (const [sheet, date] of Object.entries(weeks)) {
      if (!isDate(date) || !isFriday(date)) throw validation([{ path: "weeks", message: `${sheet}: reporting weeks end on a Friday.` }]);
      if (addDays(date, -6) > today) throw validation([{ path: "weeks", message: `${sheet}: that week has not started yet.` }]);
    }
    if (new Set(Object.values(weeks)).size !== Object.keys(weeks).length) throw validation([{ path: "weeks", message: "Two tabs cannot be imported as the same week. Give each its own Friday, or leave one out." }]);
    return { payload: { fileId: source.fileId, rooms, weeks, raise: source.raise !== false } };
  },

  async run({ db, id, actor, payload, state, progress, guard }) {
    if(payload.scoped) return applySite(db,id,payload.scoped,guard);
    const { book, name } = await workbookOf(db, actor, payload.fileId);
    const sheets = new Set(Object.keys(payload.weeks));
    const unknown = [...sheets].filter((sheet) => !book.weeks.some((week) => week.sheet === sheet));
    if (unknown.length) throw new AppError(409, "WORKBOOK_CHANGED", `The workbook has no tab called ${unknown.join(", ")}. Read the workbook again.`);
    const plan = planOf(book, sheets);
    const wanted = plan.items.filter((item) => payload.rooms[item.room]);
    const chosen = book.weeks.filter((week) => sheets.has(week.sheet)).sort((a, b) => payload.weeks[a.sheet]!.localeCompare(payload.weeks[b.sheet]!));
    const lists = await loadLists(db);
    const today = state?.effectiveDate ?? rows<{ today: string }>(await db.execute(sql`select to_char((now() at time zone ${timeZone()})::date, 'YYYY-MM-DD') as today`))[0]!.today;

    // The rows of a tab that are about one record, and what each of them reports.
    const rowsOf = (sheet: string, key: string) => chosen.find((week) => week.sheet === sheet)!.rows.filter((row) => payload.rooms[row.room] && plan.tagOf(row) !== null && pairKey(row.room, row.item, plan.tagOf(row)!) === key);
    // Rows that report the same problem and ask for the same work are one step: the problem is raised once, for all the units they cover.
    const groupOfWork = (mapped: Mapped) => JSON.stringify([mapped.issueType?.id ?? "", lower(mapped.workTitle ?? "")]);

    // The whole job as a fixed list of steps: first the items, then each week's results, then what each week reports, in date order.
    const steps: Step[] = wanted.map((item): Step => ({ kind: "item", room: item.room, item: item.item, tag: item.tag }));
    const unplaced: Skipped[] = [];
    for (const week of chosen) {
      const seen = new Set<string>();
      for (const row of week.rows) {
        if (!payload.rooms[row.room]) continue;
        const tag = plan.tagOf(row);
        if (tag === null) {
          unplaced.push({ sheet: week.sheet, room: row.room, item: row.item, reason: `Row ${row.row}: ${plan.whyNot(row)}.` });
          continue;
        }
        if (seen.has(pairKey(row.room, row.item, tag))) continue;
        seen.add(pairKey(row.room, row.item, tag));
        steps.push({ kind: "result", sheet: week.sheet, room: row.room, item: row.item, tag });
      }
    }
    if (payload.raise) {
      for (const week of chosen) {
        const seen = new Set<string>();
        for (const { row, mapped } of workOf(week, lists)) {
          const tag = payload.rooms[row.room] ? plan.tagOf(row) : null;
          if (tag === null || mapped.resolved) continue;
          if (mapped.unavailable) {
            unplaced.push({ sheet: week.sheet, room: row.room, item: row.item, reason: `Row ${row.row}: what it reports was not raised, because ${mapped.unavailable}.` });
            continue;
          }
          const group = groupOfWork(mapped);
          const step = JSON.stringify([pairKey(row.room, row.item, tag), group]);
          if (seen.has(step)) continue;
          seen.add(step);
          steps.push({ kind: "work", sheet: week.sheet, room: row.room, item: row.item, tag, group });
        }
      }
    }
    // Progress saved against an earlier reading of the workbook counts steps of a different list. Carrying on from
    // that number would skip some steps and repeat others, so it is stopped before anything is written. What it
    // had already recorded is kept; a new import of the same workbook finds it and does not repeat it.
    if (state && state.next > 0 && state.planVersion !== PLAN_VERSION) {
      throw new AppError(409, "IMPORT_REVIEW_REQUIRED", "This import was interrupted under an earlier version, which read the workbook differently, so its saved place no longer points at the right step. It has been stopped and nothing more was written. Start a new import of the same workbook: what is already recorded is kept and is not repeated.");
    }
    // The same check for anything else the list is made from: the lists of choices and the labs chosen.
    // A choice renamed or archived while the job was interrupted can remove or reorder steps; the saved place
    // would then point at a different step, so the job stops before writing and is started again.
    const planFingerprint = createHash("sha256").update(JSON.stringify({ steps, lists, rooms: payload.rooms, weeks: payload.weeks, today })).digest("hex");
    if (state && state.next > 0 && state.planFingerprint !== planFingerprint) {
      throw new AppError(409, "IMPORT_REVIEW_REQUIRED", "The lists this import maps the workbook to (issue types, actions, priorities) have changed since its progress was saved, so its saved place no longer points at the right step. It has been stopped and nothing more was written. Read the workbook again and start a new import: what is already recorded is kept and is not repeated.");
    }
    const now: ImportState = state ?? { v: 2, next: 0, created: 0, existing: 0, recorded: 0, skipped: [...unplaced], items: {}, issuesRaised: 0, workRaised: 0, alreadyOpen: 0 };
    now.planVersion = PLAN_VERSION;
    now.items ??= {};
    now.issuesRaised ??= 0;
    now.workRaised ??= 0;
    now.alreadyOpen ??= 0;
    now.peopleCreated ??= [];
    if (!state) {
      // Saved before the first write, so an interruption at any point finds it.
      now.planFingerprint = planFingerprint;
      now.effectiveDate = today;
      await progress({ done: 0, total: steps.length, message: "Starting the import.", state: now });
    }
    // Step identities. Format 2 encodes each part separately; format 1 (jobs begun before it) joined them with ":".
    // A record with its own asset ID has the ID in its identity; one without has the identity it always had.
    const v2 = (now.v ?? 1) >= 2;
    const itemKey = (room: string, item: string, tag = "") => (v2 ? JSON.stringify(["item", lower(room), lower(item), ...(tag ? [lower(tag)] : [])]) : `item:${lower(room)}:${lower(item)}`);
    const resultKey = (sheet: string, room: string, item: string, tag = "") => (v2 ? JSON.stringify(["result", sheet, lower(room), lower(item), ...(tag ? [lower(tag)] : [])]) : `result:${sheet}:${lower(room)}:${lower(item)}`);
    if (!v2) {
      const keys = steps.map((step) => (step.kind === "item" ? itemKey(step.room, step.item) : step.kind === "result" ? resultKey(step.sheet, step.room, step.item) : JSON.stringify(step)));
      if (new Set(keys).size !== keys.length) throw new AppError(409, "IMPORT_REVIEW_REQUIRED", "This import was begun by an earlier version and two of its steps cannot be told apart. It has been stopped. Start a new import of the workbook: what is already recorded is kept and not repeated.");
    }
    // Every write is one transaction that first holds the job (this worker still owns it, and it has not been asked
    // to stop) and re-reads the person's account, then runs as that person through the ordinary save path.
    const save = (action: string, body: unknown, step: string) => executeMutation(db, localPrincipal(actor), { action, requestId: stepId(id, step), payload: body }, guard);
    const already = (step: string) => lookupMutation(db, actor, stepId(id, step));

    // Sites this import adds. Their steps have identities too, so a job picked up again finds the ones it made.
    const labOf = { ...payload.rooms };
    const sites: ImportResult["sites"] = [];
    for (const [room, choice] of Object.entries(payload.rooms)) {
      if (choice !== NEW_SITE) continue;
      const { lab } = (await save("lab.create", { name: room }, JSON.stringify(["site", room]))) as { lab: { id: string; code: string; name: string } };
      labOf[room] = lab.id;
      sites.push({ id: lab.id, code: lab.code, name: lab.name });
    }

    const views = new Map<string, WeekView & { inspectionId: string; open: boolean }>();
    async function weekOf(sheet: string, room: string) {
      const key = JSON.stringify([sheet, room]);
      if (!views.has(key)) {
        const labId = labOf[room]!;
        const weekEnding = payload.weeks[sheet]!;
        const opened = (await save("inspection.open", { labId, weekEnding }, `open:${labId}:${weekEnding}`)) as { inspection: { id: string } };
        const view = await getWeek(db, actor, labId, weekEnding);
        views.set(key, { ...view, inspectionId: opened.inspection.id, open: view.inspection?.status === "draft" || view.inspection?.status === "returned" });
      }
      return views.get(key)!;
    }
    const continueStep = () => undefined;
    const noRecord = (matches: number) => (matches === 0 ? "There is no record of it at that site." : `That site has ${matches} records with this name, and the workbook does not say which one it means.`);

    for (let index = now.next; index < steps.length; index++) {
      const step = steps[index]!;
      const skip = (reason: string) => now.skipped.push({ sheet: step.kind === "item" ? null : step.sheet, room: step.room, item: step.tag ? `${step.item} (${step.tag})` : step.item, reason });
      const labId = labOf[step.room]!;
      const pair = pairKey(step.room, step.item, step.tag);
      // The record found or made by this item's own step. A job begun before that was remembered looks it up again.
      const recordOf = async (key: string) => now.items![pair] ?? ((await save("import.ensureItem", { labId, name: step.item, create: null, tag: step.tag || undefined }, `find:${key}`)) as EnsureItemResult).itemId;

      if (step.kind === "item") {
        const spec = wanted.find((item) => pairKey(item.room, item.item, item.tag) === pair)!;
        // When the record starts: the register's date if it gives one. Otherwise the first imported week that lists
        // THIS item, as an assumption. Never a week that only lists other things.
        const firstSeen = chosen.filter((week) => week.rows.some((row) => plan.tagOf(row) !== null && pairKey(row.room, row.item, plan.tagOf(row)!) === pair)).map((week) => addDays(payload.weeks[week.sheet]!, -6)).sort()[0];
        const since = spec.since ?? firstSeen;
        const detail = spec.detail;
        const productType = productTypeOf(spec.type, lists, spec.item)?.choice;
        const create =
          spec.quantity < 1
            ? null
            : {
                kind: detail?.kind ?? "equipment", assetNumber: detail?.assetNumber ?? undefined, tracking: spec.quantity > 1 ? "group" : "individual", quantity: spec.quantity > 1 ? spec.quantity : undefined, model: spec.model ?? undefined, inLabSince: since,
                // Its asset ID, when the workbook gives one. Without one the lab's next ID is given, as for any new record.
                tag: spec.tag || undefined,
                productTypeId: productType?.id,
                serial: detail?.serial ?? undefined, location: detail?.location ?? undefined, teachingUse: detail?.teachingUse ?? undefined, ipAddress: detail?.ipAddress ?? undefined,
                specs: detail && Object.keys(detail.specs).length ? detail.specs : undefined,
                notes: `Record made by importing "${name}".${spec.type ? ` Equipment type in the workbook: ${spec.type}.` : ""}${spec.baseline !== null && spec.largestWeek > spec.baseline ? ` The register's baseline was ${spec.baseline}; one week logged ${spec.largestWeek}.` : ""}${spec.since ? "" : " The date it has been in the lab since is assumed from the first imported week that lists it."}${detail?.unitText ? ` Unit IDs in the workbook: ${detail.unitText}.` : ""}${detail?.notes ? ` ${detail.notes}` : ""}`.slice(0, 2000),
              };
        // Looking and making are one step, in one transaction, behind a guard on this lab and name.
        let ensured: EnsureItemResult | null = null;
        // A job begun before import.ensureItem existed made its records with item.create under this same identity.
        // If that save went through, its result is taken as it stands: a different request is never sent under an
        // identity that has already been used.
        const prior = v2 ? null : await already(itemKey(step.room, step.item));
        try {
          if (prior && prior.action !== "import.ensureItem") {
            const made = prior.action === "item.create" ? (prior.result as { item?: { id: string; labId: string; name: string } }).item : undefined;
            if (!made || made.labId !== labId || normalizeName(made.name) !== normalizeName(step.item)) {
              throw new AppError(409, "IMPORT_REVIEW_REQUIRED", `This import was begun by an earlier version, and its saved step for ${step.item} in ${step.room} does not match the workbook as it is read now. It has been stopped so nothing is recorded against the wrong item. Start a new import of the workbook: what is already recorded is kept and not repeated.`);
            }
            ensured = { itemId: made.id, created: true, matches: 0 };
          } else ensured = (await save("import.ensureItem", { labId, name: step.item, create, tag: step.tag || undefined, personName: detail?.person ?? undefined }, itemKey(step.room, step.item, step.tag))) as EnsureItemResult;
        } catch (error) {
          // A name or a value the ordinary add-item rules refuse: this item is left out and the rest carries on.
          if (!(error instanceof AppError) || error.code !== "VALIDATION") throw error;
          skip(`A record could not be made: ${error.issues[0]?.message ?? error.message}`);
        }
        if (ensured?.itemId) now.items[pair] = ensured.itemId;
        if (ensured?.personCreated) now.peopleCreated.push(ensured.personCreated);
        if (!ensured) continueStep();
        else if (ensured.created) now.created++;
        else if (ensured.itemId) now.existing++;
        else if (ensured.conflict) skip(`${ensured.conflict} No record was made.`);
        else if (ensured.matches > 1) skip(noRecord(ensured.matches));
        else skip("The workbook gives no quantity for it, so no record was made.");
      } else if (step.kind === "result") {
        const key = resultKey(step.sheet, step.room, step.item, step.tag);
        const sheet = chosen.find((week) => week.sheet === step.sheet)!;
        const entries = rowsOf(step.sheet, pair);
        const recordId = await recordOf(key);
        if (await already(key)) now.recorded++;
        else if (!recordId) skip("There is no single record of it in that lab.");
        else {
          const week = await weekOf(step.sheet, step.room);
          const row = week.rows.find((entry) => entry.item.id === recordId && !entry.departed);
          const total = entries.reduce((sum, entry) => sum + entry.quantity, 0);
          if (!week.open) skip(`The week ending ${payload.weeks[step.sheet]} has already been submitted for that lab, so it was not changed.`);
          else if (!row) skip("The record of it does not go back to that week, so it was not part of what the site had to check then.");
          else if (row.current) skip("It already has a result for that week, which was not overwritten.");
          else if (total > row.item.quantity) skip(`The workbook logs ${total} for that week, but the record held ${row.item.quantity}.`);
          else if (row.item.tracking === "individual" && entries.length !== 1) skip("It is one individual asset, but the workbook has several rows for it in that week.");
          else if (entries.length > 20) skip("The workbook has more than 20 rows for it in that week.");
          else {
            await save("inspection.observe", { inspectionId: week.inspectionId, itemId: recordId, expectedRevision: row.revision, groups: entries.map((entry) => groupOf(entry, name, sheet.sheet, sheet.preparedBy)) }, key);
            now.recorded++;
          }
        }
      } else {
        // What the rows of this tab report about this record: a problem, work to be done, or both.
        const key = JSON.stringify(["work", step.sheet, lower(step.room), lower(step.item), lower(step.tag), step.group]);
        const sheet = chosen.find((week) => week.sheet === step.sheet)!;
        const reported = rowsOf(step.sheet, pair).map((row) => ({ row, mapped: mapRow(row, lists) })).filter(({ mapped }) => !mapped.resolved && (mapped.issueType || mapped.workTitle));
        const mine = reported.filter(({ mapped }) => groupOfWork(mapped) === step.group);
        const first = mine[0];
        const recordId = first ? await recordOf(key) : null;
        if (!first) continueStep();
        else if (!recordId) skip("It reports a problem, but there is no single record of it in that lab to raise it against.");
        else {
          const { row, mapped } = first;
          // Several rows, one work order. Where they differ: the most urgent priority, the earliest due date and
          // the earliest day noticed are taken; and every row's own remarks, owner and status are kept in the
          // description. No owner is set: nothing new is written to the "assign to" columns, and nobody is notified.
          const urgent = mine.map((entry) => entry.mapped.priority).filter((choice): choice is NonNullable<typeof choice> => Boolean(choice)).sort((a, b) => lists.priorities.findIndex((one) => one.id === a.id) - lists.priorities.findIndex((one) => one.id === b.id))[0] ?? null;
          const due = mine.map((entry) => entry.row.targetDate).filter((date): date is string => Boolean(date)).sort()[0] ?? null;
          const sameType = reported.filter((entry) => entry.mapped.issueType?.id === mapped.issueType?.id);
          const earliest = sameType.map((entry) => entry.row.dateChecked).filter((date): date is string => Boolean(date) && date! <= today).sort()[0];
          const origin = `From "${name}", tab ${sheet.sheet}, row ${mine.map((entry) => entry.row.row).join(", ")}.`;
          // The problem covers every unit the tab reports with this issue type, whatever work each row asks for.
          const affected = sameType.reduce((sum, entry) => sum + entry.row.quantity, 0);
          const noticed = [earliest, payload.weeks[step.sheet]!, today].find((date): date is string => Boolean(date) && date! <= today)!;
          const summary = `${row.fault ?? ""}${row.remarks ? `${row.fault ? ": " : ""}${row.remarks}` : ""}`.trim() || mapped.issueType?.label || "";
          const said = [
            ...mine.flatMap((entry) => {
              const about = [entry.row.remarks, entry.row.owner ? `Owner in the workbook: ${entry.row.owner}.` : null, entry.row.status ? `Status in the workbook: ${entry.row.status}.` : null].filter(Boolean).join(" ");
              return about ? [mine.length > 1 ? `Row ${entry.row.row} (${entry.row.quantity}): ${about}` : about] : [];
            }),
            origin,
          ].join(" ");
          const body = {
            itemId: recordId,
            issue: mapped.issueType ? { summary: `${summary.slice(0, 220)} (${origin})`.slice(0, 300), issueTypeIds: [mapped.issueType.id], affectedQuantity: affected, firstIdentified: noticed } : null,
            work: mapped.workTitle && mapped.priority ? { title: mapped.workTitle, description: said.slice(0, 2000), actionIds: mapped.action ? [mapped.action.id] : [], priorityId: (urgent ?? mapped.priority).id, dueDate: due, requiresTest: false } : null,
          };
          try {
            if (!body.issue && !body.work) continueStep();
            else {
              const raised = (await save("import.ensureWork", body, key)) as EnsureWorkResult;
              if (raised.issueCreated) now.issuesRaised++;
              if (raised.workCreated) now.workRaised++;
              if ((raised.issueId && !raised.issueCreated) || (raised.workOrderId && !raised.workCreated)) now.alreadyOpen++;
            }
          } catch (error) {
            // More units than the record holds, or a date the ordinary rules refuse: this one is left out and said.
            if (!(error instanceof AppError) || error.code !== "VALIDATION") throw error;
            skip(`What it reports could not be raised: ${error.issues[0]?.message ?? error.message}`);
          }
        }
      }
      now.next = index + 1;
      await progress({ done: now.next, total: steps.length, message: step.kind === "item" ? "Making records for items the sites do not have yet." : step.kind === "result" ? `Recording the week ending ${payload.weeks[step.sheet]}.` : "Raising the problems and work the workbook reports.", state: now });
    }
    const { next: _next, v: _v, items: _items, planVersion: _plan, planFingerprint: _fingerprint, effectiveDate: _date, ...totals } = now;
    const result: ImportResult = {
      ...totals,
      sites,
      labIds: Object.values(labOf),
      weeks: chosen.map((week) => ({ sheet: week.sheet, weekEnding: payload.weeks[week.sheet]! })),
      note: "The imported weeks are drafts. Open each one, check it against the workbook, and submit it yourself.",
    };
    return { result, message: `Made ${now.created} ${now.created === 1 ? "record" : "records"}, recorded ${now.recorded} ${now.recorded === 1 ? "result" : "results"}, skipped ${now.skipped.length}.` };
  },
});
/** One workbook row as one group of a result, saying where it came from. */
export function groupOf(entry: Pick<EntryRow, "row" | "quantity" | "presence" | "condition" | "note" | "dateChecked">, file: string, sheet: string, preparedBy: string | null) {
  // Where it came from always keeps the tab, the row and the date; a long file name or name of the person gives way.
  const short = (text: string, most: number) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);
  const where = (name: string, by: string | null) => `Imported from "${name}", tab ${sheet}, row ${entry.row}${entry.dateChecked ? `; checked ${entry.dateChecked}` : ""}${by ? ` by ${by}` : ""}.`;
  const room = 499 - entry.note.length;
  let origin = where(file, preparedBy);
  if (origin.length > room) origin = where(short(file, Math.max(12, file.length - (origin.length - room))), preparedBy ? short(preparedBy, 24) : null);
  if (origin.length > room) origin = where(short(file, 12), preparedBy ? short(preparedBy, 24) : null);
  // The row's own words are kept whole (the reader has already limited them).
  return { quantity: entry.quantity, presence: entry.presence, condition: entry.condition, note: `${origin} ${entry.note}`.trim().slice(0, 500) };
}
