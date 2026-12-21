import { AppShell } from "@/components/shell/AppShell";
import { PurchasesScreen } from "@/components/purchasing/PurchasesScreen";
import { sharedPage } from "@/lib/edition/ui";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function PurchasesPage() {
  const shared = await sharedPage("purchases");
  if (shared) return shared;
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <PurchasesScreen />
    </AppShell>
  );
}