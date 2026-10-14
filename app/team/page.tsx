import { redirect } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { TeamScreen } from "@/components/TeamScreen";
import { accountsRequired } from "@/lib/server/local-workspace";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

/** Linking this computer to a team workspace: only in the local workspace of a Windows computer. */
export default async function TeamPage() {
  if (accountsRequired()) redirect("/");
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <TeamScreen />
    </AppShell>
  );
}