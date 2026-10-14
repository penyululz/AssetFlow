import { redirect } from "next/navigation";
import { ChangePasswordForm } from "@/components/AuthForms";
import { currentActor } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export default async function ChangePasswordPage() {
  const actor = await currentActor();
  if (!actor) redirect("/sign-in");
  if (actor.localWorkspace) redirect("/");
  return (
    <main className="auth">
      <p className="auth-brand">
        <img className="brand-icon" src="/branding/assetflow-v1/app-icon-96.png" alt="" width={28} height={28} /> AssetFlow
      </p>
      <h1>Choose your password</h1>
      <p className="muted">
        {actor.mustChangePassword
          ? `Welcome, ${actor.name}. You signed in with a temporary password. Choose your own to continue.`
          : "Enter your current password, then the new one."}
      </p>
      <ChangePasswordForm />
    </main>
  );
}
