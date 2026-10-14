import { Suspense } from "react";
import { AppShell } from "@/components/AppShell";
import { TicketsScreen } from "@/components/TicketsScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function TicketsPage() {
  const summary = await pageSummary({ requester: true });
  return (
    <AppShell summary={summary}>
      <Suspense fallback={<div className="skeleton" role="status" aria-busy="true" aria-label="Loading tickets" />}>
        <TicketsScreen />
      </Suspense>
    </AppShell>
  );
}
