/** What the server does before it answers anyone: the database is checked, then background work begins. */
import { edition } from "@/lib/edition/server";
import { getDb } from "./db";
import "./job-kinds";
import { startWorker } from "./jobs";
import { startMaintenanceWorker } from "./maintenance/maintenance-worker";

export async function startServer() {
  // Settled before anything runs: a database that this edition must not serve stops the process.
  const problem = await edition.startupProblem(getDb());
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
  // Background work is looked for from the moment the server is up, and every 15 seconds after, whether or not
  // anyone has a page open: an import interrupted by a restart carries on by itself.
  startWorker();
  startMaintenanceWorker();
}
