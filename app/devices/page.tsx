import { redirect } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { DevicesScreen } from "@/components/DevicesScreen";
import { accountsRequired } from "@/lib/server/local-workspace";
import { pageSummary } from "@/lib/server/page";

export const dynamic = "force-dynamic";

export default async function DevicesPage() {
  // Pairing belongs to a workspace with accounts. A local workspace has no one to pair a computer with.
  if (!accountsRequired()) redirect("/");
  const summary = await pageSummary({ requester: true });
  return (
    <AppShell summary={summary}>
      <DevicesScreen />
    </AppShell>
  );
}