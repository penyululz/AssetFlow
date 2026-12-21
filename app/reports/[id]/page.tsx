import { AppShell } from "@/components/shell/AppShell";
import { sharedPage } from "@/lib/edition/ui";
import { ReportScreen } from "@/components/reports/ReportsScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function ReportPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ revision?: string }> }) {
  const { id } = await params;
  const shared = await sharedPage("reports", id);
  if (shared) return shared;
  const summary = await pageSummary();
  const revision = Number((await searchParams).revision ?? 0);
  return (
    <AppShell summary={summary}>
      <ReportScreen inspectionId={id} revision={Number.isInteger(revision) && revision > 0 ? revision : undefined} />
    </AppShell>
  );
}
