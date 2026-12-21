/**
 * Migration 0037 (labels and audits): the audit tables, the "last verified" columns on items,
 * the app role's rights on them and the indexes that keep scans from being recorded twice.
 */
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";
import { makeDb, type Db } from "@/lib/server/db";
import { createBareDatabase, dropDatabase, runMigrations, uniqueDatabaseName } from "../../scripts/devdb";

let owner: pg.Pool;
let db: Db;
let closeApp: () => Promise<void>;
let name: string;
let lab: string;
let user: string;
let place: string;
let nameId: string;
let n = 0;

const one = async <T = Record<string, unknown>>(query: string, values: unknown[] = []) => (await owner.query(query, values)).rows[0] as T;
const id = async (query: string, values: unknown[] = []) => (await one<{ id: string }>(query, values)).id;
const columns = async (table: string) =>
  (await owner.query("select column_name from information_schema.columns where table_schema = 'public' and table_name = $1", [table])).rows.map((r) => r.column_name as string);
const newAudit = (status = "open") => id("insert into audits (lab_id, status, started_by) values ($1, $2, $3) returning id", [lab, status, user]);
const newItem = () => {
  n += 1;
  return id(
    "insert into items (lab_id, name_id, kind, tracking, quantity, tag, created_by) values ($1, $2, 'equipment', 'individual', 1, $3, $4) returning id",
    [lab, nameId, `L1-E-${String(n).padStart(3, "0")}`, user],
  );
};
const line = (audit: string, item: string | null, text: string, result = "found") =>
  owner.query("insert into audit_lines (audit_id, place_id, item_id, scanned_text, result, recorded_by) values ($1, $2, $3, $4, $5, $6)", [audit, place, item, text, result, user]);

beforeAll(async () => {
  name = uniqueDatabaseName("lr3_upgrade37");
  const urls = await createBareDatabase(name);
  await runMigrations(urls.ownerUrl);
  owner = new pg.Pool({ connectionString: urls.ownerUrl, max: 2 });
  const app = makeDb(urls.appUrl);
  db = app.db;
  closeApp = () => app.pool.end();
  await owner.query("insert into organisation (name) values ('North Campus')");
  lab = await id("insert into labs (number, code, name) values (1, 'L1', 'Main lab') returning id");
  user = await id("insert into users (name) values ('Local') returning id");
  place = await id("insert into places (lab_id, name) values ($1, 'Room 1') returning id", [lab]);
  nameId = await id("insert into item_names (name, normalized, created_by) values ('Projector', 'projector', $1) returning id", [user]);
}, 240_000);

afterAll(async () => {
  await closeApp?.();
  await owner?.end();
  if (name) await dropDatabase(name);
});

test("the audit tables and the items columns exist", async () => {
  expect(await columns("audits")).toEqual(
    expect.arrayContaining(["id", "lab_id", "number", "status", "note", "cancel_reason", "started_by", "started_at", "finished_by", "finished_at", "version"]),
  );
  expect(await columns("audit_places")).toEqual(expect.arrayContaining(["audit_id", "place_id", "done_at", "done_by", "missing"]));
  expect(await columns("audit_lines")).toEqual(
    expect.arrayContaining(["id", "audit_id", "place_id", "item_id", "scanned_text", "result", "quantity", "expected_quantity", "recorded_by", "recorded_at"]),
  );
  expect(await columns("items")).toEqual(expect.arrayContaining(["last_verified_at", "last_verified_audit_id"]));
});

test("an audit gets a number of its own, in order, and a bounded status and text", async () => {
  const a = await newAudit("finished");
  const b = await newAudit("cancelled");
  const numbers = (await owner.query("select number from audits where id in ($1, $2) order by number", [a, b])).rows.map((r) => Number(r.number));
  expect(numbers[1]).toBe(numbers[0]! + 1);
  await expect(owner.query("update audits set number = 99 where id = $1", [a])).rejects.toThrow();
  await expect(newAudit("paused")).rejects.toThrow(/audits_status_ck/);
  await expect(owner.query("update audits set note = $1 where id = $2", ["x".repeat(501), a])).rejects.toThrow(/audits_note_ck/);
  await expect(owner.query("update audits set cancel_reason = $1 where id = $2", ["x".repeat(301), b])).rejects.toThrow(/audits_cancel_reason_ck/);
  await owner.query("update audits set note = $1, cancel_reason = $2 where id = $3", ["x".repeat(500), "y".repeat(300), b]);
});

