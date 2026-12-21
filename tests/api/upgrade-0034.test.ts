/**
 * Migration 0034 on a copy that was in use before accounts and tickets were removed: former staff, tickets with
 * comments, files and links to issues and work orders, signed-in sessions and site assignments. The upgrade must
 * run, keep every author's name, delete the ticket records and leave the delete functions working.
 */
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";
import { makeDb, type Db } from "@/lib/server/db";
import { createBareDatabase, dropDatabase, runMigrations, uniqueDatabaseName } from "../../scripts/devdb";
import { openTestDb } from "../helpers/testdb";

let owner: pg.Pool;
let db: Db;
let closeApp: () => Promise<void>;
let name: string;
const seeded: Record<string, string> = {};
let ticketAuditBefore = 0;

const one = async <T = Record<string, unknown>>(query: string, values: unknown[] = []) => (await owner.query(query, values)).rows[0] as T;
const id = async (query: string, values: unknown[] = []) => (await one<{ id: string }>(query, values)).id;
const count = async (query: string, values: unknown[] = []) => Number((await one<{ n: number }>(query, values)).n);
// The way lib/server/delete.ts runs them: as the application, inside its transaction.
const purge = (fn: string, target: string) => db.transaction(async (tx) => { await tx.execute(sql`select ${sql.raw(fn)}(${target}::uuid)`); });

