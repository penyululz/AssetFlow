import { localOnly } from "@/lib/edition/ui";
import { getDb } from "./db";
import { homeSummary, type HomeSummary } from "./home";
import { currentPrincipal } from "./http";

/** What a local page starts from. A shared workspace never gets this summary. */
export async function pageSummary(): Promise<HomeSummary> {
  localOnly();
  const db = getDb();
  return homeSummary(db, (await currentPrincipal(db)).actor);
}
