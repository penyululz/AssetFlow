import { redirect } from "next/navigation";
import { getDb } from "./db";
import { homeSummary, type HomeSummary } from "./home";
import { currentActor } from "./http";
import { needsSetup } from "./setup";

/**
 * For signed-in pages: sends the visitor to setup, sign-in or the password change when one is due.
 * A requester's account opens the ticket screens and its own notifications; any other page sends it to its tickets.
 */
export async function pageSummary(options: { requester?: boolean } = {}): Promise<HomeSummary> {
  const db = getDb();
  const actor = await currentActor(db);
  if (!actor) redirect((await needsSetup(db)) ? "/setup" : "/sign-in");
  if (actor.mustChangePassword) redirect("/change-password");
  if (actor.role === "requester" && !options.requester) redirect("/tickets");
  return homeSummary(db, actor);
}
