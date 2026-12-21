import { AppShell } from "@/components/shell/AppShell";
import { ItemDetailScreen } from "@/components/assets/ItemDetailScreen";
import { sharedPage } from "@/lib/edition/ui";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function ItemPage({ params }: { params: Promise<{ id: string }> }) {
  const shared = await sharedPage("inventory", (await params).id);
  if (shared) return shared;
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <ItemDetailScreen id={(await params).id} />
    </AppShell>
  );
}