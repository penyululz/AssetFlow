/**
 * Room-by-room physical audits of a site (named apart from the `audit()` history helpers).
 *
 * - A room is a top-level place of the site that is not archived, read live (plan ruling P3). A place inside
 *   it, such as a cabinet, is checked as part of the room and shows as a group in the room's list.
 * - An item is expected in a room when its place is the room or anything inside it, and it is not archived,
 *   active, not a supply, not in transit and not fitted in another item.
 * - Each scan, tick, count, move and room-done is its own write; the audit row is locked first, so writes to
 *   one audit run one at a time and a closed audit refuses them all.
 * - Missing is worked out, not stored, while the audit is open: an expected item of a done room with no line
 *   and not checked out, and a group counted short in a done room (its one line holds the count and the
 *   group's quantity). Finishing fixes it: a `missing` line for each expected item of a done room with no
 *   line at all, and the count per room in `audit_places.missing` (plan ruling P2).
 * - A line from another site never counts toward missing or verified.
 */
import { sql, type SQL } from "drizzle-orm";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, notFound, validation, type Issue } from "../errors";
import { placesGuard } from "../guards";
import { runItemPlace } from "../sites/places";
import { iso, isUuid } from "../query-helpers";
import { lookupCode, normaliseCode } from "../assets/scan";

/** `AU-00001`, written like a transfer's `TR-00001`. */
export const auditRef = (number: number) => `AU-${String(number).padStart(5, "0")}`;
const transferRef = (number: number) => `TR-${String(number).padStart(5, "0")}`;

export type AuditStatus = "open" | "finished" | "cancelled";
export type LineResult = "found" | "moved" | "wrong_place" | "other_site" | "unexpected" | "missing";

export type AuditCounts = {
  /** Found lines, except items not active and groups counted 0 (those are in `notActive` and missing). */
  found: number;
  moved: number;
  wrongPlace: number;
  otherSite: number;
  unexpected: number;
  /** Null until it is known: in the list, until the audit is finished; in an audit, until a room is done. */
  missing: number | null;
  roomsDone: number;
  /** Found, but retired, disposed, lost or archived (as in the summary). */
  notActive: number;
};

export type AuditSummary = {
  id: string;
  ref: string;
  labId: string;
  labName: string;
  status: AuditStatus;
  note: string | null;
  cancelReason: string | null;
  startedAt: string;
  startedBy: string;
  finishedAt: string | null;
  finishedBy: string | null;
  version: number;
  counts: AuditCounts;
};

export type AuditRoomSummary = { placeId: string; name: string; done: boolean; expected: number; recorded: number; missing: number | null };

export type AuditDetail = AuditSummary & { rooms: AuditRoomSummary[]; counts: AuditCounts & { rooms: number } };

export type AuditLine = {
  id: string;
  /** The room it was recorded in. */
  placeId: string;
  placeName: string;
  itemId: string | null;
  tag: string | null;
  name: string | null;
  scannedText: string;
  result: LineResult;
  quantity: number | null;
  expectedQuantity: number | null;
  recordedBy: string;
  recordedAt: string;
  /** "Found — recorded as lost", "fitted in <tag>", "in transit on <TR ref>", "found <n> of <quantity>", joined by "; ". */
  note: string | null;
  /** Where the item is recorded as kept now (full path), for a line in the wrong place. */
  itemPlace: string | null;
  /** The item's site, for a line from another site. */
  itemLab: string | null;
  /** The item's version, sent back with "Move it here". */
  itemVersion: number | null;
};

export type RoomItem = {
  itemId: string;
  tag: string;
  name: string;
  tracking: "individual" | "group";
  quantity: number;
  state: "not_found" | "found" | "elsewhere" | "checked_out" | "missing";
  /** "found <n> of <quantity>", "Missing <n> of <n>" for a group counted 0, the room it was found in, or "Checked out to <who>". */
  note: string | null;
};

export type AuditRoom = {
  auditId: string;
  ref: string;
  status: AuditStatus;
  placeId: string;
  name: string;
  done: boolean;
  /** The items expected here, grouped by the place they sit in: the room first, then what is inside it in tree order. */
  groups: { placeId: string; path: string; items: RoomItem[] }[];
  /** What was recorded in this room, newest first. */
  lines: AuditLine[];
};

/** Every place with its full path and the top-level place (room) it belongs to. */
const placeTree = sql`tree as (
  select p.id, p.lab_id, p.name::text as path, p.id as room_id, p.archived_at from places p where p.parent_id is null
  union all
  select p.id, p.lab_id, tree.path || ' › ' || p.name, tree.room_id, p.archived_at from places p join tree on p.parent_id = tree.id)`;

/** The conditions that make an item expected in its place's room (the item is `i`). */
const expectedItem = sql`i.archived_at is null and i.lifecycle = 'active' and i.tracking <> 'stock' and i.transit_order_id is null and i.parent_id is null`;

/** An item seen at the site: the line results that verify it (a line from another site never does). */
const SEEN = sql`('found','moved','wrong_place')`;

/** A group line (`l`) counted short: the rest of the group is missing, in the room it was counted in. */
const shortLine = sql`l.result in ${SEEN} and l.expected_quantity is not null and l.quantity < l.expected_quantity`;

/** A group line (`l`) counted 0: none of it was seen, so it is only missing, never found or verified. */
const zeroLine = sql`l.expected_quantity is not null and l.quantity = 0`;

/** A zero line (`l`) of an audit (`a`) left out of the found counts: a cancelled audit lists it under its result, as recorded. */
const zeroOut = sql`(${zeroLine} and a.status <> 'cancelled')`;

/** "Missing 2 of 5", for a group. */
const missingOf = (missing: number, of: number) => `Missing ${missing} of ${of}`;

// ---- reads ------------------------------------------------------------------

type SummaryRow = Omit<AuditSummary, "ref" | "counts"> & { number: number } & Omit<AuditCounts, never>;

