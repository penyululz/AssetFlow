import {manageBackup} from "@/lib/server/backup/backup-management";
import { readJson, route } from "@/lib/server/http";
import { validation } from "@/lib/server/errors";
import { askForBackupNow, forgetClient, readLink, saveClient } from "@/lib/server/backup/google-drive";
import { startAccountChange,confirmAccountChange,cancelGoogleLink,confirmGoogleLink,googleStatus, startGoogleLink, unlinkGoogle } from "@/lib/server/backup/google-link";

/*
 * GET /api/google: this computer's Google link and its automatic backups.
 * POST /api/google { action }: "client" (the sign-in key), "forgetClient", "start" (a sign-in), "unlink", "backupNow".
 *
 * The link is kept in a file in the records folder, not in the database, so it is not a record and does not go
 * through /api/mutate.
 */

export async function GET(request: Request) {
  return route(request, "unmapped", async () => {
    return googleStatus();
  });
}

export async function POST(request: Request) {
  return route(request, "unmapped", async () => {
    const body = await readJson(request);
    switch (body.action) {
      case "client": {
        const clientId = typeof body.clientId === "string" ? body.clientId.trim() : "";
        const clientSecret = typeof body.clientSecret === "string" ? body.clientSecret.trim() : "";
        const issues = [];
        if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(clientId)) issues.push({ path: "clientId", message: "Paste the client ID. It ends in .apps.googleusercontent.com." });
        if (!/^[\w-]{10,}$/.test(clientSecret)) issues.push({ path: "clientSecret", message: "Paste the client secret shown beside the client ID." });
        if (issues.length) throw validation(issues);
        if(readLink()) throw validation([{path:"clientId",message:"Disconnect the current account first."}]);
        cancelGoogleLink();
        saveClient({ clientId, clientSecret });
        break;
      }
      case "forgetClient":
        if (readLink()) throw validation([{ path: "clientId", message: "Unlink the Google account first." }]);
        cancelGoogleLink();
        forgetClient();
        break;
      case "change":
        return {...(await startAccountChange(body.linkedAt)),status:googleStatus()};
      case "confirmChange":
        return {...(await confirmAccountChange(body.reviewId)),status:googleStatus()};
      case "start":
        return { ...(await startGoogleLink({ password: body.password, confirm: body.confirm,saved:body.saved,plan:body.plan })), status: googleStatus() };
      case "cancel":
        cancelGoogleLink();
        break;
      case "confirm":
        confirmGoogleLink(body.reviewId);
        break;
      case "unlink":
        return { ...(await unlinkGoogle(body.linkedAt)), status: googleStatus() };
      case "preview":
      case "save":
      case "rotate":
      case "pause":
      case "resume":
      case "retry":
      case "keep":
        return {preview:manageBackup(body),status:googleStatus()};
      case "backupNow":
        askForBackupNow();
        break;
      default:
        throw validation([{ path: "action", message: "Unknown action." }]);
    }
    return { status: googleStatus() };
  });
}
