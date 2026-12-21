import { AppShell } from "@/components/AppShell";
import { LocalSites } from "@/components/LocalFlow";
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