async function readSummaries(tx: Tx, where: SQL): Promise<AuditSummary[]> {
  const found = rows<SummaryRow>(
    await tx.execute(sql`
      select a.id, a.number, a.lab_id as "labId", lb.name as "labName", a.status, a.note, a.cancel_reason as "cancelReason",
        ${iso("a.started_at")} as "startedAt", su.name as "startedBy", ${iso("a.finished_at")} as "finishedAt", fu.name as "finishedBy", a.version,
        c.found, c.not_active as "notActive", c.moved, c.wrong_place as "wrongPlace", c.other_site as "otherSite", c.unexpected,
        (select sum(ap.missing)::int from audit_places ap where ap.audit_id = a.id and ap.done_at is not null) as missing,
        (select count(*)::int from audit_places ap where ap.audit_id = a.id and ap.done_at is not null) as "roomsDone"
      from audits a join labs lb on lb.id = a.lab_id join users su on su.id = a.started_by left join users fu on fu.id = a.finished_by
        cross join lateral (
          select count(*) filter (where l.result = 'found' and not (${zeroOut}) and not coalesce(i.lifecycle <> 'active' or i.archived_at is not null, false))::int as found,
            count(*) filter (where l.result = 'found' and not (${zeroOut}) and coalesce(i.lifecycle <> 'active' or i.archived_at is not null, false))::int as not_active,
            count(*) filter (where l.result = 'moved' and not (${zeroOut}))::int as moved,
            count(*) filter (where l.result = 'wrong_place' and not (${zeroOut}))::int as wrong_place, count(*) filter (where l.result = 'other_site')::int as other_site,
            count(*) filter (where l.result = 'unexpected')::int as unexpected
          from audit_lines l left join items i on i.id = l.item_id where l.audit_id = a.id) c
      where ${where} order by a.number desc`),
  );
  return found.map(({ number, found: f, notActive, moved, wrongPlace, otherSite, unexpected, missing, roomsDone, ...rest }) => ({
    ...rest,
    ref: auditRef(number),
    // A cancelled audit works nothing out: no missing.
    counts: { found: f, moved, wrongPlace, otherSite, unexpected, missing: rest.status === "cancelled" ? null : missing, roomsDone, notActive },
  }));
}

/** Audits, newest first, of one site or of all. */
export async function listAudits(tx: Tx, _actor: Actor, query: { labId?: string } = {}): Promise<AuditSummary[]> {
  if (query.labId !== undefined && !isUuid(query.labId)) return [];
  return readSummaries(tx, query.labId ? sql`a.lab_id = ${query.labId}` : sql`true`);
}

type RoomRow = { placeId: string; name: string; done: boolean; storedMissing: number | null; expected: number; recorded: number; liveMissing: number };

/**
 * The rooms of an audit.
 * - Open: the site's top-level places in use, and any other top-level place the audit already names (live, P3).
 * - Finished or cancelled: exactly its `audit_places` rows (closing adds a row for every room that had none),
 *   with each room's name as it is now.
 */
async function readRooms(tx: Tx, audit: { id: string; labId: string; status: AuditStatus }, onlyPlace?: string): Promise<AuditRoomSummary[]> {
  const found = rows<RoomRow>(
    await tx.execute(sql`
      with recursive ${placeTree},
      expected as (
        select i.id, tree.room_id from items i join tree on tree.id = i.place_id where i.lab_id = ${audit.labId} and ${expectedItem}),
      state as (
        select e.id, e.room_id, (l.id is not null) as recorded,
          exists (select 1 from checkouts c where c.item_id = e.id and c.status = 'active') as checked_out
        from expected e left join audit_lines l on l.audit_id = ${audit.id} and l.item_id = e.id)
      select r.id as "placeId", r.name, (ap.done_at is not null) as done, ap.missing as "storedMissing",
        (select count(*)::int from state s where s.room_id = r.id) as expected,
        (select count(*)::int from audit_lines l where l.audit_id = ${audit.id} and l.place_id = r.id and l.result <> 'missing') as recorded,
        -- An item with a line is never missing, wherever the line is; a group counted short is, in the room it was counted in.
        (select count(*)::int from state s where s.room_id = r.id and not s.recorded and not s.checked_out)
          + (select count(*)::int from audit_lines l where l.audit_id = ${audit.id} and l.place_id = r.id and ${shortLine}) as "liveMissing"
      ${
        audit.status === "open"
          ? sql`from places r left join audit_places ap on ap.audit_id = ${audit.id} and ap.place_id = r.id
      where r.lab_id = ${audit.labId} and r.parent_id is null
        and (r.archived_at is null or ap.place_id is not null or exists (select 1 from audit_lines l where l.audit_id = ${audit.id} and l.place_id = r.id))`
          : sql`from audit_places ap join places r on r.id = ap.place_id where ap.audit_id = ${audit.id}`
      }
        ${onlyPlace ? sql`and r.id = ${onlyPlace}` : sql``}
      order by lower(r.name), r.id`),
  );
  return found.map((room) => ({
    placeId: room.placeId,
    name: room.name,
    done: room.done,
    expected: room.expected,
    recorded: room.recorded,
    // Finished: the count fixed at finish. Cancelled: nothing is worked out.
    missing: !room.done || audit.status === "cancelled" ? null : audit.status === "open" ? room.liveMissing : (room.storedMissing ?? 0),
  }));
}

async function readHead(tx: Tx, id: string): Promise<AuditSummary> {
  const head = isUuid(id) ? (await readSummaries(tx, sql`a.id = ${id}`))[0] : undefined;
  if (!head) throw notFound("That audit no longer exists.");
  return head;
}

/** One audit with its rooms and counts. */
export async function getAudit(tx: Tx, _actor: Actor, id: string): Promise<AuditDetail> {
  const head = await readHead(tx, id);
  const rooms = await readRooms(tx, head);
  const done = rooms.filter((room) => room.done);
  return {
    ...head,
    rooms,
    counts: {
      ...head.counts,
      missing: head.status === "cancelled" ? null : done.length ? done.reduce((sum, room) => sum + (room.missing ?? 0), 0) : head.counts.missing,
      roomsDone: done.length,
      rooms: rooms.length,
    },
  };
}

