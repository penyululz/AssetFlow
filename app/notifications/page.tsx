import { AppShell } from "@/components/AppShell";
import { NotificationsScreen } from "@/components/NotificationsScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function NotificationsPage() {
  const summary = await pageSummary({ requester: true });
  return (
    <AppShell summary={summary}>
      <NotificationsScreen />
    </AppShell>
  );
}