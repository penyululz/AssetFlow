import { AppShell } from "@/components/AppShell";
import { SettingsScreen } from "@/components/SettingsScreen";
import { sharedPage } from "@/lib/edition/ui";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const shared = await sharedPage("settings");
  if (shared) return shared;
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <SettingsScreen />
    </AppShell>
  );
}