type LineRow = Omit<AuditLine, "note"> & { lifecycle: string | null; archived: boolean | null; parentTag: string | null; transitNumber: number | null };

/** The note a line carries, worked out from the item as it is now. */
function lineNote(row: LineRow): string | null {
  if (!row.itemId || !["found", "moved", "wrong_place"].includes(row.result)) return null;
  const parts: string[] = [];
  if (row.lifecycle && row.lifecycle !== "active") parts.push(`Found — recorded as ${row.lifecycle}`);
  else if (row.archived) parts.push("Found — recorded as archived");
  if (row.parentTag) parts.push(`fitted in ${row.parentTag}`);
  if (row.transitNumber !== null) parts.push(`in transit on ${transferRef(row.transitNumber)}`);
  // A group counted 0 was not seen: it is missing, never "found 0 of 5".
  if (row.expectedQuantity !== null) parts.push(row.quantity === 0 ? missingOf(row.expectedQuantity, row.expectedQuantity) : `found ${row.quantity} of ${row.expectedQuantity}`);
  return parts.length ? parts.join("; ") : null;
}

async function readLineRows(tx: Tx, auditId: string, where: SQL, scoped=false): Promise<LineRow[]> {
  return rows<LineRow>(
    await tx.execute(sql`
      with recursive ${placeTree}
      select l.id, l.place_id as "placeId", r.name as "placeName", i.id as "itemId", i.tag, n.name, l.scanned_text as "scannedText", l.result,
        case when i.id is not null then l.quantity end as quantity, case when i.id is not null then l.expected_quantity end as "expectedQuantity", u.name as "recordedBy", ${iso("l.recorded_at")} as "recordedAt",
        case when l.result = 'wrong_place' then ip.path end as "itemPlace",
        case when l.result = 'other_site' then il.name end as "itemLab",
        i.version as "itemVersion", i.lifecycle, (i.archived_at is not null) as archived, pi.tag as "parentTag", t.number as "transitNumber"
      from audit_lines l join places r on r.id = l.place_id join users u on u.id = l.recorded_by
        left join items i on i.id = l.item_id
          ${scoped?sql`and i.lab_id=(select lab_id from audits where id=l.audit_id)`:sql``}
        left join item_names n on n.id = i.name_id
        left join items pi on pi.id = i.parent_id left join transfer_orders t on t.id = i.transit_order_id
        left join labs il on il.id = i.lab_id left join tree ip on ip.id = i.place_id
      where l.audit_id = ${auditId} and ${where}
      order by l.recorded_at desc, l.id`),
  );
}

function toLine(row: LineRow): AuditLine {
  const { lifecycle: _lifecycle, archived: _archived, parentTag: _parentTag, transitNumber: _transitNumber, ...line } = row;
  return { ...line, note: lineNote(row) };
}

async function readLines(tx: Tx, auditId: string, where: SQL, scoped=false): Promise<AuditLine[]> {
  return (await readLineRows(tx, auditId, where,scoped)).map(toLine);
}

type ItemRow = {
  groupPlaceId: string;
  path: string;
  itemId: string;
  tag: string;
  name: string;
  tracking: "individual" | "group";
  quantity: number;
  lineResult: LineResult | null;
  lineQuantity: number | null;
  lineExpected: number | null;
  linePlaceId: string | null;
  linePlaceName: string | null;
  checkedOutTo: string | null;
};

/** A room of an audit: its expected items grouped by nested place, each with its state, and the lines recorded in it. */
export async function getAuditRoom(tx: Tx, _actor: Actor, auditId: string, placeId: string, scoped=false): Promise<AuditRoom> {
  const head = await readHead(tx, auditId);
  const room = isUuid(placeId) ? (await readRooms(tx, head, placeId))[0] : undefined;
  if (!room) throw notFound("That room is not part of this audit.");
  const items = rows<ItemRow>(
    await tx.execute(sql`
      with recursive ${placeTree}
      select tree.id as "groupPlaceId", tree.path, i.id as "itemId", i.tag, n.name, i.tracking, i.quantity,
        l.result as "lineResult", l.quantity as "lineQuantity", l.expected_quantity as "lineExpected", l.place_id as "linePlaceId", lr.name as "linePlaceName",
        (select string_agg(${scoped?sql`'a borrower'::text`:sql`c.recipient_name`}, ', ' order by c.number) from checkouts c where c.item_id = i.id and c.status = 'active') as "checkedOutTo"
      from tree join items i on i.place_id = tree.id join item_names n on n.id = i.name_id
        left join audit_lines l on l.audit_id = ${head.id} and l.item_id = i.id left join places lr on lr.id = l.place_id
      where tree.room_id = ${room.placeId} and i.lab_id = ${head.labId} and ${expectedItem}
      order by lower(tree.path), lower(i.tag), i.id`),
  );
  const groups: AuditRoom["groups"] = [{ placeId: room.placeId, path: room.name, items: [] }];
  for (const row of items) {
    let group = groups.find((entry) => entry.placeId === row.groupPlaceId);
    if (!group) groups.push((group = { placeId: row.groupPlaceId, path: row.path, items: [] }));
    group.items.push({ itemId: row.itemId, tag: row.tag, name: row.name, tracking: row.tracking, quantity: row.quantity, ...stateOf(row, room) });
  }
  return {
    auditId: head.id,
    ref: head.ref,
    status: head.status,
    placeId: room.placeId,
    name: room.name,
    done: room.done,
    groups,
    lines: await readLines(tx, head.id, sql`l.place_id = ${room.placeId} and l.result <> 'missing'`,scoped),
  };
}

