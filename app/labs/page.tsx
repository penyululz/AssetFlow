import { AppShell } from "@/components/AppShell";
import { LabsScreen } from "@/components/LabsScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function LabsPage() {
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <LabsScreen />
    </AppShell>
  );
}