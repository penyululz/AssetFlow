import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { readConnectionFile } from "../../engine/platform";

export type Db = NodePgDatabase;
/** A Db or an open transaction on one. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0] | Db;

export function makeDb(connectionString: string): { db: Db; pool: pg.Pool } {
  const pool = new pg.Pool({ connectionString, max: 10, idleTimeoutMillis: 30_000 });
  // A dropped idle connection must not crash the server; the next query reconnects.
  pool.on("error", (error) => console.error(`[${new Date().toISOString()}] database pool: ${error.message}`));
  return { db: drizzle(pool), pool };
}

const globalStore = globalThis as { __lr3Db?: Db };

export function connectionSource(env: Record<string, string | undefined>): string {
  const { DATABASE_URL: url, DATABASE_URL_FILE: file } = env;
  if (file !== undefined && url !== undefined) throw new Error("Cannot set both DATABASE_URL and DATABASE_URL_FILE.");
  if (file !== undefined) return readConnectionFile(file);
  if (!url) throw new Error("DATABASE_URL is not set");
  return url;
}

/** Only the restricted application role belongs here. */
export function getDb(): Db {
  if (!globalStore.__lr3Db) {
    const url = connectionSource(process.env);
    globalStore.__lr3Db = makeDb(url).db;
  }
  return globalStore.__lr3Db;
}

export function rows<T>(result: { rows: unknown[] }): T[] {
  return result.rows as T[];
}

/**
 * Runs a read that makes several queries against one committed state of the database, so its parts
 * cannot disagree with each other because something was saved in between.
 */
export function snapshot<T>(db: Db, run: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction((tx) => run(tx), { isolationLevel: "repeatable read", accessMode: "read only" });
}