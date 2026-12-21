/**
 * The local workspace, the one author AssetFlow records things under, against real databases that have not been
 * opened by the app yet (openTestDb would already have made it).
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, expect, test } from "vitest";
import { makeDb } from "@/lib/server/db";
import { LOCAL_WORKSPACE_ID, localWorkspaceActor } from "@/lib/server/local-workspace";
import { createDatabase, dropDatabase, uniqueDatabaseName } from "../../scripts/devdb";

type Bare = { db: ReturnType<typeof makeDb>["db"]; owner: pg.Pool; close: () => Promise<void> };
const opened: Bare[] = [];
async function bareDatabase(prefix: string): Promise<Bare> {
  const name = uniqueDatabaseName(prefix);
  const urls = await createDatabase(name);
  const { db, pool } = makeDb(urls.appUrl);
  const owner = new pg.Pool({ connectionString: urls.ownerUrl, max: 2 });
  const bare = { db, owner, close: async () => { await pool.end(); await owner.end(); await dropDatabase(name); } };
  opened.push(bare);
  return bare;
}
afterAll(async () => {
  for (const bare of opened) await bare.close();
});
const count = async (owner: pg.Pool, query: string, values: unknown[] = []) => Number((await owner.query(query, values)).rows[0].n);

test("six simultaneous first starts make one organisation, one local workspace and one record of opening it", async () => {
  const { db, owner } = await bareDatabase("lr3_local_fresh");
  expect(await count(owner, "select count(*) n from users")).toBe(0);
  const actors = await Promise.all(Array.from({ length: 6 }, () => localWorkspaceActor(db)));
  for (const actor of actors) expect(actor).toEqual({ id: LOCAL_WORKSPACE_ID, name: "Local workspace" });
  expect(await count(owner, "select count(*) n from organisation")).toBe(1);
  expect((await owner.query("select name from organisation")).rows[0].name).toBe("My workspace");
  expect(await count(owner, "select count(*) n from users")).toBe(1);
  expect(await count(owner, "select count(*) n from users where id = $1 and active", [LOCAL_WORKSPACE_ID])).toBe(1);
  expect(await count(owner, "select count(*) n from audit_events where action = 'workspace.open'")).toBe(1);
  // nothing anyone could sign in with: a user is only a name
  expect(Object.keys((await owner.query("select * from users where id = $1", [LOCAL_WORKSPACE_ID])).rows[0])).toEqual(["id", "name", "active", "version", "created_at", "updated_at"]);
});

test("a database from an earlier version keeps its organisation, its people and its records", async () => {
  const { db, owner } = await bareDatabase("lr3_local_upgrade");
  await owner.query("insert into organisation (name) values ('North Campus')");
  const former = randomUUID();
  await owner.query("insert into users (id, name) values ($1, 'Aisyah Admin')", [former]);
  await owner.query("insert into labs (number, code, name) values (1, 'L1', 'Existing lab')");
  const before = (await owner.query("select id, name, active, version from users where id = $1", [former])).rows[0];

  expect(await localWorkspaceActor(db)).toEqual({ id: LOCAL_WORKSPACE_ID, name: "Local workspace" });
  expect((await owner.query("select name from organisation")).rows.map((row) => row.name)).toEqual(["North Campus"]);
  expect((await owner.query("select id, name, active, version from users where id = $1", [former])).rows[0]).toEqual(before);
  expect((await owner.query("select code, name from labs")).rows).toEqual([{ code: "L1", name: "Existing lab" }]);
  expect(await count(owner, "select count(*) n from users")).toBe(2);
  // opening it again changes nothing
  await localWorkspaceActor(db);
  expect(await count(owner, "select count(*) n from organisation")).toBe(1);
  expect(await count(owner, "select count(*) n from audit_events where action = 'workspace.open'")).toBe(1);
});

test("a local workspace row that was switched off is switched back on, not made again", async () => {
  const { db, owner } = await bareDatabase("lr3_local_inactive");
  await localWorkspaceActor(db);
  await owner.query("update users set active = false where id = $1", [LOCAL_WORKSPACE_ID]);

  expect(await localWorkspaceActor(db)).toEqual({ id: LOCAL_WORKSPACE_ID, name: "Local workspace" });
  expect((await owner.query("select active from users where id = $1", [LOCAL_WORKSPACE_ID])).rows[0].active).toBe(true);
  expect(await count(owner, "select count(*) n from users")).toBe(1);
  expect(await count(owner, "select count(*) n from audit_events where action = 'workspace.open'")).toBe(1);
});
