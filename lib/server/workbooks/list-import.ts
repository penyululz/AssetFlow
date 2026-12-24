/**
 * Importing a list somebody already keeps, as background work:
 *
 *  workbook.list.check   After the person has said what each column is: works out what every row would become, held
 *                        against the records as they are, and says it. Changes nothing.
 *  workbook.list.import  Adds the rows, one save each, through the ordinary save path. A row that is already here is
 *                        left out, so importing the same list twice adds nothing the second time.
 *  workbook.list.undo    Takes away what one import added, except records that have been changed or used since.
 *
 * Reading the file is workbook.read (workbook-import.ts), the same for every workbook.
 * These work on every site at once, so they are for this computer's own operator: a shared workspace refuses them.
 */
import { sql } from "drizzle-orm";
import { isListField, LIST_FIELDS, NEW_SITE, SHARED_FIELDS, type ListField, type ListNote, type ListResult, type ListSettings, type ListUndoResult } from "@/lib/domain/asset-list";
import { normalizeName, tidyName } from "@/lib/domain/names";
import { edition } from "@/lib/edition/server";
import type { ImportAssetResult, UndoAssetResult } from "../actions/import-asset";
import type { Actor } from "../auth";
import { rows, type Db, type Tx } from "../db";
import { AppError, forbidden, validation } from "../errors";
import { fileBytes, requireFileRead } from "../files";
import { registerJob } from "../jobs";
import { executeMutation, lookupMutation } from "../mutations";
import { localPrincipal } from "../principal";
import { isUuid } from "../query-helpers";
import { readCsv } from "./csv";
import { addingOrder, allSites, checkList, dateDoubtOf, inactiveNames, planRows, refuseManySites, siteOf } from "./list-plan";
import { loadGrids, type Grid } from "./workbook-load";
import { loadLists } from "./workbook-map";
import { stepId } from "./step-id";

/** The tabs of a stored file: an Excel workbook's, or the one of a .csv file. */
export async function gridsOf(db: Db, actor: Actor, fileId: string): Promise<{ grids: Grid[]; name: string }> {
  const file = await requireFileRead(db, actor, fileId);
  if (file.purpose !== "import") throw validation([{ path: "fileId", message: "Choose a workbook that was sent for import." }]);
  try {
    const bytes = await fileBytes(file);
    return { grids: /\.csv$/i.test(file.name) ? [readCsv(bytes, file.name)] : await loadGrids(bytes), name: file.name };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(400, "NOT_A_WORKBOOK", "This file could not be read as an Excel workbook. Save it again as .xlsx and send it again.");
  }
}

type Payload = ListSettings & { fileName: string };

