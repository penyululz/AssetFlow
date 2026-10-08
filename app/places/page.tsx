import { AppShell } from "@/components/AppShell";
import { PlacesScreen } from "@/components/PlacesScreen";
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