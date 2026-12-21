/** Runs once when the server process starts. What it does needs Node, so it is loaded only there. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // The address is given directly on one computer, and as a protected file in a shared workspace. Neither: a build.
  if (!process.env.DATABASE_URL && !process.env.DATABASE_URL_FILE) return;
  const { startServer } = await import("@/lib/server/startup");
  await startServer();
}