/** The person's choices, checked. What only the file can settle (does it have that tab?) is checked when it is read. */
async function acceptSettings(tx: Tx, actor: Actor, payload: unknown): Promise<Payload> {
  if (await edition.sharedWorkspace(tx)) throw forbidden("A list can only be imported on the computer that keeps the records.");
  const source = (payload ?? {}) as Record<string, unknown>;
  const refuse = (path: string, message: string) => validation([{ path, message }]);
  if (!isUuid(source.fileId)) throw refuse("fileId", "Choose a file.");
  const file = await requireFileRead(tx, actor, source.fileId);
  if (file.purpose !== "import") throw refuse("fileId", "Choose a file that was sent for import.");
  if (typeof source.tab !== "string" || !Number.isInteger(source.headingRow) || (source.headingRow as number) < 1) throw refuse("headingRow", "Say which row holds the headings.");

  const columns: Record<string, ListField> = {};
  const taken = new Set<ListField>();
  for (const [column, field] of Object.entries((source.columns ?? {}) as Record<string, unknown>)) {
    if (!/^[1-9]\d{0,4}$/.test(column) || !isListField(field)) throw refuse("columns", "Choose what each column is from the list.");
    if (!SHARED_FIELDS.includes(field)) {
      if (taken.has(field)) throw refuse("columns", `Two columns are set to ${LIST_FIELDS.find((one) => one.key === field)!.label}. Choose one.`);
      taken.add(field);
    }
    columns[column] = field;
  }
  if (!(["name", "brand", "model", "type"] as const).some((field) => taken.has(field))) throw refuse("columns", "Say which column holds the item name.");
  if (source.kind !== "equipment" && source.kind !== "tool" && source.kind !== "supply") throw refuse("kind", "Choose equipment, tool or supply.");

  const sites = (await allSites(tx)).filter((site) => !site.archived);
  const known = (id: unknown): id is string => sites.some((site) => site.id === id);
  const labId = source.labId ? (known(source.labId) ? source.labId : null) : null;
  if (source.labId && !labId) throw refuse("labId", "Choose a site that is in use.");
  const newSite = !labId && typeof source.newSite === "string" ? tidyName(source.newSite) || null : null;
  if (newSite && newSite.length > 80) throw refuse("newSite", "Use 80 characters or fewer.");
  await newSiteName(tx, newSite, "newSite");
  if (!labId && !newSite && !taken.has("site")) throw refuse("labId", "Choose the site these belong to, or name a new one.");

  const words = (value: unknown, path: string, valid: (id: string) => boolean, message: string) =>
    Object.fromEntries(Object.entries((value ?? {}) as Record<string, unknown>).slice(0, 500).map(([word, id]) => {
      if (typeof id !== "string" || !valid(id)) throw refuse(path, message);
      return [normalizeName(word), id];
    }));
  const siteWords = words(source.sites, "sites", (id) => id === NEW_SITE || known(id), "Choose sites that are in use.");
  const productTypes = new Set((await loadLists(tx)).productTypes.map((choice) => choice.id));
  const types = words(source.types, "types", (id) => productTypes.has(id), "Choose product types from the list.");
  const currency = typeof source.currency === "string" ? source.currency.trim().toUpperCase() || null : null;
  if ((taken.has("cost") || currency) && !/^[A-Z]{3}$/.test(currency ?? "")) throw refuse("currency", "Give the currency as three letters, for example MYR.");
  return {
    fileId: source.fileId, fileName: file.name, tab: source.tab, headingRow: source.headingRow as number, columns, kind: source.kind, labId, newSite, sites: siteWords, types, currency,
    dates: source.dates === "mdy" ? "mdy" : "dmy", sameName: source.sameName === true,
  };
}

/** Refuses a name for a new site that a site already has, archived ones included: names are never shared. */
export async function newSiteName(tx: Tx, name: string | null, path: string) {
  if (!name) return;
  const same = rows<{ name: string; archived: boolean }>(await tx.execute(sql`select name, archived_at is not null as archived from labs where lower(name) = lower(${name})`))[0];
  if (same) throw validation([{ path, message: same.archived ? `There is an archived site called ${same.name}. Restore it under Settings, or use another name.` : `There is already a site called ${same.name}. Choose it from the list.` }]);
}

/** The file read and planned under the person's choices. */
async function planned(db: Db, actor: Actor, payload: Payload) {
  const { grids, name } = await gridsOf(db, actor, payload.fileId);
  const grid = grids.find((one) => one.name === payload.tab);
  if (!grid) throw new AppError(409, "WORKBOOK_CHANGED", `This file has no tab called ${payload.tab}. Read the file again.`);
  const lists = await loadLists(db);
  return { name, lists, dateDoubt: dateDoubtOf(grid, payload), plan: planRows(grid, payload, lists, await inactiveNames(db)) };
}

