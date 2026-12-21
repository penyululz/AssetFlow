import { AppShell } from "@/components/AppShell";
import { PeopleScreen } from "@/components/PeopleScreen";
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
