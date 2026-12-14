import { AppShell } from "@/components/AppShell";
import { MaintenanceScreen } from "@/components/MaintenanceScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function MaintenancePage() {
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <MaintenanceScreen />
    </AppShell>
  );
}