function stateOf(row: ItemRow, room: AuditRoomSummary): Pick<RoomItem, "state" | "note"> {
  if (row.lineResult === "missing") return { state: "missing", note: null };
  if (row.lineResult) {
    // A line's place is always a room, so "found here" is the line being in this room.
    if (row.linePlaceId !== room.placeId) return { state: "elsewhere", note: row.linePlaceName };
    // A group counted 0 here is missing here, as the summary has it.
    if (row.lineExpected !== null && row.lineQuantity === 0) return { state: "missing", note: missingOf(row.lineExpected, row.lineExpected) };
    return { state: "found", note: row.lineExpected !== null ? `found ${row.lineQuantity} of ${row.lineExpected}` : null };
  }
  if (row.checkedOutTo) return { state: "checked_out", note: `Checked out to ${row.checkedOutTo}` };
  return { state: room.done ? "missing" : "not_found", note: null };
}

// ---- the summary and the finish preview ---------------------------------------

/** One entry of a summary list: a line, a group's shortfall, or an expected item. */
export type SummaryEntry = {
  /** The line it comes from; null for an item listed as missing (audit still open) or not checked. */
  lineId: string | null;
  itemId: string | null;
  tag: string | null;
  name: string | null;
  scannedText: string | null;
  /** "Found", "Found (moved)", "In the wrong place", "From another site", "Unexpected", "Missing" or "Not checked". */
  label: string;
  /** The line's note, or "Missing <n> of <quantity>" for a group. */
  note: string | null;
  /** Where an item in the wrong place is recorded as kept now (full path). */
  itemPlace: string | null;
  /** The site of an item from another site. */
  itemLab: string | null;
};

export type SummaryLists = {
  found: SummaryEntry[];
  moved: SummaryEntry[];
  wrongPlace: SummaryEntry[];
  otherSite: SummaryEntry[];
  unexpected: SummaryEntry[];
  /** Found, but retired, disposed, lost or archived: for someone to follow up. */
  notActive: SummaryEntry[];
  missing: SummaryEntry[];
  /** The expected items of a room that was not marked done, with no line. */
  notChecked: SummaryEntry[];
};

export type AuditSummaryCounts = {
  found: number;
  moved: number;
  wrongPlace: number;
  otherSite: number;
  unexpected: number;
  missing: number;
  notActive: number;
  roomsNotChecked: number;
};

export type AuditSummaryRoom = { placeId: string; name: string; done: boolean; lists: SummaryLists };

export type AuditSummaryView = Omit<AuditSummary, "counts"> & { counts: AuditSummaryCounts; rooms: AuditSummaryRoom[] };

const RESULT_LABEL: Record<Exclude<LineResult, "missing">, string> = {
  found: "Found",
  moved: "Found (moved)",
  wrong_place: "In the wrong place",
  other_site: "From another site",
  unexpected: "Unexpected",
};

const LIST_OF: Record<Exclude<LineResult, "missing">, keyof SummaryLists> = {
  found: "found",
  moved: "moved",
  wrong_place: "wrongPlace",
  other_site: "otherSite",
  unexpected: "unexpected",
};

const emptyLists = (): SummaryLists => ({ found: [], moved: [], wrongPlace: [], otherSite: [], unexpected: [], notActive: [], missing: [], notChecked: [] });

const entryOf = (line: AuditLine, label: string, note: string | null): SummaryEntry => ({
  lineId: line.id,
  itemId: line.itemId,
  tag: line.tag,
  name: line.name,
  scannedText: line.scannedText,
  label,
  note,
  itemPlace: line.itemPlace,
  itemLab: line.itemLab,
});

type Unrecorded = { itemId: string; tag: string; name: string; roomId: string; tracking: "individual" | "group"; quantity: number };

/**
 * The summary of an audit: its counts, then each room's lists by result.
 * - A finished audit reads missing from its lines (the `missing` lines and the groups counted short), so it
 *   does not change when items move later. An open one works missing out as the rooms show it.
 * - A room not marked done lists its expected items that have no line as "Not checked", never as missing.
 */
