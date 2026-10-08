import { redirect } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { ReferenceScreen } from "@/components/ReferenceScreen";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function ReferencePage() {
  const summary = await pageSummary();
  if (summary.user.role !== "administrator") redirect("/");
  return (
    <AppShell summary={summary}>
      <ReferenceScreen />
    </AppShell>
  );
}