import { Suspense } from "react";
import { AppShell } from "@/components/AppShell";
import { LocalInventory } from "@/components/LocalFlow";
import { sharedPage } from "@/lib/edition/ui";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function InventoryPage() {
  const shared = await sharedPage("inventory");
  if (shared) return shared;
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <Suspense fallback={<p className="muted">Loading inventory…</p>}>
        <LocalInventory />
      </Suspense>
    </AppShell>
  );
}
