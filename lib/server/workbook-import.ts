/**
 * Importing a weekly-report workbook, as two pieces of background work:
 *
 *  workbook.read    Reads the file and says what is in it and what cannot be used. Changes nothing.
 *  workbook.import  After an administrator has said which room is which lab and which Friday each tab is
 *                   for: makes a record for each item the lab does not have yet, and records each tab's
 *                   results in that week's inspection.
 *
 * What the import will not do:
 *  - change or overwrite anything that exists: an item already recorded is used as it is, a result already
 *    recorded for a week is left alone, and a week that has been submitted is not touched;
 *  - submit anything: imported weeks are drafts for a person to review and submit;
 *  - guess: a row that cannot be used is skipped and listed with the reason.
 * Every write goes through the ordinary save path under an identity derived from the job and the step, so
 * a job that is interrupted and resumed never does a step twice.
 */
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { normalizeName } from "@/lib/domain/names";
import { isDate, isFriday } from "@/lib/domain/weeks";
import { requireAdministrator } from "./access";
import type { Actor } from "./auth";
import { rows, type Db } from "./db";
import { AppError, validation } from "./errors";
import { fileBytes, requireFileRead } from "./files";
import { getWeek, type WeekView } from "./inspections";
import { registerJob } from "./jobs";
import type { EnsureItemResult } from "./actions/import-item";
import { executeMutation, lookupMutation } from "./mutations";
import { readWorkbook, type EntryRow, type Workbook } from "./workbook";

