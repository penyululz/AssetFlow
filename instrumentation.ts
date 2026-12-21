/** Runs once when the host process starts. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || !process.env.DATABASE_URL) return;
  // Settled before anything runs: a database that this edition must not serve stops the process.
  const { edition } = await import("@/lib/edition/server");
  const { getDb } = await import("@/lib/server/db");
  const problem = await edition.startupProblem(getDb());
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
  // Background work is looked for from the moment the host is up, and every 15 seconds after, whether or not
  // anyone has a page open: an import interrupted by a restart carries on by itself.
  await import("@/lib/server/job-kinds");
  const { startWorker } = await import("@/lib/server/jobs");
  startWorker();
  const { startMaintenanceWorker } = await import("@/lib/server/maintenance-worker");
  startMaintenanceWorker();
}
