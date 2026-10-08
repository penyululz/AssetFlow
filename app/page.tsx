import { AppShell } from "@/components/AppShell";
import { HomeScreen } from "@/components/HomeScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <HomeScreen />
    </AppShell>
  );
}
