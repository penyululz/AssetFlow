import { AppShell } from "@/components/shell/AppShell";
import { PeriodScreen } from "@/components/reports/PeriodScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function PeriodReportPage({ searchParams }: { searchParams: Promise<{ lab?: string; from?: string; to?: string }> }) {
  const summary = await pageSummary();
  const { lab, from, to } = await searchParams;
  return (
    <AppShell summary={summary}>
      <PeriodScreen lab={lab} from={from} to={to} />
    </AppShell>
  );
}