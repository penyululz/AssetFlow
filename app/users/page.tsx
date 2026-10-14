import { redirect } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { UsersScreen } from "@/components/UsersScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function UsersPage() {
  const summary = await pageSummary();
  if (summary.user.role !== "administrator" || summary.user.localWorkspace) redirect("/");
  return (
    <AppShell summary={summary}>
      <UsersScreen />
    </AppShell>
  );
}
