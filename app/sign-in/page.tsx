import { redirect } from "next/navigation";
import { SignInForm } from "@/components/AuthForms";
import { getDb } from "@/lib/server/db";
import { currentActor } from "@/lib/server/http";
import { needsSetup } from "@/lib/server/setup";

export const dynamic = "force-dynamic";

export default async function SignInPage() {
  const db = getDb();
  if (await needsSetup(db)) redirect("/setup");
  if (await currentActor(db)) redirect("/");
  return (
    <main className="auth">
      <p className="auth-brand">
        <img className="brand-icon" src="/branding/assetflow-v1/app-icon-96.png" alt="" width={28} height={28} /> AssetFlow
      </p>
      <h1>Sign in</h1>
      <SignInForm />
      <p className="muted">Forgot your password? An administrator can reset it.</p>
    </main>
  );
}
