import { AppShell } from "@/components/shell/AppShell";
import { TransfersScreen } from "@/components/transfers/TransfersScreen";
import { sharedPage } from "@/lib/edition/ui";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function TransfersPage() {
  const shared = await sharedPage("transfers");
  if (shared) return shared;
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <TransfersScreen />
    </AppShell>
  );
}