beforeAll(async () => {
  name = uniqueDatabaseName("lr3_upgrade34");
  const urls = await createBareDatabase(name);
  await runMigrations(urls.ownerUrl, { upTo: "0033_time_zone_setting" });
  owner = new pg.Pool({ connectionString: urls.ownerUrl, max: 2 });
  const app = makeDb(urls.appUrl);
  db = app.db;
  closeApp = () => app.pool.end();

  // As the copy was before the upgrade, written straight into the tables as its owner.
  await owner.query("insert into organisation (name) values ('North Campus')");
  const lab = await id("insert into labs (number, code, name) values (1, 'L1', 'Main lab') returning id");
  const farid = await id(
    "insert into users (name, login, password_hash, role) values ('Farid Technician', 'farid@campus.example', 'an-old-hash', 'technician') returning id",
  );
  await owner.query("insert into sessions (token_hash, user_id, expires_at) values ('a-token-hash', $1, now() + interval '1 day')", [farid]);
  await owner.query("insert into login_attempts (login_lower, ip, success) values ('farid@campus.example', '127.0.0.1', true)");
  await owner.query("insert into lab_assignments (user_id, lab_id) values ($1, $2)", [farid, lab]);
  await owner.query("insert into ref_fields (key, label) values ('upgrade_test', 'Upgrade test')");
  const choice = await id("insert into ref_options (field, label) values ('upgrade_test', 'Any') returning id");
  // The ticket categories 0026 came with, and one someone added under Reference data.
  const hardware = await id("select id from ref_options where seed_key = 'ticket_category.hardware'");
  await owner.query("insert into ref_options (field, label, sort_order) values ('ticket_category', 'Projectors', 6)");
  expect(await count("select count(*)::int n from ref_options where field = 'ticket_category'")).toBe(7);
  const projector = await id("insert into item_names (name, normalized, created_by) values ('Projector', 'projector', $1) returning id", [farid]);

  for (const tag of ["L1-E-001", "L1-E-002"]) {
    const item = await id(
      `insert into items (lab_id, name_id, kind, tracking, quantity, tag, created_by, archived_at)
       values ($1, $2, 'equipment', 'individual', 1, $3, $4, now()) returning id`,
      [lab, projector, tag, farid],
    );
    const issue = await id(
      "insert into issues (item_id, summary, affected_quantity, first_identified, created_by) values ($1, 'No picture', 1, current_date, $2) returning id",
      [item, farid],
    );
    const work = await id(
      "insert into work_orders (item_id, issue_id, title, priority_id, status_id, created_by) values ($1, $2, 'Replace lamp', $3, $3, $4) returning id",
      [item, issue, choice, farid],
    );
    seeded[tag] = item;
    seeded[`${tag} issue`] = issue;
    seeded[`${tag} work`] = work;
  }

  const ticket = await id(
    `insert into tickets (subject, description, requester_id, category_id, priority_id, lab_id, item_id)
     values ('Projector flickers', 'Since Monday', $1, $2, $3, $4, $5) returning id`,
    [farid, hardware, choice, lab, seeded["L1-E-001"]],
  );
  const comment = await id("insert into ticket_comments (ticket_id, author_id, body) values ($1, $2, 'Photo attached') returning id", [ticket, farid]);
  await owner.query("insert into ticket_events (ticket_id, kind, actor_id) values ($1, 'created', $2)", [ticket, farid]);
  const photo = await id(
    "insert into files (sha256, name, mime, size, purpose, lab_id, created_by) values ($1, 'flicker.png', 'image/png', 10, 'ticket', $2, $3) returning id",
    ["a".repeat(64), lab, farid],
  );
  await owner.query("insert into ticket_attachments (ticket_id, comment_id, file_id, added_by) values ($1, $2, $3, $4)", [ticket, comment, photo, farid]);
  await owner.query("insert into ticket_links (ticket_id, issue_id, added_by) values ($1, $2, $3)", [ticket, seeded["L1-E-001 issue"], farid]);
  await owner.query("insert into ticket_links (ticket_id, work_order_id, added_by) values ($1, $2, $3)", [ticket, seeded["L1-E-002 work"], farid]);
  // A file that is not a ticket's, which stays.
  seeded.export = await id(
    "insert into files (sha256, name, mime, size, purpose, created_by) values ($1, 'week.xlsx', 'application/octet-stream', 20, 'export', $2) returning id",
    ["b".repeat(64), farid],
  );
  await owner.query(
    "insert into audit_events (actor_id, action, entity, entity_id) values ($1, 'ticket.create', 'ticket', $2), ($1, 'ticket.comment', 'ticket', $2)",
    [farid, ticket],
  );
  ticketAuditBefore = await count("select count(*)::int n from audit_events where entity = 'ticket'");
  // A notification that would open the missing ticket page, and one that still has somewhere to go.
  await owner.query(
    "insert into notifications (user_id, kind, title, href, dedupe_key) values ($1, 'ticket.reply', 'New reply', $2, 'k1'), ($1, 'work.assigned', 'Work for you', $3, 'k2')",
    [farid, `/tickets/${ticket}`, `/assets/${seeded["L1-E-002"]}`],
  );

  seeded.place = await id("insert into places (lab_id, name, archived_at) values ($1, 'Old store room', now()) returning id", [lab]);
  seeded.emptyLab = await id("insert into labs (number, code, name, archived_at) values (2, 'L2', 'Closed lab', now()) returning id");
  await owner.query("insert into lab_assignments (user_id, lab_id) values ($1, $2)", [farid, seeded.emptyLab]);
  seeded.farid = farid;

  await runMigrations(urls.ownerUrl);
}, 240_000);

afterAll(async () => {
  await closeApp?.();
  await owner?.end();
  if (name) await dropDatabase(name);
});

test("the ticket tables and the account tables are gone", async () => {
  const dropped = ["ticket_links", "ticket_attachments", "ticket_comments", "ticket_events", "tickets", "sessions", "login_attempts", "lab_assignments"];
  for (const table of dropped) expect((await one<{ r: string | null }>("select to_regclass($1)::text r", [`public.${table}`])).r, table).toBeNull();
  const columns = (await owner.query("select column_name from information_schema.columns where table_schema = 'public' and table_name = 'users' order by ordinal_position")).rows.map((row) => row.column_name);
  expect(columns).toEqual(["id", "name", "active", "version", "created_at", "updated_at"]);
});

