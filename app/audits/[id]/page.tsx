import { AppShell } from "@/components/shell/AppShell";
import { AuditScreen } from "@/components/inspections/AuditScreen";
import { sharedPage } from "@/lib/edition/ui";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function AuditPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ room?: string }> }) {
  const shared = await sharedPage("audits",(await params).id);
  if (shared) return shared;
  const summary = await pageSummary();
  const room = (await searchParams).room;
  return (
    <AppShell summary={summary}>
      <AuditScreen auditId={(await params).id} room={typeof room === "string" && room ? room : undefined} />
    </AppShell>
  );
}
