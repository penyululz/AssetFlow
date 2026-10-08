import { AppShell } from "@/components/AppShell";
import { ReportsScreen } from "@/components/ReportsScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function ReportsPage() {
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <ReportsScreen />
    </AppShell>
  );
}