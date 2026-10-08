import { Suspense } from "react";
import { AppShell } from "@/components/AppShell";
import { InventoryScreen } from "@/components/InventoryScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function InventoryPage() {
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <Suspense fallback={<p className="muted">Loading inventory…</p>}>
        <InventoryScreen />
      </Suspense>
    </AppShell>
  );
}
