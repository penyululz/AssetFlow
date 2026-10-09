/**
 * Whether a host's services are doing their job, as opposed to merely having been started.
 *
 *   the database     accepts the application's own role and password and answers a query;
 *   the application  answers its "does this host still need setting up?" question, which it can only do by
 *                    asking the database. A page of errors, or some other program on the port, is not it;
 *   the gateway      presents a certificate from this host's own authority, and passes that same question
 *                    through to the application and its answer back.
 *
 * Windows calls a service "running" as soon as its program exists. Set-up is counted as complete only when
 * these say yes.
 */
import { existsSync, readFileSync } from "node:fs";
import https from "node:https";
import path from "node:path";
import pg from "pg";
import { paths, type HostConfig } from "./config";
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

/** `throughToApp` false: the application is meant to be stopped, so only the gateway's own certificate is checked. */
export function gatewayReady(config: HostConfig, throughToApp: boolean, root?: string): Promise<boolean> {
  const authority = paths(root).publicCert;
  if (!existsSync(authority)) return Promise.resolve(false); // the gateway publishes it once it is up
  return new Promise((resolve) => {
    // One way to end, whatever happens first: an answer, an error on the way out or on the way back, too much
    // of an answer, or the deadline for the whole exchange.
    let over = false;
    const finish = (ready: boolean) => {
      if (over) return;
      over = true;
      clearTimeout(deadline);
      request.destroy();
      resolve(ready);
    };
    const request = https.get({ host: "127.0.0.1", port: config.ports.local, servername: "localhost", path: QUESTION, ca: readFileSync(authority) }, (response) => {
      let body = "";
      response.on("data", (chunk) => {
        body += chunk;
        if (body.length > 65_536) finish(false);
      });
      response.on("error", () => finish(false));
      response.on("aborted", () => finish(false));
      response.on("end", () => finish(throughToApp ? answered(response.statusCode ?? 0, body) : true));
    });
    const deadline = setTimeout(() => finish(false), 8000);
    request.on("error", () => finish(false));
  });
}

/** The last lines a service wrote, for an error message: the folder they are in is for administrators only. */
export function lastLines(id: string, root?: string): string {
  for (const kind of ["err", "out"]) {
    try {
      const lines = readFileSync(path.join(paths(root).logs, `${id}.${kind}.log`), "utf8").trim().split(/\r?\n/).slice(-12);
      if (lines.join("").trim()) return lines.join("\n");
    } catch {
      // no such log
    }
  }
  return "(it wrote nothing to its log)";
}

export type Checks = Record<string, () => Promise<boolean>>;

/**
 * Waits until each started service does its job. Throws, with the service's own last words, if one does not
 * within the time. `checks` is given by tests; a host uses the three above.
 */
export async function answering(config: HostConfig, started: string[], appPassword: string, options: { seconds?: number; checks?: Checks; root?: string } = {}) {
  const checks: Checks = options.checks ?? {
    AssetManagementDatabase: () => databaseReady(config, appPassword),
    AssetManagementApp: () => appReady(config.ports.app),
    AssetManagementGateway: () => gatewayReady(config, started.includes("AssetManagementApp"), options.root),
  };
  for (const [id, check] of Object.entries(checks)) {
    if (!started.includes(id)) continue;
    const end = Date.now() + (options.seconds ?? 120) * 1000;
    for (;;) {
      // No single attempt may outlast its own allowance, however the probe behaves.
      if (await Promise.race([check().catch(() => false), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 15_000))])) break;
      if (Date.now() > end) throw new Error(`The service ${id} was started but is not doing its job, so set-up is not complete. Its last words:\n${lastLines(id, options.root)}\nThe full log is in ${paths(options.root).logs}.`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}
