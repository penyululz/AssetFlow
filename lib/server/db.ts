import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";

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

/** The application's connection, always as the restricted role named in DATABASE_URL. */
export function getDb(): Db {
  if (!globalStore.__lr3Db) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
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