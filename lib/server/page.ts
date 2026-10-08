import { redirect } from "next/navigation";
import { getDb } from "./db";
import { homeSummary, type HomeSummary } from "./home";
import { currentActor } from "./http";
import { needsSetup } from "./setup";

/** For signed-in pages: sends the visitor to setup, sign-in or the password change when one is due. */
export async function pageSummary(): Promise<HomeSummary> {
  const db = getDb();
  const actor = await currentActor(db);
  if (!actor) redirect((await needsSetup(db)) ? "/setup" : "/sign-in");
  if (actor.mustChangePassword) redirect("/change-password");
  return homeSummary(db, actor);
}
