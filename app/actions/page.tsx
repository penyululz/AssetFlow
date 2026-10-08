import { AppShell } from "@/components/AppShell";
import { ActionsScreen } from "@/components/ActionsScreen";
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