export async function getAuditSummary(tx: Tx, _actor: Actor, id: string, scoped=false): Promise<AuditSummaryView> {
  const head = await readHead(tx, id);
  const rooms = await readRooms(tx, head);
  const byRoom = new Map<string, AuditSummaryRoom>(rooms.map((room) => [room.placeId, { placeId: room.placeId, name: room.name, done: room.done, lists: emptyLists() }]));
  const lineRows = await readLineRows(tx, head.id, sql`true`,scoped);
  // A line is always in a room; should that place have stopped being a room since, it is still listed.
  const strays = [...new Set(lineRows.map((row) => row.placeId).filter((placeId) => !byRoom.has(placeId)))];
  if (strays.length) {
    const done = rows<{ placeId: string }>(
      await tx.execute(sql`select place_id as "placeId" from audit_places where audit_id = ${head.id} and done_at is not null`),
    ).map((row) => row.placeId);
    for (const row of lineRows)
      if (!byRoom.has(row.placeId)) byRoom.set(row.placeId, { placeId: row.placeId, name: row.placeName, done: done.includes(row.placeId), lists: emptyLists() });
  }

  for (const row of lineRows) {
    const room = byRoom.get(row.placeId)!;
    const line = toLine(row);
    if (row.result === "missing") {
      room.lists.missing.push(entryOf(line, "Missing", row.expectedQuantity !== null ? missingOf(row.quantity ?? 0, row.expectedQuantity) : null));
      continue;
    }
    const seen = row.result === "found" || row.result === "moved" || row.result === "wrong_place";
    // A group counted 0 was not seen: in a done room it is listed only as missing, never as found.
    const none = seen && row.expectedQuantity !== null && (row.quantity ?? 0) === 0;
    const notActive = row.result === "found" && row.itemId !== null && ((row.lifecycle !== null && row.lifecycle !== "active") || row.archived === true);
    const list = notActive ? "notActive" : LIST_OF[row.result];
    if (!none) room.lists[list].push(entryOf(line, RESULT_LABEL[row.result], line.note));
    else if (head.status === "cancelled" || !room.done) {
      // Nothing works it out as missing here, so it is listed with what was counted: under its result in a
      // cancelled audit (which lists only what was recorded), with the room's other unchecked items otherwise.
      const counted = (line.note ?? "").replace(missingOf(row.expectedQuantity!, row.expectedQuantity!), `found 0 of ${row.expectedQuantity}`);
      if (head.status === "cancelled") room.lists[list].push(entryOf(line, RESULT_LABEL[row.result], counted));
      else room.lists.notChecked.push(entryOf(line, "Not checked", counted));
    }
    // A group counted short: the rest is missing in the room it was counted in, once that room is done
    // (a cancelled audit works nothing out).
    if (seen && room.done && head.status !== "cancelled" && row.expectedQuantity !== null && (row.quantity ?? 0) < row.expectedQuantity)
      room.lists.missing.push(entryOf(line, "Missing", missingOf(row.expectedQuantity - (row.quantity ?? 0), row.expectedQuantity)));
  }

  // Expected items with no line: missing in a done room while the audit is open, not checked in a room not done.
  // A cancelled audit lists only what was recorded.
  const unrecorded = head.status === "cancelled" ? [] : rows<Unrecorded>(
    await tx.execute(sql`
      with recursive ${placeTree}
      select i.id as "itemId", i.tag, n.name, tree.room_id as "roomId", i.tracking, i.quantity
      from items i join tree on tree.id = i.place_id join item_names n on n.id = i.name_id join audits a on a.id = ${head.id}
      where i.lab_id = ${head.labId} and ${expectedItem}
        and (a.finished_at is null or i.created_at <= a.finished_at)
        and not exists (select 1 from audit_lines l where l.audit_id = a.id and l.item_id = i.id)
        and not exists (select 1 from checkouts c where c.item_id = i.id and c.status = 'active')`),
  );
  for (const item of unrecorded) {
    const room = byRoom.get(item.roomId);
    if (!room || (room.done && head.status !== "open")) continue;
    const entry: SummaryEntry = { lineId: null, itemId: item.itemId, tag: item.tag, name: item.name, scannedText: null, label: room.done ? "Missing" : "Not checked", note: null, itemPlace: null, itemLab: null };
    if (room.done && item.tracking === "group") entry.note = missingOf(item.quantity, item.quantity);
    room.lists[room.done ? "missing" : "notChecked"].push(entry);
  }

  const sortKey = (entry: SummaryEntry) => (entry.tag ?? entry.scannedText ?? "").toLowerCase();
  const all = [...byRoom.values()];
  for (const room of all) for (const list of Object.values(room.lists) as SummaryEntry[][]) list.sort((a, b) => sortKey(a).localeCompare(sortKey(b)) || String(a.lineId).localeCompare(String(b.lineId)));
  const total = (key: keyof SummaryLists) => all.reduce((sum, room) => sum + room.lists[key].length, 0);
  return {
    ...head,
    counts: {
      found: total("found"),
      moved: total("moved"),
      wrongPlace: total("wrongPlace"),
      otherSite: total("otherSite"),
      unexpected: total("unexpected"),
      missing: total("missing"),
      notActive: total("notActive"),
      roomsNotChecked: all.filter((room) => !room.done).length,
    },
    rooms: all,
  };
}

/** The rooms not marked done, for the confirmation before finishing ("<n> rooms not checked: …"). */
export async function finishPreview(tx: Tx, _actor: Actor, id: string): Promise<{ notChecked: string[] }> {
  const head = await readHead(tx, id);
  return { notChecked: (await readRooms(tx, head)).filter((room) => !room.done).map((room) => room.name) };
}

// ---- shared pieces of the actions -------------------------------------------

type Locked = { id: string; lab_id: string; number: number };

/** Locks an audit for a change. Refuses one that is finished or cancelled. */
async function lockOpen(tx: Tx, auditId: string): Promise<Locked & { version: number }> {
  const found = rows<Locked & { status: AuditStatus; version: number }>(
    await tx.execute(sql`select id, lab_id, number, status, version from audits where id = ${auditId} for update`),
  )[0];
  if (!found) throw notFound("That audit no longer exists.");
  if (found.status === "finished") throw conflict("AUDIT_CLOSED", "This audit is finished.");
  if (found.status === "cancelled") throw conflict("AUDIT_CLOSED", "This audit was cancelled.");
  return found;
}

/**
 * A room of the audit's site: a top-level place in use. Reopening also takes an archived one, since a room
 * archived after it was marked done still shows in the audit's rooms; nothing can be recorded in it.
 */
async function requireRoom(tx: Tx, labId: string, placeId: string, options: { archived?: boolean } = {}): Promise<{ name: string }> {
  const found = rows<{ name: string }>(
    await tx.execute(sql`
      select name from places where id = ${placeId} and lab_id = ${labId} and parent_id is null ${options.archived ? sql`` : sql`and archived_at is null`}`),
  )[0];
  if (!found) throw validation([{ path: "placeId", message: "Choose a room of this site." }]);
  return found;
}

