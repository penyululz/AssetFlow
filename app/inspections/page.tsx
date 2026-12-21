import { redirect } from "next/navigation";
import { sharedPage } from "@/lib/edition/ui";

export const dynamic = "force-dynamic";

/** Hosted only: the current site's weekly inspection. Standalone opens each week from Home and Sites. */
export default async function InspectionsPage() {
  const shared = await sharedPage("inspections");
  if (shared) return shared;
  redirect("/");
}
