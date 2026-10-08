import { AppShell } from "@/components/AppShell";
import { WeekScreen } from "@/components/WeekScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function WeekPage({ params }: { params: Promise<{ id: string; friday: string }> }) {
  const summary = await pageSummary();
  const { id, friday } = await params;
  return (
    <AppShell summary={summary}>
      <WeekScreen labId={id} friday={friday} />
    </AppShell>
  );
}