registerJob<Payload, never>("workbook.list.check", {
  title: (payload) => `Checking a list: ${payload.fileName}`,
  accept: async (tx, actor, payload) => ({ payload: await acceptSettings(tx, actor, payload) }),
  async run({ db, actor, payload, progress }) {
    await progress({ done: 0, total: 1, message: "Checking the list." });
    const { name, lists, plan, dateDoubt } = await planned(db, actor, payload);
    const { fileName: _fileName, ...settings } = payload;
    const result = await db.transaction((tx) => checkList(tx, name, settings, plan, lists, dateDoubt), { isolationLevel: "repeatable read" });
    return { result, message: `${result.add} of ${result.rows} rows can be added. Nothing has been imported yet.` };
  },
});

type State = { next: number; before: string; siteIds: Record<string, string>; created: number; units: number; skipped: ListNote[]; skippedCount: number; peopleCreated: string[]; placesCreated: string[]; sites: ListResult["sites"] };
const rowStep = (index: number) => `list:row:${index}`;
/** Refusals of one row's own values. Anything else stops the import. */
const ROW_REFUSED = ["VALIDATION", "DUPLICATE_TAG", "NAME_ARCHIVED"];

registerJob<Payload, State>("workbook.list.import", {
  title: (payload) => `Importing a list: ${payload.fileName}`,
  accept: async (tx, actor, payload) => ({ payload: await acceptSettings(tx, actor, payload) }),
  async run({ db, id, actor, payload, state, progress, guard }) {
    const { name, plan: listed } = await planned(db, actor, payload);
    const plan = addingOrder(listed);
    const save = (action: string, body: unknown, step: string) => executeMutation(db, localPrincipal(actor), { action, requestId: stepId(id, step), payload: body }, guard);
    const now: State = state ?? {
      next: 0, siteIds: {}, created: 0, units: 0, skipped: [], skippedCount: 0, peopleCreated: [], placesCreated: [], sites: [],
      // The moment the import was asked for: a record of the same name made after it is this list's own.
      before: rows<{ at: string }>(await db.execute(sql`select to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at from jobs where id = ${id}`))[0]!.at,
    };
    // Rows saved after the last note of progress are found by their step, and their answer is used as it stands.
    let resuming = state !== null;
    let sites = await allSites(db);
    if (!state) refuseManySites(plan.flatMap((entry) => { const site = siteOf(entry.siteWord, payload, sites); return "add" in site ? [site.add] : []; }));
    if (!state) await progress({ done: 0, total: plan.length, message: "Starting the import.", state: now });

    for (let index = now.next; index < plan.length; index++) {
      const entry = plan[index]!;
      const skip = (message: string) => {
        now.skippedCount++;
        if (now.skipped.length < 300) now.skipped.push({ row: entry.row, item: entry.item, message });
      };
      const site = entry.left ? { why: entry.left } : siteOf(entry.siteWord, payload, sites);
      if ("why" in site) skip(site.why);
      else {
        let labId = "id" in site ? site.id : now.siteIds[normalizeName(site.add)];
        if (!labId && "add" in site) {
          const { lab } = (await save("lab.create", { name: site.add }, `list:site:${normalizeName(site.add)}`)) as { lab: ListResult["sites"][number] };
          labId = now.siteIds[normalizeName(site.add)] = lab.id;
          now.sites.push({ id: lab.id, code: lab.code, name: lab.name });
          sites = [...sites, { ...lab, archived: false }];
          await progress({ done: index, state: now });
        }
        const before = resuming ? await lookupMutation(db, actor, stepId(id, rowStep(index))) : null;
        if (!before) resuming = false;
        try {
          const done = (before?.result ?? (await save("import.asset", {
            labId, create: entry.create, place: entry.place, placeHeading: entry.placeHeading, personName: entry.person, purchase: entry.purchase, warrantyEnd: entry.warrantyEnd,
            before: now.before, sameName: payload.sameName, origin: { file: name, tab: payload.tab, row: entry.row },
          }, rowStep(index)))) as ImportAssetResult;
          if (done.itemId === null) skip(done.skipped);
          else {
            now.created++;
            now.units += done.units;
            const lab = sites.find((one) => one.id === labId)?.name ?? "";
            if (now.placesCreated.length < 300) now.placesCreated.push(...done.placesCreated.map((place) => `${lab}: ${place}`));
            if (done.personCreated && now.peopleCreated.length < 300) now.peopleCreated.push(done.personCreated);
          }
        } catch (error) {
          if (!(error instanceof AppError) || !ROW_REFUSED.includes(error.code)) throw error;
          skip(error.issues[0]?.message ?? error.message);
        }
      }
      now.next = index + 1;
      if (now.next % 20 === 0 || now.next === plan.length) await progress({ done: now.next, total: plan.length, message: "Adding the rows of the list.", state: now });
    }
    const { next: _next, before: _before, siteIds: _siteIds, ...totals } = now;
    const result: ListResult = { fileName: name, ...totals, skipped: [...totals.skipped].sort((a, b) => a.row - b.row) };
    return { result, message: `Added ${now.created} ${now.created === 1 ? "record" : "records"}, left out ${now.skippedCount}.` };
  },
});

