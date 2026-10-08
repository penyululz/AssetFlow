/** Runs once when the host process starts. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || !process.env.DATABASE_URL) return;
  // Background work is looked for from the moment the host is up, and every 15 seconds after, whether or not
  // anyone has a page open: an import interrupted by a restart carries on by itself.
  await import("@/lib/server/job-kinds");
  const { startWorker } = await import("@/lib/server/jobs");
  startWorker();
}
