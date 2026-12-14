/**
 * Linking this computer to a Google account: Google's sign-in for installed programs, with PKCE and an answer
 * address on this computer (http://127.0.0.1:<port>/callback) that exists only while a sign-in is in progress.
 *
 * The person signs in in the computer's own browser, never inside AssetFlow, so AssetFlow never sees their
 * Google password. Google then gives a long-lived key, which is sealed with DPAPI together with the backup
 * password and kept in the records folder.
 */
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import { conflict, validation } from "./errors";
import { BACKUPS_KEPT, DRIVE_FOLDER, readClient, readLink, readStatus, removeLink, revokeLink, SCOPES, seal, writeLink, type Fetch } from "./google-drive";

export const MIN_PASSWORD = 10;
const WAIT_MINUTES = 10;

type Pending = { state: string; outcome: "waiting" | "linked" | "failed"; message?: string; close: () => void };
let pending: Pending | null = null;
let fetcher: Fetch = (...args) => fetch(...args);
/** For tests: Google's token address answered by something else. */
export function useGoogleFetch(next: Fetch) {
  const previous = fetcher;
  fetcher = next;
  return () => void (fetcher = previous);
}

const base64url = (bytes: Buffer) => bytes.toString("base64url");
const page = (title: string, text: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem"><h1 style="font-size:22px">${title}</h1><p>${text}</p></body></html>`;

/** The email address Google put in the sign-in answer. It came straight from Google over HTTPS, so it is read as it is. */
function emailOf(idToken: unknown): string | null {
  if (typeof idToken !== "string") return null;
  try {
    const claims = JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf8")) as { email?: unknown };
    return typeof claims.email === "string" ? claims.email : null;
  } catch {
    return null;
  }
}

/**
 * Starts a sign-in and returns the Google address to open in the browser. The backup password is chosen now,
 * because every Drive copy is locked with it.
 */
export async function startGoogleLink(input: { password: unknown; confirm: unknown }): Promise<{ url: string }> {
  const client = readClient();
  if (!client) throw conflict("GOOGLE_NOT_SET_UP", "Enter the Google sign-in key first.");
  if (readLink()) throw conflict("GOOGLE_LINKED", "A Google account is already linked. Unlink it first.");
  const password = typeof input.password === "string" ? input.password : "";
  if (password.length < MIN_PASSWORD) throw validation([{ path: "password", message: `Use at least ${MIN_PASSWORD} characters.` }]);
  if (input.confirm !== password) throw validation([{ path: "confirm", message: "The two passwords are not the same." }]);

  pending?.close();
  const verifier = base64url(randomBytes(32));
  const state = base64url(randomBytes(16));
  const server = http.createServer();
  const current: Pending = { state, outcome: "waiting", close: () => server.close() };
  pending = current;
  const timer = setTimeout(() => {
    if (current.outcome === "waiting") Object.assign(current, { outcome: "failed", message: "The sign-in was not finished within ten minutes. Try again." });
    server.close();
  }, WAIT_MINUTES * 60_000);
  timer.unref();

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as { port: number }).port;
  const redirectUri = `http://127.0.0.1:${port}/callback`;

  server.on("request", (request, response) => {
    const url = new URL(request.url ?? "/", redirectUri);
    if (url.pathname !== "/callback" || url.searchParams.get("state") !== state || current.outcome !== "waiting") {
      response.writeHead(404, { "content-type": "text/html; charset=utf-8" }).end(page("Nothing here", "This page is not part of a sign-in in progress."));
      return;
    }
    const finish = (ok: boolean, message: string) => {
      Object.assign(current, { outcome: ok ? "linked" : "failed", message });
      response.writeHead(ok ? 200 : 400, { "content-type": "text/html; charset=utf-8" }).end(page(ok ? "AssetFlow is linked" : "AssetFlow was not linked", `${message} You can close this tab and go back to AssetFlow.`));
      clearTimeout(timer);
      server.close();
    };
    const refused = url.searchParams.get("error");
    if (refused) return finish(false, refused === "access_denied" ? "Google was not given permission." : `Google refused (${refused}).`);
    const code = url.searchParams.get("code");
    if (!code) return finish(false, "Google sent no answer.");
    void (async () => {
      try {
        const answer = await fetcher("https://oauth2.googleapis.com/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ code, client_id: client.clientId, client_secret: client.clientSecret, redirect_uri: redirectUri, grant_type: "authorization_code", code_verifier: verifier }),
        });
        const body = (await answer.json()) as { refresh_token?: string; id_token?: string; error?: string; error_description?: string };
        if (!answer.ok) return finish(false, `Google refused (${body.error_description ?? body.error ?? answer.status}).`);
        const email = emailOf(body.id_token);
        if (!body.refresh_token || !email) return finish(false, "Google's answer was incomplete. Try again.");
        writeLink({ email, linkedAt: new Date().toISOString(), refreshToken: seal(body.refresh_token), password: seal(password) });
        finish(true, `Backups will go to the Google Drive of ${email}.`);
      } catch (error) {
        finish(false, `Google could not be reached (${error instanceof Error ? error.message : "no answer"}).`);
      }
    })();
  });

  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: SCOPES.join(" "),
    code_challenge: base64url(createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
    state,
    access_type: "offline",
    prompt: "consent select_account",
  }).toString();
  return { url: url.toString() };
}

/** Forgets the link and asks Google to cancel the key. Files already in Drive stay there. */
export async function unlinkGoogle(): Promise<{ revoked: boolean }> {
  const link = readLink();
  if (!link) return { revoked: false };
  const revoked = await revokeLink(fetcher, link);
  removeLink();
  return { revoked };
}

/** What the Settings screen shows. */
export function googleStatus() {
  const client = readClient();
  const link = readLink();
  return {
    client: client ? { from: client.from, clientId: client.clientId } : null,
    linked: link ? { email: link.email, linkedAt: link.linkedAt } : null,
    signIn: pending ? { outcome: pending.outcome, message: pending.message ?? null } : null,
    backups: readStatus(),
    folder: DRIVE_FOLDER,
    kept: BACKUPS_KEPT,
    // Automatic backups are made by the desktop program's engine; a development server has none.
    automatic: !!process.env.AM_DATA_DIR,
  };
}
export type GoogleStatus = ReturnType<typeof googleStatus>;
