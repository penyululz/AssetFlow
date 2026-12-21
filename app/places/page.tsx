import { AppShell } from "@/components/shell/AppShell";
import { PlacesScreen } from "@/components/sites/PlacesScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function PlacesPage() {
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <PlacesScreen />
    </AppShell>
  );
}