/** Every change to an audit moves its version on and writes one history row on the audit. */
async function changed(tx: Tx, actor: Actor, audit: Locked, action: string, detail: Record<string, unknown>) {
  await tx.execute(sql`update audits set version = version + 1 where id = ${audit.id}`);
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, ${action}, 'audit', ${audit.id}, ${audit.lab_id}, ${JSON.stringify({ ref: auditRef(audit.number), ...detail })}::jsonb)`);
}

async function lockLine(tx: Tx, auditId: string, lineId: string) {
  const line = rows<{ id: string; item_id: string | null; place_id: string; result: LineResult; quantity: number | null; expected_quantity: number | null }>(
    await tx.execute(sql`select id, item_id, place_id, result, quantity, expected_quantity from audit_lines where id = ${lineId} and audit_id = ${auditId} for update`),
  )[0];
  if (!line) throw notFound("That line is no longer in this audit.");
  return line;
}

const oneLine = async (tx: Tx, auditId: string, lineId: string) => (await readLines(tx, auditId, sql`l.id = ${lineId}`))[0]!;

function requireAudit(source: Record<string, unknown>, issues: Issue[]) {
  if (!isUuid(source.auditId)) issues.push({ path: "auditId", message: "That audit no longer exists." });
}

// ---- audit.start ------------------------------------------------------------

export type AuditStartInput = { labId: string; note: string | null };
export function parseAuditStart(payload: unknown): AuditStartInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  if (!isUuid(source.labId)) issues.push({ path: "labId", message: "Choose the site." });
  const note = typeof source.note === "string" ? source.note.trim().replace(/\s+/g, " ") || null : null;
  if (note && note.length > 500) issues.push({ path: "note", message: "Use 500 characters or fewer." });
  if (issues.length) throw validation(issues);
  return { labId: source.labId as string, note };
}

/** Starts an audit of a site. One open audit per site. */
export async function runAuditStart(tx: Tx, actor: Actor, input: AuditStartInput) {
  // The site's row is held, so two starts for one site run one after the other and the second sees the first.
  const lab = rows<{ name: string; archived: boolean }>(
    await tx.execute(sql`select name, archived_at is not null as archived from labs where id = ${input.labId} for no key update`),
  )[0];
  if (!lab || lab.archived) throw validation([{ path: "labId", message: "Choose a site that is in use." }]);
  const open = rows<{ number: number }>(await tx.execute(sql`select number from audits where lab_id = ${input.labId} and status = 'open'`))[0];
  if (open) throw conflict("AUDIT_OPEN", `${lab.name} already has an open audit, ${auditRef(open.number)}.`);
  const created = rows<Locked>(
    await tx.execute(sql`insert into audits (lab_id, note, started_by) values (${input.labId}, ${input.note}, ${actor.id}) returning id, lab_id, number`),
  )[0]!;
  await tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
    values (${actor.id}, 'audit.start', 'audit', ${created.id}, ${created.lab_id}, ${JSON.stringify({ ref: auditRef(created.number), note: input.note })}::jsonb)`);
  return { audit: await getAudit(tx, actor, created.id) };
}

// ---- audit.record (a scan, or a tick that sends the tag) ----------------------

export type AuditRecordInput = { auditId: string; placeId: string; code: string };
export function parseAuditRecord(payload: unknown): AuditRecordInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  requireAudit(source, issues);
  if (!isUuid(source.placeId)) issues.push({ path: "placeId", message: "Choose a room of this site." });
  const code = typeof source.code === "string" ? normaliseCode(source.code).slice(0, 200) : "";
  if (!code) issues.push({ path: "code", message: "Scan or type a tag." });
  if (issues.length) throw validation(issues);
  // Ids are compared with the database's (lower-case) ids below.
  return { auditId: source.auditId as string, placeId: (source.placeId as string).toLowerCase(), code };
}

type Scanned = {
  lab_id: string;
  place_id: string | null;
  whole_site: boolean;
  parent_id: string | null;
  lifecycle: string;
  archived: boolean;
  in_transit: boolean;
  tracking: "individual" | "group" | "stock";
  quantity: number;
  room_id: string | null;
};

/** Records what was scanned in a room. An item, or an unknown text, is recorded once per audit. */
export async function runAuditRecord(tx: Tx, actor: Actor, input: AuditRecordInput, hosted=false) {
  const audit = await lockOpen(tx, input.auditId);
  const room = await requireRoom(tx, audit.lab_id, input.placeId);
  const match = await lookupCode(tx, actor, input.code,hosted?[audit.lab_id]:"all");
  if(hosted && match) {
    const locked=await tx.execute(sql`select id from items where id=${match.itemId} and lab_id=${audit.lab_id} for share`);
    if(!locked.rowCount) throw conflict("VERSION_CONFLICT","This asset moved. Check its site and scan again.");
  }

  const earlier = rows<{ placeId: string; placeName: string; lineId: string }>(
    await tx.execute(sql`
      select l.place_id as "placeId", p.name as "placeName", l.id as "lineId" from audit_lines l join places p on p.id = l.place_id
      where l.audit_id = ${audit.id} and ${match ? sql`l.item_id = ${match.itemId}` : sql`l.item_id is null and l.result = 'unexpected' and lower(l.scanned_text) = lower(${input.code})`}`),
  )[0];
  // Already recorded: nothing is written, and the answer says where.
  if (earlier) return { already: earlier, formerTag: match?.formerTag ?? null };

  let result: LineResult = "unexpected";
  let quantity: number | null = null;
  if (match) {
    const item = rows<Scanned>(
      await tx.execute(sql`
        select i.lab_id, i.place_id, i.whole_site, i.parent_id, i.lifecycle, i.archived_at is not null as archived, i.transit_order_id is not null as in_transit,
          i.tracking, i.quantity,
          (with recursive up as (select id, parent_id from places where id = i.place_id union select p.id, p.parent_id from places p join up on p.id = up.parent_id)
           select id from up where parent_id is null limit 1) as room_id
        from items i where i.id = ${match.itemId}`),
    )[0]!;
    if (item.tracking === "group") quantity = item.quantity;
    if (item.lab_id !== audit.lab_id) result = "other_site";
    else if (
      item.room_id === input.placeId ||
      item.whole_site ||
      item.parent_id !== null ||
      item.lifecycle !== "active" ||
      item.archived ||
      item.in_transit ||
      item.tracking === "stock"
    ) result = "found";
    else result = "wrong_place";
  }

  // Two scans at once: the audit row lock makes the second wait and then see the first. Should the unique index
  // still stop one, the write is run again (isRetryable) and answers "Already recorded".
  const created = rows<{ id: string }>(
    await tx.execute(sql`
      insert into audit_lines (audit_id, place_id, item_id, scanned_text, result, quantity, expected_quantity, recorded_by)
      values (${audit.id}, ${input.placeId}, ${match?.itemId ?? null}, ${input.code}, ${result}, ${quantity}, ${quantity}, ${actor.id}) returning id`),
  )[0]!;
  await changed(tx, actor, audit, "audit.record", { placeId: input.placeId, room: room.name, lineId: created.id, itemId: match?.itemId ?? null, tag: match?.tag ?? null, scanned: input.code, result });
  return { line: await oneLine(tx, audit.id, created.id), formerTag: match?.formerTag ?? null };
}

