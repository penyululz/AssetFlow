import { AppShell } from "@/components/shell/AppShell";
import { CheckoutsScreen } from "@/components/loans/CheckoutsScreen";
import { sharedPage } from "@/lib/edition/ui";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function CheckoutsPage() {
  const shared = await sharedPage("checkouts");
  if (shared) return shared;
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <CheckoutsScreen />
    </AppShell>
  );
}
