import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import pg from "pg";
import { makeDb, type Db } from "@/lib/server/db";
import { executeMutation } from "@/lib/server/mutations";
import { buildWeekReport } from "@/lib/server/reports/reports";
import type { Actor } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { localWorkspaceActor } from "@/lib/server/local-workspace";
import { localPrincipal, type Principal } from "@/lib/server/principal";
import { createDatabase, dropDatabase, uniqueDatabaseName } from "../../scripts/devdb";

export type TestDb = {
  urls: { appUrl: string; ownerUrl: string };
  /** Drizzle handle connected as the restricted application role. */
  db: Db;
  /** Raw connection as the schema owner, for fault injection and assertions only. */
  owner: pg.Pool;
  /** The local workspace, the one person who uses AssetFlow (named `admin` from when there were roles). */
  admin: Actor;
  close: () => Promise<void>;
};

export async function openTestDb(prefix = "lr3_test"): Promise<TestDb> {
  const name = uniqueDatabaseName(prefix);
  const urls = await createDatabase(name);
  const { db, pool } = makeDb(urls.appUrl);
  const owner = new pg.Pool({ connectionString: urls.ownerUrl, max: 2 });
  // The app opens the way the desktop does: as the local workspace, which also creates the organisation.
  const admin = await localWorkspaceActor(db);
  await owner.query("update organisation set name = 'Test Campus'");
  return {
    urls,
    db,
    owner,
    admin,
    close: async () => {
      await pool.end();
      await owner.end();
      await dropDatabase(name);
    },
  };
}

/** One save, as the screens send it. An Actor saves as the standalone operator; a Principal as itself. */
export async function mutate<T = Record<string, unknown>>(
  db: Db,
  who: Actor | Principal,
  action: string,
  payload: unknown,
  requestId: string = randomUUID(),
): Promise<T> {
  const principal = "kind" in who ? who : localPrincipal(who);
  return (await executeMutation(db, principal, { action, requestId, payload: await asScreen(db, principal.actor, action, payload) })) as T;
}

/**
 * Says an item has been in its lab, as it is now, since a date. Items made in a test are created "now",
 * so a test about an earlier week first has to make them exist then, as real equipment would have.
 */
/**
 * For a whole test file about earlier weeks: every item created from now on is recorded as having
 * existed since `date`. (A trigger in the disposable test database; the application has nothing like it.)
 */
export async function itemsExistSince(t: TestDb, date: string) {
  await t.owner.query(`
    create or replace function test_backdate_item() returns trigger language plpgsql as $$
    begin
      if not exists (select 1 from item_state_history where item_id = NEW.item_id) then NEW.valid_from := '${date}'::date; end if;
      return NEW;
    end $$;
    drop trigger if exists test_backdate_item on item_state_history;
    create trigger test_backdate_item before insert on item_state_history for each row execute function test_backdate_item();`);
}

export async function existedSince(t: TestDb, date: string, ...itemIds: string[]) {
  await t.owner.query("update item_state_history set valid_from = $1::date where item_id = any($2::uuid[]) and valid_from = (select min(valid_from) from item_state_history h where h.item_id = item_state_history.item_id)", [date, itemIds]);
}

/**
 * A screen always sends back the version of what it last read. Tests that are not about stale screens
 * leave those fields out, and they are filled in here from the database, as a freshly loaded screen would.
 * Tests about stale screens pass the fields themselves and are sent unchanged.
 */
async function asScreen(db: Db, actor: Actor, action: string, payload: unknown): Promise<unknown> {
  const p = { ...((payload ?? {}) as Record<string, unknown>) };
  const all = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as unknown as { rows: Record<string, unknown>[] }).rows;
  const one = async (query: ReturnType<typeof sql>) => (await all(query))[0];
  const revision = async (itemId: unknown) => Number((await one(sql`select count(*)::int as n from observations where inspection_id = ${p.inspectionId as string} and item_id = ${itemId as string}`))?.n ?? 0);
  if (action === "inspection.observe" && p.expectedRevision === undefined && p.inspectionId && p.itemId) p.expectedRevision = await revision(p.itemId);
  if (action === "inspection.confirmUnchanged" && Array.isArray(p.itemIds) && p.items === undefined) {
    // The earlier result a freshly loaded screen would be showing for each item.
    const shown = async (itemId: string) =>
      (await all(sql`
        select o.id from observations o join inspections ins on ins.id = o.inspection_id
        where o.item_id = ${itemId} and o.superseded_at is null and ins.week_ending = (
          select max(i2.week_ending) from observations o2 join inspections i2 on i2.id = o2.inspection_id
          where o2.item_id = ${itemId} and o2.superseded_at is null and i2.week_ending < (select week_ending from inspections where id = ${p.inspectionId as string}))`)).map((row) => String(row.id));
    p.items = await Promise.all((p.itemIds as string[]).map(async (itemId) => ({ itemId, expectedRevision: await revision(itemId), sourceObservationIds: await shown(itemId) })));
    delete p.itemIds;
  }
  if (action === "transfer.dispatch" && Array.isArray(p.lines)) {
    p.lines = await Promise.all(
      (p.lines as Record<string, unknown>[]).map(async (line) =>
        line && line.expectedVersion === undefined && typeof line.itemId === "string" && /^[0-9a-f-]{36}$/i.test(line.itemId)
          ? { ...line, expectedVersion: Number((await one(sql`select version from items where id = ${line.itemId}`))?.version ?? 0) }
          : line,
      ),
    );
  }
  if (action === "inspection.submit" && p.previewToken === undefined && p.inspectionId) {
    const week = await one(sql`select lab_id, to_char(week_ending, 'YYYY-MM-DD') as week from inspections where id = ${p.inspectionId as string}`);
    if (week) p.previewToken = (await buildWeekReport(db, actor, String(week.lab_id), String(week.week))).token;
  }
  if (action === "inspection.answer" && p.inspectionId) {
    if (p.templateId === undefined) {
      const shown = await one(sql`
        select coalesce(i.checklist_template_id, (select id from checklist_templates t where t.active and (t.lab_id = i.lab_id or t.lab_id is null) order by (t.lab_id is null), t.version desc limit 1)) as id
        from inspections i where i.id = ${p.inspectionId as string}`);
      p.templateId = shown?.id ?? "00000000-0000-0000-0000-000000000000";
    }
    if (p.expectedVersion === undefined) {
      p.expectedVersion = Number((await one(sql`select version from checklist_responses where inspection_id = ${p.inspectionId as string} and item_key = ${String(p.itemKey)}`))?.version ?? 0);
    }
  }
  return p;
}

export async function addLab(t: TestDb, name: string) {
  return mutate<{ lab: { id: string; code: string; name: string } }>(t.db, t.admin, "lab.create", { name });
}

/**
 * A former staff account, as an upgraded database still has them: a row in `users` that only names the author
 * of what it once recorded. The app never acts as it; tests write through it to stand for records made
 * "by someone else" before the upgrade.
 * (Written through the owner, because the app has no way to add people.)
 */
export async function formerStaff(t: TestDb, name: string): Promise<Actor> {
  const id = randomUUID();
  await t.owner.query("insert into users (id, name) values ($1, $2)", [id, name]);
  return { id, name };
}

/** The refusal a call ends in. Fails the test when the call succeeds, or fails with anything but a refusal. */
export async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected the call to be rejected");
}
