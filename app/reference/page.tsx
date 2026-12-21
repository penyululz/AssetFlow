import { AppShell } from "@/components/shell/AppShell";
import { ReferenceScreen } from "@/components/settings/ReferenceScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function ReferencePage() {
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <ReferenceScreen />
    </AppShell>
  );
}