type UndoState = { next: number; removed: number; gone: number; kept: ListUndoResult["kept"]; keptCount: number };

registerJob<{ jobId: string; fileName: string; total: number }, UndoState>("workbook.list.undo", {
  title: (payload) => `Undoing an import: ${payload.fileName}`,
  async accept(tx, _actor, payload) {
    if (await edition.sharedWorkspace(tx)) throw forbidden("A list can only be imported on the computer that keeps the records.");
    const jobId = (payload as { jobId?: unknown } | null)?.jobId;
    const job = isUuid(jobId) ? rows<{ id: string; status: string; total: number | null; file: string }>(await tx.execute(sql`select id, status, total, payload->>'fileName' as file from jobs where id = ${jobId} and kind = 'workbook.list.import'`))[0] : undefined;
    if (!job) throw validation([{ path: "jobId", message: "Choose an import of a list." }]);
    if (job.status === "queued" || job.status === "running") throw validation([{ path: "jobId", message: "That import is still going. Stop it first, then undo it." }]);
    return { payload: { jobId: job.id, fileName: job.file, total: job.total ?? 0 } };
  },
  async run({ db, id, actor, payload, state, progress, guard }) {
    // What the import made is known from its own saved steps, so a record is never looked for by its name.
    const steps = Array.from({ length: payload.total }, (_, index) => stepId(payload.jobId, rowStep(index)));
    const made: { itemId: string; version: number }[] = [];
    for (let from = 0; from < steps.length; from += 500) {
      const found = rows<{ request_id: string; result: ImportAssetResult | null }>(await db.execute(sql`
        select request_id, result from mutation_requests where action = 'import.asset' and request_id in (${sql.join(steps.slice(from, from + 500).map((step) => sql`${step}::uuid`), sql`, `)})`));
      const byStep = new Map(found.map((row) => [row.request_id, row.result]));
      for (const step of steps.slice(from, from + 500)) {
        const result = byStep.get(step);
        if (result && result.itemId !== null) made.push({ itemId: result.itemId, version: result.version });
      }
    }
    const now: UndoState = state ?? { next: 0, removed: 0, gone: 0, kept: [], keptCount: 0 };
    for (let index = now.next; index < made.length; index++) {
      const done = (await executeMutation(db, localPrincipal(actor), { action: "import.undoAsset", requestId: stepId(id, `undo:${index}`), payload: made[index] }, guard)) as UndoAssetResult;
      if ("removed" in done) now.removed++;
      else if ("gone" in done) now.gone++;
      else {
        now.keptCount++;
        if (now.kept.length < 300) now.kept.push({ item: done.item, reason: done.kept });
      }
      now.next = index + 1;
      if (now.next % 20 === 0 || now.next === made.length) await progress({ done: now.next, total: made.length, message: "Removing what the import added.", state: now });
    }
    const { next: _next, ...result } = now;
    return { result, message: `Removed ${now.removed} ${now.removed === 1 ? "record" : "records"}, kept ${now.keptCount}.` };
  },
});
