import { AppShell } from "@/components/shell/AppShell";
import { ActionsScreen } from "@/components/maintenance/ActionsScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function ActionsPage() {
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <ActionsScreen />
    </AppShell>
  );
}