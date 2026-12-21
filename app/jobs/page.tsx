import { AppShell } from "@/components/shell/AppShell";
import { JobsScreen } from "@/components/settings/JobsScreen";
import { sharedPage } from "@/lib/edition/ui";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function JobsPage() {
  const shared = await sharedPage("jobs");
  if (shared) return shared;
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <JobsScreen />
    </AppShell>
  );
}
