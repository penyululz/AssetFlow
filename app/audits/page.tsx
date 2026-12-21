import { AppShell } from "@/components/shell/AppShell";
import { AuditsScreen } from "@/components/inspections/AuditsScreen";
import { sharedPage } from "@/lib/edition/ui";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function AuditsPage() {
  const shared = await sharedPage("audits");
  if (shared) return shared;
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <AuditsScreen />
    </AppShell>
  );
}
