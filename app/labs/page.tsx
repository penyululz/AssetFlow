import { AppShell } from "@/components/shell/AppShell";
import { LocalSites } from "@/components/shell/LocalPages";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function LabsPage() {
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <LocalSites />
    </AppShell>
  );
}