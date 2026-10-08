import { redirect } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { SettingsScreen } from "@/components/SettingsScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const summary = await pageSummary();
  if (summary.user.role !== "administrator") redirect("/");
  return (
    <AppShell summary={summary}>
      <SettingsScreen />
    </AppShell>
  );
}