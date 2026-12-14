import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { hashPassword, loadActor, type Actor } from "./auth";
import { rows, type Db } from "./db";

/**
 * Whether people sign in. AssetFlow is one workspace on one computer, opened without an account, unless
 * AM_REQUIRE_LOGIN=1 asks for the staff-account workflow (the tests use it).
 */
export const accountsRequired = () => process.env.AM_REQUIRE_LOGIN === "1";
export const LOCAL_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

/**
 * Records still need a stable author for history, ownership and background jobs.
 * This internal identity has no password anyone must know and never replaces old users or records.
 * Creation is atomic and serialised across requests/processes, including the first startup.
 */
export async function localWorkspaceActor(db: Db): Promise<Actor> {
  const existing = await loadActor(db, LOCAL_WORKSPACE_ID);
  if (existing?.role === "administrator" && !existing.mustChangePassword) return existing;
  const passwordHash = await hashPassword(randomBytes(32).toString("base64url"));
  await db.transaction(async (tx) => {
    // Share setup's lock so an older setup request cannot create a second organisation.
    await tx.execute(sql`select pg_advisory_xact_lock(3001)`);
    await tx.execute(sql`insert into organisation (name) select 'My lab' where not exists (select 1 from organisation)`);
    const created = rows<{ id: string }>(await tx.execute(sql`
      insert into users (id, name, login, password_hash, role)
      values (${LOCAL_WORKSPACE_ID}, 'Local workspace', 'local-workspace@assetmanagement.invalid', ${passwordHash}, 'administrator')
      on conflict (id) do nothing returning id`));
    await tx.execute(sql`
      update users set active = true, role = 'administrator', must_change_password = false
      where id = ${LOCAL_WORKSPACE_ID} and (not active or role <> 'administrator' or must_change_password)`);
    if (created.length) await tx.execute(sql`
      insert into audit_events (actor_id, action, entity, entity_id)
      values (${LOCAL_WORKSPACE_ID}, 'workspace.open', 'organisation', 'campus')`);
  });
  const actor = await loadActor(db, LOCAL_WORKSPACE_ID);
  if (!actor) throw new Error("The local workspace could not be opened.");
  return actor;
}