// ---- audit.count -------------------------------------------------------------

export type AuditCountInput = { auditId: string; lineId: string; quantity: number };
export function parseAuditCount(payload: unknown): AuditCountInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  requireAudit(source, issues);
  if (!isUuid(source.lineId)) issues.push({ path: "lineId", message: "That line is no longer in this audit." });
  if (!Number.isInteger(source.quantity) || (source.quantity as number) < 0) issues.push({ path: "quantity", message: "Enter a whole number of 0 or more." });
  if (issues.length) throw validation(issues);
  return { auditId: source.auditId as string, lineId: source.lineId as string, quantity: source.quantity as number };
}

/** Corrects how many of a group were found, from 0 to the group's quantity. */
export async function runAuditCount(tx: Tx, actor: Actor, input: AuditCountInput) {
  const audit = await lockOpen(tx, input.auditId);
  const line = await lockLine(tx, audit.id, input.lineId);
  if (line.expected_quantity === null) throw validation([{ path: "quantity", message: "Only a group is counted." }]);
  if (input.quantity > line.expected_quantity) throw validation([{ path: "quantity", message: `Enter a number from 0 to ${line.expected_quantity}.` }]);
  if (input.quantity !== line.quantity) {
    await tx.execute(sql`update audit_lines set quantity = ${input.quantity} where id = ${line.id}`);
    await changed(tx, actor, audit, "audit.count", { lineId: line.id, itemId: line.item_id, from: line.quantity, to: input.quantity, of: line.expected_quantity });
  }
  return { line: await oneLine(tx, audit.id, line.id) };
}

// ---- audit.move ("Move it here") ----------------------------------------------

export type AuditMoveInput = { auditId: string; lineId: string; version: number };
export function parseAuditMove(payload: unknown): AuditMoveInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  requireAudit(source, issues);
  if (!isUuid(source.lineId)) issues.push({ path: "lineId", message: "That line is no longer in this audit." });
  if (!Number.isInteger(source.version)) issues.push({ path: "version", message: "The page is out of date. Reload and try again." });
  if (issues.length) throw validation(issues);
  return { auditId: source.auditId as string, lineId: source.lineId as string, version: source.version as number };
}

/** Puts an item found in the wrong place into the room it was found in, through the normal item.place action. */
export async function runAuditMove(tx: Tx, actor: Actor, input: AuditMoveInput) {
  // The places guard comes before any row lock, as item.place takes it.
  await placesGuard(tx);
  const audit = await lockOpen(tx, input.auditId);
  const line = await lockLine(tx, audit.id, input.lineId);
  if (line.result !== "wrong_place" || !line.item_id) throw conflict("NOT_WRONG_PLACE", "Only an item in the wrong place can be moved here.");
  await runItemPlace(tx, actor, { id: line.item_id, expectedVersion: input.version, placeId: line.place_id });
  await tx.execute(sql`update audit_lines set result = 'moved' where id = ${line.id}`);
  await changed(tx, actor, audit, "audit.move", { lineId: line.id, itemId: line.item_id, placeId: line.place_id });
  return { line: await oneLine(tx, audit.id, line.id) };
}

// ---- audit.room.done and audit.room.reopen ------------------------------------

export type AuditRoomInput = { auditId: string; placeId: string };
export function parseAuditRoom(payload: unknown): AuditRoomInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  requireAudit(source, issues);
  if (!isUuid(source.placeId)) issues.push({ path: "placeId", message: "Choose a room of this site." });
  if (issues.length) throw validation(issues);
  return { auditId: source.auditId as string, placeId: source.placeId as string };
}

/** Marks a room done. Its unrecorded expected items then show as missing. A room already done is left as it is. */
export async function runAuditRoomDone(tx: Tx, actor: Actor, input: AuditRoomInput, hosted=false) {
  const audit = await lockOpen(tx, input.auditId);
  const room = await requireRoom(tx, audit.lab_id, input.placeId);
  const marked = await tx.execute(sql`
    insert into audit_places (audit_id, place_id, done_at, done_by) values (${audit.id}, ${input.placeId}, now(), ${actor.id})
    on conflict (audit_id, place_id) do update set done_at = now(), done_by = excluded.done_by where audit_places.done_at is null
    returning 1`);
  if (marked.rows.length) await changed(tx, actor, audit, "audit.room.done", { placeId: input.placeId, room: room.name });
  return { room: await getAuditRoom(tx, actor, audit.id, input.placeId,hosted) };
}

/** Reopens a done room. The row stays (the app never deletes from audits); clearing done_at is what reopens it. */
export async function runAuditRoomReopen(tx: Tx, actor: Actor, input: AuditRoomInput, hosted=false) {
  const audit = await lockOpen(tx, input.auditId);
  const room = await requireRoom(tx, audit.lab_id, input.placeId, { archived: true });
  const cleared = await tx.execute(sql`
    update audit_places set done_at = null, done_by = null where audit_id = ${audit.id} and place_id = ${input.placeId} and done_at is not null returning 1`);
  if (cleared.rows.length) await changed(tx, actor, audit, "audit.room.reopen", { placeId: input.placeId, room: room.name });
  return { room: await getAuditRoom(tx, actor, audit.id, input.placeId,hosted) };
}

// ---- audit.finish and audit.cancel ---------------------------------------------

/** Closing an audit fixes its rooms: a row (not done) for every current room that has none yet. */
async function keepRooms(tx: Tx, auditId: string, rooms: AuditRoomSummary[]) {
  if (!rooms.length) return;
  await tx.execute(sql`
    insert into audit_places (audit_id, place_id, done_at, done_by)
    values ${sql.join(rooms.map((room) => sql`(${auditId}::uuid, ${room.placeId}::uuid, null, null)`), sql`, `)}
    on conflict (audit_id, place_id) do nothing`);
}

