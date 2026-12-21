import { sql } from "drizzle-orm";
import { loadActor, type Actor } from "./auth";
import { rows, type Db } from "./db";
import { edition } from "@/lib/edition/server";

export const LOCAL_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

/**
 * AssetFlow is one workspace on one computer, opened without an account. Records still need a stable
 * author for history and background jobs: this internal identity, which nobody signs in as and which
 * never replaces older users or records. Creation is atomic and serialised across requests and
 * processes, including the first startup.
 */
export async function localWorkspaceActor(db: Db): Promise<Actor> {
  // Never in a workspace that several people share: this refuses before anything is read.
  await edition.requireStandalone(db);
  const existing = await loadActor(db, LOCAL_WORKSPACE_ID);
  if (existing) return existing;
  await db.transaction(async (tx) => {
    // One lock for the first start, so simultaneous first requests cannot create a second organisation.
    await tx.execute(sql`select pg_advisory_xact_lock(3001)`);
    await tx.execute(sql`insert into organisation (name) select 'My workspace' where not exists (select 1 from organisation)`);
    const created = rows<{ id: string }>(await tx.execute(sql`
      insert into users (id, name) values (${LOCAL_WORKSPACE_ID}, 'Local workspace')
      on conflict (id) do nothing returning id`));
    await tx.execute(sql`update users set active = true where id = ${LOCAL_WORKSPACE_ID} and not active`);
    if (created.length) await tx.execute(sql`
      insert into audit_events (actor_id, action, entity, entity_id)
      values (${LOCAL_WORKSPACE_ID}, 'workspace.open', 'organisation', 'campus')`);
  });
  const actor = await loadActor(db, LOCAL_WORKSPACE_ID);
  if (!actor) throw new Error("The local workspace could not be opened.");
  return actor;
}

/** Who scheduled maintenance runs as in a hosted workspace (migration 0040). Nobody signs in as it. */
export const SCHEDULED_WORK_ID = "00000000-0000-4000-8000-000000000002";
