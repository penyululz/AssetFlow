import { AppShell } from "@/components/AppShell";
import { ItemDetailScreen } from "@/components/ItemDetailScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function ItemPage({ params }: { params: Promise<{ id: string }> }) {
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <ItemDetailScreen id={(await params).id} />
    </AppShell>
  );
}