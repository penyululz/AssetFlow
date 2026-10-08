import { AppShell } from "@/components/AppShell";
import { CheckoutsScreen } from "@/components/CheckoutsScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function CheckoutsPage() {
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <CheckoutsScreen />
    </AppShell>
  );
}
