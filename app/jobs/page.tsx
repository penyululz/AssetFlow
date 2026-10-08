import { AppShell } from "@/components/AppShell";
import { JobsScreen } from "@/components/JobsScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function JobsPage() {
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <JobsScreen />
    </AppShell>
  );
}
