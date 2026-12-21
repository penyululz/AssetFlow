import { AppShell } from "@/components/AppShell";
import { LicencesScreen } from "@/components/LicencesScreen";
import { sharedPage } from "@/lib/edition/ui";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function LicencesPage() {
  const shared = await sharedPage("licences");
  if (shared) return shared;
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <LicencesScreen />
    </AppShell>
  );
}