const isUuid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const lower = (text: string) => text.toLowerCase();
/** A room and an item as one key. Encoded as a list, so "Lab|A" + "B" and "Lab" + "A|B" can never be the same key. */
const pairKey = (room: string, item: string) => JSON.stringify([lower(room), lower(item)]);
const addDays = (date: string, days: number) => new Date(new Date(`${date}T00:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);

/** A request identity that is the same every time the same step of the same job is run. */
export function stepId(jobId: string, step: string): string {
  const hex = createHash("sha256").update(`${jobId}|${step}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

async function workbookOf(db: Db, actor: Actor, fileId: string): Promise<{ book: Workbook; name: string }> {
  const file = await requireFileRead(db, actor, fileId);
  if (file.purpose !== "import") throw validation([{ path: "fileId", message: "Choose a workbook that was sent for import." }]);
  try {
    return { book: await readWorkbook(await fileBytes(file)), name: file.name };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(400, "NOT_A_WORKBOOK", "This file could not be read as an Excel workbook. Save it again as .xlsx and send it again.");
  }
}

/** How many of each item a room has, as far as the workbook says: the register's baseline, or the most any one week logged if that is more. */
function itemsOf(book: Workbook, sheets?: Set<string>) {
  const found = new Map<string, { room: string; item: string; type: string | null; model: string | null; baseline: number | null; largestWeek: number; since: string | null; inRegister: boolean }>();
  const at = (room: string, item: string) => {
    const id = pairKey(room, item);
    if (!found.has(id)) found.set(id, { room, item, type: null, model: null, baseline: null, largestWeek: 0, since: null, inRegister: false });
    return found.get(id)!;
  };
  for (const row of book.register) {
    if (!row.active) continue;
    const entry = at(row.room, row.item);
    Object.assign(entry, { type: row.type, model: row.model, baseline: (entry.baseline ?? 0) + (row.baseline ?? 0) || row.baseline, since: row.since, inRegister: true });
  }
  for (const week of book.weeks) {
    if (sheets && !sheets.has(week.sheet)) continue;
    const totals = new Map<string, number>();
    for (const row of week.rows) totals.set(pairKey(row.room, row.item), (totals.get(pairKey(row.room, row.item)) ?? 0) + row.quantity);
    for (const row of week.rows) {
      const entry = at(row.room, row.item);
      entry.largestWeek = Math.max(entry.largestWeek, totals.get(pairKey(row.room, row.item))!);
    }
  }
  return [...found.values()].map((entry) => ({ ...entry, quantity: Math.max(entry.baseline ?? 0, entry.largestWeek) })).sort((a, b) => a.room.localeCompare(b.room) || a.item.localeCompare(b.item));
}

// ---- workbook.read ------------------------------------------------------------

export type WorkbookPreview = {
  fileId: string;
  fileName: string;
  rooms: { room: string; items: number; suggestedLabId: string | null }[];
  weeks: { sheet: string; weekEnding: string | null; dateNote: string | null; nameDate: string | null; statedDate: string | null; checkedDates: string[]; preparedBy: string | null; rows: number; skipped: number }[];
  /** `since` is the date the register gives for the item, if it gives one. Without it, a new record starts with the first imported week that lists the item, as an assumption. */
  items: { room: string; item: string; type: string | null; baseline: number | null; largestWeek: number; quantity: number; inRegister: boolean; since: string | null }[];
  problems: { sheet: string; row: number | null; message: string }[];
  problemCount: number;
};

registerJob<{ fileId: string }, never>("workbook.read", {
  title: () => "Reading a workbook for import",
  allowed: (actor) => requireAdministrator(actor, "import a workbook"),
  async accept(tx, actor, payload) {
    requireAdministrator(actor, "import a workbook");
    const fileId = (payload as { fileId?: unknown } | null)?.fileId;
    if (!isUuid(fileId)) throw validation([{ path: "fileId", message: "Choose a workbook." }]);
    const file = await requireFileRead(tx, actor, fileId);
    if (file.purpose !== "import") throw validation([{ path: "fileId", message: "Choose a workbook that was sent for import." }]);
    return { payload: { fileId } };
  },
  async run({ db, actor, payload, progress }) {
    await progress({ done: 0, total: 1, message: "Reading the workbook." });
    const { book, name } = await workbookOf(db, actor, payload.fileId);
    const labs = rows<{ id: string; code: string; name: string }>(await db.execute(sql`select id, code, name from labs where archived_at is null`));
    const items = itemsOf(book);
    // A tab that lists an item for a week before the date the register says it was added: both cannot be right.
    const problems = [...book.problems];
    for (const week of book.weeks) {
      if (!week.weekEnding) continue;
      const seen = new Set<string>();
      for (const row of week.rows) {
        const spec = items.find((item) => pairKey(item.room, item.item) === pairKey(row.room, row.item));
        if (!spec?.since || seen.has(pairKey(row.room, row.item)) || spec.since <= week.weekEnding) continue;
        seen.add(pairKey(row.room, row.item));
        problems.push({ sheet: week.sheet, row: row.row, message: `${row.item}: the register says it was added on ${spec.since}, after this week. A new record would start on the register's date, so this week's result for it would not be imported. Correct the register or the tab if that is wrong.` });
      }
    }
    const preview: WorkbookPreview = {
      fileId: payload.fileId,
      fileName: name,
      // A lab is suggested only when its code or its name is exactly the room's name. The administrator still confirms it.
      rooms: book.rooms.map((room) => ({ room, items: items.filter((item) => item.room === room).length, suggestedLabId: labs.find((lab) => lower(lab.code) === lower(room) || lower(lab.name) === lower(room))?.id ?? null })),
      weeks: book.weeks.map(({ rows: entries, ...week }) => ({ ...week, rows: entries.length })),
      items: items.map(({ model: _model, ...item }) => item),
      problems: problems.slice(0, 300),
      problemCount: problems.length,
    };
    return { result: preview, message: `Read ${book.weeks.length} weekly ${book.weeks.length === 1 ? "tab" : "tabs"} and ${items.length} items. Nothing has been imported yet.` };
  },
});

// ---- workbook.import ----------------------------------------------------------

type ImportPayload = { fileId: string; rooms: Record<string, string>; weeks: Record<string, string> };
type Skipped = { sheet: string | null; room: string; item: string; reason: string };
/** `v` is the format of the step identities. A job begun under an older format keeps it when it is resumed, so its finished steps are still recognised. */
/**
 * `planVersion` says which reading of the workbook the step list, and so the number in `next`, belongs to. It
 * goes up whenever the reader or the order of steps changes what the list contains (version 1: merged cells
 * are read for every row they cover).
 */
const PLAN_VERSION = 1;
type ImportState = { planVersion?: number; v?: number; next: number; created: number; existing: number; recorded: number; skipped: Skipped[]; items?: Record<string, string> };
export type ImportResult = Omit<ImportState, "next" | "v" | "items" | "planVersion"> & { weeks: { sheet: string; weekEnding: string }[]; note: string };

type Step = { kind: "item"; room: string; item: string } | { kind: "result"; sheet: string; room: string; item: string };

registerJob<ImportPayload, ImportState>("workbook.import", {
  title: (payload) => `Importing a workbook: ${Object.keys(payload.weeks).length} ${Object.keys(payload.weeks).length === 1 ? "week" : "weeks"}`,
  allowed: (actor) => requireAdministrator(actor, "import a workbook"),
  async accept(tx, actor, payload) {
    requireAdministrator(actor, "import a workbook");
    const source = (payload ?? {}) as Record<string, unknown>;
    if (!isUuid(source.fileId)) throw validation([{ path: "fileId", message: "Choose a workbook." }]);
    const file = await requireFileRead(tx, actor, source.fileId);
    if (file.purpose !== "import") throw validation([{ path: "fileId", message: "Choose a workbook that was sent for import." }]);
    const rooms = Object.fromEntries(Object.entries((source.rooms ?? {}) as Record<string, unknown>).filter((entry): entry is [string, string] => isUuid(entry[1])));
    if (Object.keys(rooms).length === 0) throw validation([{ path: "rooms", message: "Say which lab at least one room is." }]);
    const labs = rows<{ id: string }>(await tx.execute(sql`select id from labs where archived_at is null`)).map((lab) => lab.id);
    if (Object.values(rooms).some((labId) => !labs.includes(labId))) throw validation([{ path: "rooms", message: "Choose labs that are in use." }]);
    // Two rooms may be the same lab, but then an item named in both could not be told apart.
    if (new Set(Object.values(rooms)).size !== Object.keys(rooms).length) throw validation([{ path: "rooms", message: "Each room must be a different lab: two rooms cannot be imported into one lab." }]);
    const weeks = Object.fromEntries(Object.entries((source.weeks ?? {}) as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== ""));
    const today = rows<{ today: string }>(await tx.execute(sql`select to_char((now() at time zone 'Asia/Kuala_Lumpur')::date, 'YYYY-MM-DD') as today`))[0]!.today;
    for (const [sheet, date] of Object.entries(weeks)) {
      if (!isDate(date) || !isFriday(date)) throw validation([{ path: "weeks", message: `${sheet}: reporting weeks end on a Friday.` }]);
      if (addDays(date, -6) > today) throw validation([{ path: "weeks", message: `${sheet}: that week has not started yet.` }]);
    }
    if (new Set(Object.values(weeks)).size !== Object.keys(weeks).length) throw validation([{ path: "weeks", message: "Two tabs cannot be imported as the same week. Give each its own Friday, or leave one out." }]);
    return { payload: { fileId: source.fileId, rooms, weeks } };
  },

  async run({ db, id, actor, payload, state, progress, guard }) {
    const { book, name } = await workbookOf(db, actor, payload.fileId);
    const sheets = new Set(Object.keys(payload.weeks));
    const unknown = [...sheets].filter((sheet) => !book.weeks.some((week) => week.sheet === sheet));
    if (unknown.length) throw new AppError(409, "WORKBOOK_CHANGED", `The workbook has no tab called ${unknown.join(", ")}. Read the workbook again.`);
    const wanted = itemsOf(book, sheets).filter((item) => payload.rooms[item.room]);
    const chosen = book.weeks.filter((week) => sheets.has(week.sheet)).sort((a, b) => payload.weeks[a.sheet]!.localeCompare(payload.weeks[b.sheet]!));

    // The whole job as a fixed list of steps: first the items, then each week's results, in date order.
    const steps: Step[] = wanted.map((item): Step => ({ kind: "item", room: item.room, item: item.item }));
    for (const week of chosen) {
      const seen = new Set<string>();
      for (const row of week.rows) {
        if (!payload.rooms[row.room] || seen.has(pairKey(row.room, row.item))) continue;
        seen.add(pairKey(row.room, row.item));
        steps.push({ kind: "result", sheet: week.sheet, room: row.room, item: row.item });
      }
    }
    // Progress saved against an earlier reading of the workbook counts steps of a different list. Carrying on from
    // that number would skip some steps and repeat others, so it is stopped before anything is written. What it
    // had already recorded is kept; a new import of the same workbook finds it and does not repeat it.
    if (state && state.next > 0 && state.planVersion !== PLAN_VERSION) {
      throw new AppError(409, "IMPORT_REVIEW_REQUIRED", "This import was interrupted under an earlier version, which read the workbook differently, so its saved place no longer points at the right step. It has been stopped and nothing more was written. Start a new import of the same workbook: what is already recorded is kept and is not repeated.");
    }
    const now: ImportState = state ?? { v: 2, next: 0, created: 0, existing: 0, recorded: 0, skipped: [], items: {} };
    now.planVersion = PLAN_VERSION;
    now.items ??= {};
    // Step identities. Format 2 encodes each part separately; format 1 (jobs begun before it) joined them with ":".
    const v2 = (now.v ?? 1) >= 2;
    const itemKey = (room: string, item: string) => (v2 ? JSON.stringify(["item", lower(room), lower(item)]) : `item:${lower(room)}:${lower(item)}`);
    const resultKey = (sheet: string, room: string, item: string) => (v2 ? JSON.stringify(["result", sheet, lower(room), lower(item)]) : `result:${sheet}:${lower(room)}:${lower(item)}`);
    if (!v2) {
      const keys = steps.map((step) => (step.kind === "item" ? itemKey(step.room, step.item) : resultKey(step.sheet, step.room, step.item)));
      if (new Set(keys).size !== keys.length) throw new AppError(409, "IMPORT_REVIEW_REQUIRED", "This import was begun by an earlier version and two of its steps cannot be told apart. It has been stopped. Start a new import of the workbook: what is already recorded is kept and not repeated.");
    }
    // Every write is one transaction that first holds the job (this worker still owns it, and it has not been asked
    // to stop) and re-reads the person's account, then runs as that person through the ordinary save path.
    const save = (action: string, body: unknown, step: string) => executeMutation(db, actor, { action, requestId: stepId(id, step), payload: body }, guard);
    const already = (step: string) => lookupMutation(db, actor, stepId(id, step));

    const views = new Map<string, WeekView & { inspectionId: string; open: boolean }>();
    async function weekOf(sheet: string, room: string) {
      const key = JSON.stringify([sheet, room]);
      if (!views.has(key)) {
        const labId = payload.rooms[room]!;
        const weekEnding = payload.weeks[sheet]!;
        const opened = (await save("inspection.open", { labId, weekEnding }, `open:${labId}:${weekEnding}`)) as { inspection: { id: string } };
        const view = await getWeek(db, actor, labId, weekEnding);
        views.set(key, { ...view, inspectionId: opened.inspection.id, open: view.inspection?.status === "draft" || view.inspection?.status === "returned" });
      }
      return views.get(key)!;
    }
    const continueStep = () => undefined;
    const noRecord = (matches: number) => (matches === 0 ? "There is no record of it in that lab." : `That lab has ${matches} records with this name, and the workbook does not say which one it means.`);

    for (let index = now.next; index < steps.length; index++) {
      const step = steps[index]!;
      const skip = (reason: string) => now.skipped.push({ sheet: step.kind === "result" ? step.sheet : null, room: step.room, item: step.item, reason });
      const labId = payload.rooms[step.room]!;
      const pair = pairKey(step.room, step.item);

      if (step.kind === "item") {
        const spec = wanted.find((item) => pairKey(item.room, item.item) === pair)!;
        // When the record starts: the register's date if it gives one. Otherwise the first imported week that lists
        // THIS item, as an assumption. Never a week that only lists other things.
        const firstSeen = chosen.filter((week) => week.rows.some((row) => pairKey(row.room, row.item) === pair)).map((week) => addDays(payload.weeks[week.sheet]!, -6)).sort()[0];
        const since = spec.since ?? firstSeen;
        const create =
          spec.quantity < 1
            ? null
            : {
                kind: "equipment", tracking: spec.quantity > 1 ? "group" : "individual", quantity: spec.quantity > 1 ? spec.quantity : undefined, model: spec.model ?? undefined, inLabSince: since,
                notes: `Record made by importing "${name}".${spec.type ? ` Equipment type in the workbook: ${spec.type}.` : ""}${spec.baseline !== null && spec.largestWeek > spec.baseline ? ` The register's baseline was ${spec.baseline}; one week logged ${spec.largestWeek}.` : ""}${spec.since ? "" : " The date it has been in the lab since is assumed from the first imported week that lists it."}`,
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
          } else ensured = (await save("import.ensureItem", { labId, name: step.item, create }, itemKey(step.room, step.item))) as EnsureItemResult;
        } catch (error) {
          // A name or a value the ordinary add-item rules refuse: this item is left out and the rest carries on.
          if (!(error instanceof AppError) || error.code !== "VALIDATION") throw error;
          skip(`A record could not be made: ${error.issues[0]?.message ?? error.message}`);
        }
        if (ensured?.itemId) now.items[pair] = ensured.itemId;
        if (!ensured) continueStep();
        else if (ensured.created) now.created++;
        else if (ensured.itemId) now.existing++;
        else if (ensured.matches > 1) skip(noRecord(ensured.matches));
        else skip("The workbook gives no quantity for it, so no record was made.");
      } else {
        const key = resultKey(step.sheet, step.room, step.item);
        const sheet = chosen.find((week) => week.sheet === step.sheet)!;
        const entries = sheet.rows.filter((row) => pairKey(row.room, row.item) === pair);
        // The record found or made by this item's own step. A job begun before that was remembered looks it up again.
        const recordId = now.items[pair] ?? ((await save("import.ensureItem", { labId, name: step.item, create: null }, `find:${key}`)) as EnsureItemResult).itemId;
        if (await already(key)) now.recorded++;
        else if (!recordId) skip("There is no single record of it in that lab.");
        else {
          const week = await weekOf(step.sheet, step.room);
          const row = week.rows.find((entry) => entry.item.id === recordId && !entry.departed);
          const total = entries.reduce((sum, entry) => sum + entry.quantity, 0);
          if (!week.open) skip(`The week ending ${payload.weeks[step.sheet]} has already been submitted for that lab, so it was not changed.`);
          else if (!row) skip("The record of it does not go back to that week, so it was not part of what the lab had to check then.");
          else if (row.current) skip("It already has a result for that week, which was not overwritten.");
          else if (total > row.item.quantity) skip(`The workbook logs ${total} for that week, but the record held ${row.item.quantity}.`);
          else if (row.item.tracking === "individual" && entries.length !== 1) skip("It is one individual asset, but the workbook has several rows for it in that week.");
          else if (entries.length > 20) skip("The workbook has more than 20 rows for it in that week.");
          else {
            await save("inspection.observe", { inspectionId: week.inspectionId, itemId: recordId, expectedRevision: row.revision, groups: entries.map((entry) => groupOf(entry, name, sheet.sheet, sheet.preparedBy)) }, key);
            now.recorded++;
          }
        }
      }
      now.next = index + 1;
      await progress({ done: now.next, total: steps.length, message: step.kind === "item" ? "Making records for items the labs do not have yet." : `Recording the week ending ${payload.weeks[step.sheet]}.`, state: now });
    }
    const { next: _next, v: _v, items: _items, planVersion: _plan, ...totals } = now;
    const result: ImportResult = {
      ...totals,
      weeks: chosen.map((week) => ({ sheet: week.sheet, weekEnding: payload.weeks[week.sheet]! })),
      note: "The imported weeks are drafts. Open each one, check it against the workbook, and submit it yourself.",
    };
    return { result, message: `Made ${now.created} ${now.created === 1 ? "record" : "records"}, recorded ${now.recorded} ${now.recorded === 1 ? "result" : "results"}, skipped ${now.skipped.length}.` };
  },
});
/** One workbook row as one group of a result, saying where it came from. */
export function groupOf(entry: EntryRow, file: string, sheet: string, preparedBy: string | null) {
  // Where it came from always keeps the tab, the row and the date; a long file name or name of the person gives way.
  const short = (text: string, most: number) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);
  const where = (name: string, by: string | null) => `Imported from "${name}", tab ${sheet}, row ${entry.row}${entry.dateChecked ? `; checked ${entry.dateChecked}` : ""}${by ? ` by ${by}` : ""}.`;
  const room = 499 - entry.note.length;
  let origin = where(file, preparedBy);
  if (origin.length > room) origin = where(short(file, Math.max(12, file.length - (origin.length - room))), preparedBy ? short(preparedBy, 24) : null);
  if (origin.length > room) origin = where(short(file, 12), preparedBy ? short(preparedBy, 24) : null);
  return { quantity: entry.quantity, presence: entry.presence, condition: entry.condition, // The row's own words are kept whole (the reader has already limited them); where it came from gives way if the two do not fit.
    note: `${origin} ${entry.note}`.trim().slice(0, 500) };
}
