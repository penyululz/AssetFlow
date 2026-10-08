import { randomUUID } from "node:crypto";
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
  return (await executeMutation(db, actor, { action, requestId, payload })) as T;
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
