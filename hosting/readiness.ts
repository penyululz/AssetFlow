/**
 * Whether the engine's parts are doing their job, as opposed to merely having been started.
 *
 *   the database     accepts the application's own role and password and answers a query;
 *   the application  answers its "does this still need setting up?" question, which it can only do by asking
 *                    the database. A page of errors, or some other program on the port, is not it.
 */
import pg from "pg";
import type { HostConfig } from "./config";
import { APP_ROLE, databaseUrl } from "./database";

const QUESTION = "/api/setup";
const answered = (status: number, body: string) => {
  if (status !== 200) return false;
  try {
    return typeof (JSON.parse(body) as { needsSetup?: unknown }).needsSetup === "boolean";
  } catch {
    return false;
  }
};

export async function databaseReady(config: HostConfig, appPassword: string): Promise<boolean> {
  const client = new pg.Client({ connectionString: databaseUrl(APP_ROLE, appPassword, config), connectionTimeoutMillis: 4000, query_timeout: 4000, statement_timeout: 4000 });
  try {
    await client.connect();
    return (await client.query("select 1 as one")).rows[0]?.one === 1;
  } catch {
    return false;
  } finally {
    await Promise.race([client.end().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 2000))]);
  }
}

export async function appReady(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}${QUESTION}`, { redirect: "manual", signal: AbortSignal.timeout(8000) });
    return answered(response.status, await response.text());
  } catch {
    return false;
  }
}
