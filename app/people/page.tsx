import { AppShell } from "@/components/shell/AppShell";
import { PeopleScreen } from "@/components/sites/PeopleScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function PeoplePage() {
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <PeopleScreen />
    </AppShell>
  );
}
