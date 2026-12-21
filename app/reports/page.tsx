import { AppShell } from "@/components/AppShell";
import { sharedPage } from "@/lib/edition/ui";
import { ReportsScreen } from "@/components/ReportsScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function ReportsPage() {
  const shared = await sharedPage("reports");
  if (shared) return shared;
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <ReportsScreen />
    </AppShell>
  );
}
