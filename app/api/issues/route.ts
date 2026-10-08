import { route } from "@/lib/server/http";
import { issueSummary, listIssues } from "@/lib/server/issues";

const id = (value: string | null) => (value && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined);

/** GET /api/issues?lab=&item=&status= : issues the user may see, oldest first, with their history. */
export async function GET(request: Request) {
  return route(request, async ({ db, actor }) => {
    const query = new URL(request.url).searchParams;
    const scope = { labId: id(query.get("lab")), itemId: id(query.get("item")) };
    const status = query.get("status");
    return {
      issues: await listIssues(db, actor, { ...scope, status: status === "open" || status === "resolved" ? status : undefined }),
      summary: await issueSummary(db, actor, scope),
    };
  });
}