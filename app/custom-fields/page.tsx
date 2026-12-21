import { AppShell } from "@/components/shell/AppShell";
import { CustomFieldsScreen } from "@/components/settings/CustomFieldsScreen";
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
