import { AppShell } from "@/components/AppShell";
import { NotificationsScreen } from "@/components/NotificationsScreen";
import { sharedPage } from "@/lib/edition/ui";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function NotificationsPage() {
  const shared = await sharedPage("notifications");
  if (shared) return shared;
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <NotificationsScreen />
    </AppShell>
  );
}