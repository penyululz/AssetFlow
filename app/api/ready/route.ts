import { publicRoute } from "@/lib/server/http";

/**
 * GET /api/ready : the engine's "is the application working?" question (engine/readiness.ts).
 * It passes the host check and resolves the local workspace, which reads the database, so a page of errors or
 * some other program on the port cannot answer it. On a first start this is what creates the local workspace.
 */
export async function GET(request: Request) {
  return publicRoute(request, async () => ({ ready: true }));
}
