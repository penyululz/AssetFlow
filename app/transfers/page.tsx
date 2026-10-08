import { AppShell } from "@/components/AppShell";
import { TransfersScreen } from "@/components/TransfersScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function TransfersPage() {
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <TransfersScreen />
    </AppShell>
  );
}