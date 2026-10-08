import { homeSummary } from "@/lib/server/home";
import { route } from "@/lib/server/http";

export async function GET(request: Request) {
  return route(request, ({ db, actor }) => homeSummary(db, actor));
}
