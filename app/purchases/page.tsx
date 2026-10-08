import { AppShell } from "@/components/AppShell";
import { PurchasesScreen } from "@/components/PurchasesScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function PurchasesPage() {
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <PurchasesScreen />
    </AppShell>
  );
}