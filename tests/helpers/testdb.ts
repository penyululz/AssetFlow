import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import pg from "pg";
import { makeDb, type Db } from "@/lib/server/db";
import { executeMutation } from "@/lib/server/mutations";
import { runSetup } from "@/lib/server/setup";
import { loadActor, type Actor } from "@/lib/server/auth";
import { createDatabase, dropDatabase, uniqueDatabaseName } from "../../scripts/devdb";

export const TEST_PASSWORD = "correct horse battery 42";

export type TestDb = {
  /** Drizzle handle connected as the restricted application role. */
  db: Db;
  /** Raw connection as the schema owner, for fault injection and assertions only. */
  owner: pg.Pool;
  admin: Actor;
  close: () => Promise<void>;
};

export async function openTestDb(prefix = "lr3_test"): Promise<TestDb> {
  const name = uniqueDatabaseName(prefix);
  const urls = await createDatabase(name);
  const { db, pool } = makeDb(urls.appUrl);
  const owner = new pg.Pool({ connectionString: urls.ownerUrl, max: 2 });
  const { userId } = await runSetup(db, {
    organisationName: "Test Campus",
    name: "Aisyah Admin",
    login: "admin@labreport.local",
    password: TEST_PASSWORD,
  });
  const admin = await loadActor(db, userId);
  if (!admin) throw new Error("setup did not create the administrator");
  return {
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

export async function mutate<T = Record<string, unknown>>(
  db: Db,
  actor: Actor,
  action: string,
  payload: unknown,
  requestId: string = randomUUID(),
): Promise<T> {
  return (await executeMutation(db, actor, { action, requestId, payload: await asScreen(db, action, payload) })) as T;
}

/**
 * A screen always sends back the version of what it last read. Tests that are not about stale screens
 * leave those fields out, and they are filled in here from the database, as a freshly loaded screen would.
 * Tests about stale screens pass the fields themselves and are sent unchanged.
 */
async function asScreen(db: Db, action: string, payload: unknown): Promise<unknown> {
  const p = { ...((payload ?? {}) as Record<string, unknown>) };
  const one = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as unknown as { rows: Record<string, unknown>[] }).rows[0];
  const revision = async (itemId: unknown) => Number((await one(sql`select count(*)::int as n from observations where inspection_id = ${p.inspectionId as string} and item_id = ${itemId as string}`))?.n ?? 0);
  if (action === "inspection.observe" && p.expectedRevision === undefined && p.inspectionId && p.itemId) p.expectedRevision = await revision(p.itemId);
  if (action === "inspection.confirmUnchanged" && Array.isArray(p.itemIds) && p.items === undefined) {
    p.items = await Promise.all((p.itemIds as string[]).map(async (itemId) => ({ itemId, expectedRevision: await revision(itemId) })));
    delete p.itemIds;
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

export async function addUser(t: TestDb, role: "technician" | "approver" | "administrator", name: string, labIds: string[] = []) {
  const login = `${name.toLowerCase().replace(/\s+/g, ".")}@labreport.local`;
  const created = await mutate<{ user: { id: string } }>(t.db, t.admin, "user.create", {
    name,
    login,
    role,
    temporaryPassword: TEST_PASSWORD,
  });
  if (labIds.length) {
    await mutate(t.db, t.admin, "assignment.set", { userId: created.user.id, labIds });
  }
  const actor = await loadActor(t.db, created.user.id);
  if (!actor) throw new Error("user not created");
  return actor;
}
