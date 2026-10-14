import { redirect } from "next/navigation";
import { SetupForm } from "@/components/AuthForms";
import { getDb } from "@/lib/server/db";
import { needsSetup } from "@/lib/server/setup";
import { accountsRequired } from "@/lib/server/local-workspace";

export const dynamic = "force-dynamic";

export default async function SetupPage() {
  if (!accountsRequired()) redirect("/");
  if (!(await needsSetup(getDb()))) redirect("/sign-in");
  return (
    <main className="auth">
      <p className="auth-brand">
        <img className="brand-icon" src="/branding/assetflow-v1/app-icon-96.png" alt="" width={28} height={28} /> AssetFlow
      </p>
      <h1>Set up this system</h1>
      <p className="muted">This creates a new, empty system and its first administrator. Sites and staff come later and are never required before you add an item.</p>
      <SetupForm />
    </main>
  );
}