test("the application can read and write the audit tables but not delete from them", async () => {
  const audit = await newAudit("finished");
  await db.transaction(async (tx) => {
    await tx.execute(sql`update audits set note = 'Checked' where id = ${audit}::uuid`);
    await tx.execute(sql`insert into audit_places (audit_id, place_id, done_by) values (${audit}::uuid, ${place}::uuid, ${user}::uuid)`);
    await tx.execute(sql`update audit_places set missing = 0 where audit_id = ${audit}::uuid`);
    await tx.execute(sql`insert into audit_lines (audit_id, place_id, scanned_text, result, recorded_by) values (${audit}::uuid, ${place}::uuid, 'ZZ-1', 'unexpected', ${user}::uuid)`);
    await tx.execute(sql`update audit_lines set quantity = 1 where audit_id = ${audit}::uuid`);
  });
  await expect(db.execute(sql`delete from audits`)).rejects.toThrow();
  await expect(db.execute(sql`delete from audit_places`)).rejects.toThrow();
  await expect(db.execute(sql`delete from audit_lines`)).rejects.toThrow();
});

test("a room's done time and who marked it are set together or cleared together", async () => {
  const audit = await newAudit("finished");
  await expect(owner.query("insert into audit_places (audit_id, place_id) values ($1, $2)", [audit, place])).rejects.toThrow(/audit_places_done_ck/);
  await expect(owner.query("insert into audit_places (audit_id, place_id, done_at, done_by) values ($1, $2, null, $3)", [audit, place, user])).rejects.toThrow(
    /audit_places_done_ck/,
  );
  await owner.query("insert into audit_places (audit_id, place_id, done_by) values ($1, $2, $3)", [audit, place, user]);
  await expect(owner.query("update audit_places set done_by = null where audit_id = $1", [audit])).rejects.toThrow(/audit_places_done_ck/);
  // Reopened: both cleared.
  await owner.query("update audit_places set done_at = null, done_by = null where audit_id = $1", [audit]);
});

test("a site has one open audit at a time", async () => {
  const first = await newAudit("open");
  await expect(newAudit("open")).rejects.toThrow(/audits_one_open_uq/);
  await owner.query("update audits set status = 'cancelled' where id = $1", [first]);
  await newAudit("open");
});

test("an item is recorded once per audit", async () => {
  const audit = await newAudit("finished");
  const item = await newItem();
  await line(audit, item, "L1-E-001");
  await expect(line(audit, item, "L1-E-001")).rejects.toThrow(/audit_lines_item_uq/);
  // The same item can be recorded in another audit.
  await line(await newAudit("cancelled"), item, "L1-E-001");
});

test("an unexpected text is recorded once per audit, whatever its case", async () => {
  const audit = await newAudit("finished");
  await line(audit, null, "Mystery-7", "unexpected");
  await expect(line(audit, null, "MYSTERY-7", "unexpected")).rejects.toThrow(/audit_lines_unexpected_uq/);
  await line(await newAudit("cancelled"), null, "Mystery-7", "unexpected");
});

test("a line result is checked", async () => {
  const audit = await newAudit("finished");
  await expect(line(audit, null, "Q-1", "lost")).rejects.toThrow(/audit_lines_result_ck/);
  for (const result of ["found", "moved", "wrong_place", "other_site", "unexpected", "missing"]) await line(audit, null, `R-${result}`, result);
});

test("an item can name the audit that last verified it", async () => {
  const audit = await newAudit("finished");
  const item = await newItem();
  await owner.query("update items set last_verified_at = '2026-12-17', last_verified_audit_id = $1 where id = $2", [audit, item]);
  await expect(owner.query("update items set last_verified_audit_id = gen_random_uuid() where id = $1", [item])).rejects.toThrow(/items_last_verified_audit_id_audits_id_fk/);
});

test("the delete functions keep their owner-only rights", async () => {
  for (const fn of ["lr_delete_item(uuid)", "lr_delete_lab(uuid)", "lr_delete_place(uuid)"]) {
    const rights = await one<{ app: boolean; anyone: boolean; definer: boolean; path: string | null }>(
      `select has_function_privilege('labreport_app', $1, 'execute') app,
              exists (select 1 from aclexplode((select proacl from pg_proc where oid = $1::regprocedure)) a where a.grantee = 0) anyone,
              (select prosecdef from pg_proc where oid = $1::regprocedure) definer,
              (select array_to_string(proconfig, ',') from pg_proc where oid = $1::regprocedure) path`,
      [fn],
    );
    expect(rights, fn).toEqual({ app: true, anyone: false, definer: true, path: "search_path=public" });
  }
});
