import { afterAll, beforeAll, expect, test } from "vitest";
import { extensionCount } from "../../lib/db/edition";
import { extensionPending } from "../../lib/db/compatibility";
import { openTestDb, type TestDb } from "../helpers/testdb";

let db: TestDb;
beforeAll(async () => { db = await openTestDb("lr3_editions"); });
afterAll(async () => db?.close());

test("only the licensed workspace schema creates identity and sharing tables", async () => {
  const tables = ["accounts", "access_grants", "account_sessions", "workspace_mode", "hosted_tickets", "public_access"];
  const result = await db.owner.query("select tablename from pg_tables where schemaname='public' and tablename = any($1)", [tables]);
  expect(result.rows.map(row => row.tablename).sort()).toEqual(extensionCount ? tables.sort() : []);
  expect(await extensionPending(db.owner)).toBe(0);
});

test("rejects a newer or incompatible extension journal before migrating", async () => {
  await db.owner.query("create table if not exists drizzle.__edition_migrations (id serial primary key)");
  if (extensionCount) await db.owner.query("insert into drizzle.__edition_migrations (hash,created_at) values ('future', 9999999999999)");
  await expect(extensionPending(db.owner)).rejects.toThrow(/Professional|newer edition/);
});
