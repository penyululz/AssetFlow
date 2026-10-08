import { AppShell } from "@/components/AppShell";
import { LicencesScreen } from "@/components/LicencesScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function LicencesPage() {
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <LicencesScreen />
    </AppShell>
  );
}
