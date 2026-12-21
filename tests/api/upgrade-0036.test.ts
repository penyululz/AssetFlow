/**
 * Migration 0036 (asset profile): the people directory, the item identity columns, the asset-number rule,
 * item attachments and the delete function that now removes them.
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
let nameId: string;
let n = 0;

const one = async <T = Record<string, unknown>>(query: string, values: unknown[] = []) => (await owner.query(query, values)).rows[0] as T;
const id = async (query: string, values: unknown[] = []) => (await one<{ id: string }>(query, values)).id;
const count = async (query: string, values: unknown[] = []) => Number((await one<{ n: number }>(query, values)).n);
const newItem = (assetNumber: string | null, archived = false) => {
  n += 1;
  return id(
    `insert into items (lab_id, name_id, kind, tracking, quantity, tag, created_by, asset_number, archived_at)
     values ($1, $2, 'equipment', 'individual', 1, $3, $4, $5, ${archived ? "now()" : "null"}) returning id`,
    [lab, nameId, `L1-E-${String(n).padStart(3, "0")}`, user, assetNumber],
  );
};
const newFile = (sha: string) =>
  id("insert into files (sha256, name, mime, size, purpose, created_by) values ($1, 'a.png', 'image/png', 10, 'item', $2) returning id", [sha.repeat(64).slice(0, 64), user]);
const attach = (item: string, file: string, kind: string, documentType: string | null) =>
  owner.query("insert into item_attachments (item_id, file_id, kind, document_type, added_by) values ($1, $2, $3, $4, $5)", [item, file, kind, documentType, user]);

beforeAll(async () => {
  name = uniqueDatabaseName("lr3_upgrade36");
  const urls = await createBareDatabase(name);
  await runMigrations(urls.ownerUrl);
  owner = new pg.Pool({ connectionString: urls.ownerUrl, max: 2 });
  const app = makeDb(urls.appUrl);
  db = app.db;
  closeApp = () => app.pool.end();
  await owner.query("insert into organisation (name) values ('North Campus')");
  lab = await id("insert into labs (number, code, name) values (1, 'L1', 'Main lab') returning id");
  user = await id("insert into users (name) values ('Local') returning id");
  nameId = await id("insert into item_names (name, normalized, created_by) values ('Projector', 'projector', $1) returning id", [user]);
}, 240_000);

afterAll(async () => {
  await closeApp?.();
  await owner?.end();
  if (name) await dropDatabase(name);
});

test("two live items cannot share an asset number written differently", async () => {
  await newItem("TTC-ICT 001");
  await expect(newItem("ttc-ict001")).rejects.toThrow(/items_asset_number_uq/);
  // Items with no number never collide.
  await newItem(null);
  await newItem(null);
});

test("an archived item does not hold its asset number", async () => {
  const first = await newItem("ARCH 7");
  await owner.query("update items set archived_at = now() where id = $1", [first]);
  await expect(newItem("arch7")).resolves.toBeTruthy();
});

test("a person has a bounded name, is active by default and can be set on an item", async () => {
  const person = await id("insert into people (name) values ('Sara Ahmed') returning id");
  expect((await one<{ active: boolean; version: number }>("select active, version from people where id = $1", [person]))).toEqual({ active: true, version: 1 });
  await expect(owner.query("insert into people (name) values ('')")).rejects.toThrow(/people_name_ck/);
  await expect(owner.query("insert into people (name) values ($1)", ["x".repeat(121)])).rejects.toThrow(/people_name_ck/);
  const item = await newItem(null);
  await owner.query("update items set person_id = $1, brand = 'Epson' where id = $2", [person, item]);
  expect(await count("select count(*)::int n from items where person_id = $1", [person])).toBe(1);
});

test("the application can read and write people and attachments but not delete them", async () => {
  await db.transaction(async (tx) => {
    await tx.execute(sql`insert into people (name) values ('Written by the app')`);
    await tx.execute(sql`update people set active = false where name = 'Written by the app'`);
  });
  await expect(db.execute(sql`delete from people where name = 'Written by the app'`)).rejects.toThrow();
  await expect(db.execute(sql`delete from item_attachments`)).rejects.toThrow();
});

test("lr_delete_item removes the item's attachments and keeps the file", async () => {
  const item = await newItem("DEL 1", true);
  const file = await newFile("c");
  await attach(item, file, "main_photo", null);
  await attach(item, file, "document", "invoice");
  expect(await count("select count(*)::int n from item_attachments where item_id = $1", [item])).toBe(2);
  await db.transaction(async (tx) => {
    await tx.execute(sql`select lr_delete_item(${item}::uuid)`);
  });
  expect(await count("select count(*)::int n from item_attachments where item_id = $1", [item])).toBe(0);
  expect(await count("select count(*)::int n from files where id = $1", [file])).toBe(1);
  expect(await count("select count(*)::int n from items where id = $1", [item])).toBe(0);
});

test("attachment kind and document type are checked", async () => {
  const item = await newItem(null);
  const file = await newFile("d");
  await expect(attach(item, file, "banner", null)).rejects.toThrow(/item_attachments_kind_ck/);
  await expect(attach(item, file, "photo", "invoice")).rejects.toThrow(/item_attachments_document_ck/);
  await expect(attach(item, file, "document", null)).rejects.toThrow(/item_attachments_document_ck/);
  await expect(attach(item, file, "document", "brochure")).rejects.toThrow(/item_attachments_document_type_ck/);
  await attach(item, file, "document", "warranty");
});

test("lr_delete_item keeps its owner-only rights", async () => {
  const rights = await one<{ app: boolean; anyone: boolean; definer: boolean }>(
    `select has_function_privilege('labreport_app', 'lr_delete_item(uuid)', 'execute') app,
            exists (select 1 from aclexplode((select proacl from pg_proc where oid = 'lr_delete_item(uuid)'::regprocedure)) a where a.grantee = 0) anyone,
            (select prosecdef from pg_proc where oid = 'lr_delete_item(uuid)'::regprocedure) definer`,
  );
  expect(rights).toEqual({ app: true, anyone: false, definer: true });
});
