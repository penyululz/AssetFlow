import { AppShell } from "@/components/AppShell";
import { ChecklistsScreen } from "@/components/ChecklistsScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function ChecklistsPage() {
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <ChecklistsScreen />
    </AppShell>
  );
}