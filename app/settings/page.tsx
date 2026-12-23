import { AppShell } from "@/components/shell/AppShell";
import { SettingsScreen } from "@/components/settings/SettingsScreen";
import { hostSetup, sharedPage } from "@/lib/edition/ui";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const shared = await sharedPage("settings");
  if (shared) return shared;
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <SettingsScreen sharing={hostSetup()} />
    </AppShell>
  );
}