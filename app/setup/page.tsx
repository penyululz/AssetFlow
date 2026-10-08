import { redirect } from "next/navigation";
import { SetupForm } from "@/components/AuthForms";
import { getDb } from "@/lib/server/db";
import { needsSetup } from "@/lib/server/setup";

export const dynamic = "force-dynamic";

export default async function SetupPage() {
  if (!(await needsSetup(getDb()))) redirect("/sign-in");
  return (
    <main className="auth">
      <p className="auth-brand">
        <span className="tag">AM</span> Asset Management
      </p>
      <h1>Set up this system</h1>
      <p className="muted">This creates a new, empty system and its first administrator. Labs and staff come later and are never required before you add an item.</p>
      <SetupForm />
    </main>
  );
}
