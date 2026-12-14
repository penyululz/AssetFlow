import { readJson, route } from "@/lib/server/http";
import { forbidden, validation } from "@/lib/server/errors";
import { askForBackupNow, forgetClient, readLink, saveClient } from "@/lib/server/google-drive";
import { googleStatus, startGoogleLink, unlinkGoogle } from "@/lib/server/google-link";

/*
 * GET /api/google: this computer's Google link and its automatic backups.
 * POST /api/google { action }: "client" (the sign-in key), "forgetClient", "start" (a sign-in), "unlink", "backupNow".
 *
 * The link is kept in a file in the records folder, not in the database, so it is not a record and does not go
 * through /api/mutate. Administrators only.
 */
const adminOnly = (role: string) => {
  if (role !== "administrator") throw forbidden("Only an administrator can change the Google Drive link.");
};

export async function GET(request: Request) {
  return route(request, async ({ actor }) => {
    adminOnly(actor.role);
    return googleStatus();
  });
}

export async function POST(request: Request) {
  return route(request, async ({ actor }) => {
    adminOnly(actor.role);
    const body = await readJson(request);
    switch (body.action) {
      case "client": {
        const clientId = typeof body.clientId === "string" ? body.clientId.trim() : "";
        const clientSecret = typeof body.clientSecret === "string" ? body.clientSecret.trim() : "";
        const issues = [];
        if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(clientId)) issues.push({ path: "clientId", message: "Paste the client ID. It ends in .apps.googleusercontent.com." });
        if (!/^[\w-]{10,}$/.test(clientSecret)) issues.push({ path: "clientSecret", message: "Paste the client secret shown beside the client ID." });
        if (issues.length) throw validation(issues);
        saveClient({ clientId, clientSecret });
        break;
      }
      case "forgetClient":
        if (readLink()) throw validation([{ path: "clientId", message: "Unlink the Google account first." }]);
        forgetClient();
        break;
      case "start":
        return { ...(await startGoogleLink({ password: body.password, confirm: body.confirm })), status: googleStatus() };
      case "unlink":
        return { ...(await unlinkGoogle()), status: googleStatus() };
      case "backupNow":
        askForBackupNow();
        break;
      default:
        throw validation([{ path: "action", message: "Unknown action." }]);
    }
    return { status: googleStatus() };
  });
}
