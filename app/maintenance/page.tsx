import { AppShell } from "@/components/shell/AppShell";
import { MaintenanceScreen } from "@/components/maintenance/MaintenanceScreen";
import { sharedPage } from "@/lib/edition/ui";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function MaintenancePage() {
  const shared = await sharedPage("maintenance");
  if (shared) return shared;
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <MaintenanceScreen />
    </AppShell>
  );
}
