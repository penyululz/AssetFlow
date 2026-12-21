import { AppShell } from "@/components/shell/AppShell";
import { WeekScreen } from "@/components/inspections/WeekScreen";
import { sharedAddress } from "@/lib/edition/ui";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function WeekPage({ params }: { params: Promise<{ id: string; friday: string }> }) {
  const { id, friday } = await params;
  sharedAddress(`/inspections?lab=${encodeURIComponent(id)}&week=${encodeURIComponent(friday)}`);
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <WeekScreen labId={id} friday={friday} />
    </AppShell>
  );
}
