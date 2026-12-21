import { AppShell } from "@/components/shell/AppShell";
import { ImportScreen } from "@/components/settings/ImportScreen";
import { sharedPage } from "@/lib/edition/ui";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function ImportPage({ searchParams }: { searchParams: Promise<{ job?: string }> }) {
  const shared = await sharedPage("import");
  if (shared) return shared;
  const summary = await pageSummary();
  const { job } = await searchParams;
  return (
    <AppShell summary={summary}>
      <ImportScreen job={typeof job === "string" && /^[0-9a-f-]{36}$/i.test(job) ? job : undefined} />
    </AppShell>
  );
}
