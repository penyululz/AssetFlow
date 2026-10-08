import { AppShell } from "@/components/AppShell";
import { ReportScreen } from "@/components/ReportsScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function ReportPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ revision?: string }> }) {
  const summary = await pageSummary();
  const revision = Number((await searchParams).revision ?? 0);
  return (
    <AppShell summary={summary}>
      <ReportScreen inspectionId={(await params).id} revision={Number.isInteger(revision) && revision > 0 ? revision : undefined} />
    </AppShell>
  );
}