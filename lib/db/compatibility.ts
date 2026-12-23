import type pg from "pg";
import { extensionCount } from "./edition";

/** Check before either migrator can write. An old combined beta has no separate journal. */
export async function extensionPending(owner: pg.Client | pg.Pool) {
  const { rows: [state] } = await owner.query(
    "select to_regclass('drizzle.__edition_migrations') as journal, to_regclass('public.workspace_mode') as legacy"
  );
  if (!state.journal && state.legacy) throw Error("This combined test workspace needs the version that made it. No changes were made.");
  if (!state.journal) return extensionCount;
  if (!extensionCount) throw Error("Open this workspace in AssetFlow Professional. No changes were made.");
  const result = await owner.query("select count(*)::int as total from drizzle.__edition_migrations");
  const pending = extensionCount - result.rows[0].total;
  if (pending < 0) throw Error("This workspace requires a newer edition. No changes were made.");
  return pending;
}