test("ticket files and ticket notifications are deleted; everything else stays", async () => {
  expect(await count("select count(*)::int n from files where purpose = 'ticket'")).toBe(0);
  expect(await count("select count(*)::int n from files where id = $1", [seeded.export])).toBe(1);
  expect(await count("select count(*)::int n from notifications where href like '/tickets%'")).toBe(0);
  expect(await count("select count(*)::int n from notifications where dedupe_key = 'k2'")).toBe(1);
  // The audit trail is append-only and keeps what it said about tickets.
  expect(await count("select count(*)::int n from audit_events where entity = 'ticket'")).toBe(ticketAuditBefore);
  expect(ticketAuditBefore).toBe(2);
  // Outside a delete function's purge, file records stay protected: even the owner is refused.
  await expect(owner.query("delete from files where id = $1", [seeded.export])).rejects.toThrow(/append-only/);
});

test("the ticket categories list is gone after the upgrade, and a new database never has it", async () => {
  expect(await count("select count(*)::int n from ref_options where field = 'ticket_category'")).toBe(0);
  expect(await count("select count(*)::int n from ref_fields where key = 'ticket_category'")).toBe(0);
  // Other reference lists are untouched.
  expect(await count("select count(*)::int n from ref_options where field = 'upgrade_test'")).toBe(1);
  const fresh = await openTestDb("lr3_fresh34");
  try {
    expect(Number((await fresh.owner.query("select count(*)::int n from ref_options where field = 'ticket_category'")).rows[0].n)).toBe(0);
    expect(Number((await fresh.owner.query("select count(*)::int n from ref_fields where key = 'ticket_category'")).rows[0].n)).toBe(0);
    expect(Number((await fresh.owner.query("select count(*)::int n from ref_fields")).rows[0].n)).toBeGreaterThan(0);
  } finally {
    await fresh.close();
  }
});

test("a former staff member still names the records they made", async () => {
  const made = await one<{ name: string }>("select u.name from items i join users u on u.id = i.created_by where i.id = $1", [seeded["L1-E-001"]]);
  expect(made.name).toBe("Farid Technician");
  expect(await count("select count(*)::int n from issues where created_by = $1", [seeded.farid])).toBe(2);
});

test("archived items whose issues and work were linked to a ticket, an archived place and an archived site can still be deleted", async () => {
  for (const tag of ["L1-E-001", "L1-E-002"]) {
    await purge("lr_delete_item", seeded[tag]!);
    expect(await count("select count(*)::int n from items where id = $1", [seeded[tag]])).toBe(0);
    expect(await count("select count(*)::int n from issues where id = $1", [seeded[`${tag} issue`]])).toBe(0);
    expect(await count("select count(*)::int n from work_orders where id = $1", [seeded[`${tag} work`]])).toBe(0);
  }
  await purge("lr_delete_place", seeded.place!);
  expect(await count("select count(*)::int n from places where id = $1", [seeded.place])).toBe(0);
  await purge("lr_delete_lab", seeded.emptyLab!);
  expect(await count("select count(*)::int n from labs where id = $1", [seeded.emptyLab])).toBe(0);
});

test("the replaced delete functions keep their owner-only rights", async () => {
  for (const fn of ["lr_delete_item(uuid)", "lr_delete_lab(uuid)"]) {
    expect((await one<{ acl: unknown }>("select proacl::text acl from pg_proc where oid = $1::regprocedure", [fn])).acl, `${fn} has an explicit ACL`).not.toBeNull();
    const rights = await one<{ app: boolean; anyone: boolean; definer: boolean }>(
      `select has_function_privilege('labreport_app', $1, 'execute') app,
              exists (select 1 from aclexplode((select proacl from pg_proc where oid = $1::regprocedure)) a where a.grantee = 0) anyone,
              (select prosecdef from pg_proc where oid = $1::regprocedure) definer`,
      [fn],
    );
    expect(rights, fn).toEqual({ app: true, anyone: false, definer: true });
  }
  // Nothing that is still in the database refers to a dropped table.
  const stale = (await owner.query(
    "select proname from pg_proc where pronamespace = 'public'::regnamespace and prosrc ~ '(ticket_|tickets|lab_assignments|login_attempts|\\msessions\\M)'",
  )).rows.map((row) => row.proname);
  expect(stale).toEqual([]);
});
