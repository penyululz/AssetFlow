import { AppShell } from "@/components/AppShell";
import { TicketDetailScreen } from "@/components/TicketDetailScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function TicketPage({ params }: { params: Promise<{ id: string }> }) {
  const summary = await pageSummary({ requester: true });
  return (
    <AppShell summary={summary}>
      <TicketDetailScreen id={(await params).id} />
    </AppShell>
  );
}
