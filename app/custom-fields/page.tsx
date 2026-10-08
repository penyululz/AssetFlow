import { AppShell } from "@/components/AppShell";
import { CustomFieldsScreen } from "@/components/CustomFieldsScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function CustomFieldsPage() {
  const summary = await pageSummary();
  return (
    <AppShell summary={summary}>
      <CustomFieldsScreen />
    </AppShell>
  );
}
