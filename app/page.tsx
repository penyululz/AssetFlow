import { AppShell } from "@/components/shell/AppShell";
import { HomeScreen } from "@/components/home/HomeScreen";
import { sharedPage } from "@/lib/edition/ui";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const shared = await sharedPage("home");
  if (shared) return shared;
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <HomeScreen />
    </AppShell>
  );
}