const staleAudit = () => conflict("VERSION_CONFLICT", "Someone else changed this audit. Review the latest version before saving again.");

export type AuditFinishInput = { auditId: string; version: number };
function closeIssues(source: Record<string, unknown>, issues: Issue[]) {
  requireAudit(source, issues);
  if (!Number.isInteger(source.version)) issues.push({ path: "version", message: "The page is out of date. Reload and try again." });
}
export function parseAuditFinish(payload: unknown): AuditFinishInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  closeIssues(source, issues);
  if (issues.length) throw validation(issues);
  return { auditId: source.auditId as string, version: source.version as number };
}

/**
 * Finishes an audit, in one transaction (the audit row is locked, so no line is written meanwhile):
 * 1. a `missing` line for each expected item of a done room that has no line at all (a group counted short
 *    already has its one line, which holds the count and the group's quantity);
 * 2. each done room's missing count: its `missing` lines and the groups counted short in it;
 * 3. last verified on each item of the site seen in the audit, and on the parts fitted in them (ruling P4);
 * 4. one `item.verified` history row per verified item;
 * 5. the status. The rooms are fixed first: from now on they are its `audit_places` rows. Every date here is the transaction's `now()`, which is the audit's finished_at.
 */
export async function runAuditFinish(tx: Tx, actor: Actor, input: AuditFinishInput) {
  const audit = await lockOpen(tx, input.auditId);
  if (audit.version !== input.version) throw staleAudit();
  const ref = auditRef(audit.number);
  const rooms = await readRooms(tx, { id: audit.id, labId: audit.lab_id, status: "open" });
  const notChecked = rooms.filter((room) => !room.done).map((room) => room.name);
  await keepRooms(tx, audit.id, rooms);

  // "No line at all" is checked inside the insert, so it never breaks audit_lines_item_uq.
  await tx.execute(sql`
    with recursive ${placeTree}
    insert into audit_lines (audit_id, place_id, item_id, scanned_text, result, quantity, expected_quantity, recorded_by, recorded_at)
    select ${audit.id}, tree.room_id, i.id, i.tag, 'missing',
      case when i.tracking = 'group' then i.quantity end, case when i.tracking = 'group' then i.quantity end, ${actor.id}, now()
    from items i join tree on tree.id = i.place_id
      join audit_places ap on ap.audit_id = ${audit.id} and ap.place_id = tree.room_id and ap.done_at is not null
    where i.lab_id = ${audit.lab_id} and ${expectedItem}
      and not exists (select 1 from audit_lines l where l.audit_id = ${audit.id} and l.item_id = i.id)
      and not exists (select 1 from checkouts c where c.item_id = i.id and c.status = 'active')`);

  const counted = rows<{ missing: number }>(
    await tx.execute(sql`
      update audit_places ap set missing = (
        select count(*)::int from audit_lines l where l.audit_id = ap.audit_id and l.place_id = ap.place_id and (l.result = 'missing' or ${shortLine}))
      where ap.audit_id = ${audit.id} and ap.done_at is not null
      returning ap.missing`),
  );

  // Seen: a found, moved or wrong-place line of an item of this site (a group counted 0 was not seen), then
  // whatever is fitted in a seen item, however deep.
  const verified = rows<{ n: number }>(
    await tx.execute(sql`
      with recursive seen as (
        select l.item_id as id from audit_lines l join items i on i.id = l.item_id
        where l.audit_id = ${audit.id} and l.result in ${SEEN} and i.lab_id = ${audit.lab_id} and (l.expected_quantity is null or l.quantity > 0)
        union
        select p.id from items p join seen on p.parent_id = seen.id where p.lab_id = ${audit.lab_id}),
      marked as (
        update items i set last_verified_at = (now() at time zone lr_time_zone())::date, last_verified_audit_id = ${audit.id}
        from seen where i.id = seen.id returning i.id, i.lab_id),
      logged as (
        insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail)
        select ${actor.id}, 'item.verified', 'item', marked.id::text, marked.lab_id, ${JSON.stringify({ auditId: audit.id, ref })}::jsonb from marked
        returning 1)
      select count(*)::int as n from logged`),
  )[0]!.n;

  await tx.execute(sql`update audits set status = 'finished', finished_by = ${actor.id}, finished_at = now() where id = ${audit.id}`);
  const missing = counted.reduce((sum, room) => sum + room.missing, 0);
  await changed(tx, actor, audit, "audit.finish", { missing, verified, notChecked });
  return { audit: await getAudit(tx, actor, audit.id) };
}

export type AuditCancelInput = AuditFinishInput & { reason: string };
export function parseAuditCancel(payload: unknown): AuditCancelInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  closeIssues(source, issues);
  const reason = typeof source.reason === "string" ? source.reason.trim().replace(/\s+/g, " ") : "";
  if (!reason) issues.push({ path: "reason", message: "Say why the audit is being cancelled." });
  else if (reason.length > 300) issues.push({ path: "reason", message: "Keep the reason to 300 characters or fewer." });
  if (issues.length) throw validation(issues);
  return { auditId: source.auditId as string, version: source.version as number, reason };
}

/** Cancels an open audit. The record and its lines are kept; nothing is set on items. */
export async function runAuditCancel(tx: Tx, actor: Actor, input: AuditCancelInput) {
  const audit = await lockOpen(tx, input.auditId);
  if (audit.version !== input.version) throw staleAudit();
  await keepRooms(tx, audit.id, await readRooms(tx, { id: audit.id, labId: audit.lab_id, status: "open" }));
  await tx.execute(sql`update audits set status = 'cancelled', cancel_reason = ${input.reason} where id = ${audit.id}`);
  await changed(tx, actor, audit, "audit.cancel", { reason: input.reason });
  return { audit: await getAudit(tx, actor, audit.id) };
}
