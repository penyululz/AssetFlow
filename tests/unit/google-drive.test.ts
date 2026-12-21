import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AUTOMATIC_PREFIX, autoBackupTick } from "@/engine/auto-backup";
import { sha256 } from "@/engine/backup";
import { unpackBackup } from "@/lib/server/backup/backup-pack";
import { askForBackupNow, readLink, readStatus, saveClient, useSealer, writeLink, type Fetch } from "@/lib/server/backup/google-drive";
import { confirmGoogleLink, googleStatus, startGoogleLink, unlinkGoogle, useGoogleFetch } from "@/lib/server/backup/google-link";

let root: string;
let restoreSealer: () => void;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "am-google-"));
  vi.stubEnv("AM_DATA_DIR", path.join(root, "data"));
  vi.stubEnv("AM_GOOGLE_CLIENT_ID", "");
  vi.stubEnv("AM_GOOGLE_CLIENT_SECRET", "");
  // Sealing is DPAPI on a real computer; here it only has to be reversible.
  restoreSealer = useSealer({ seal: (plain) => `sealed:${Buffer.from(plain).toString("base64")}`, open: (sealed) => Buffer.from(sealed.slice(7), "base64").toString() });
});
afterEach(() => {
  restoreSealer();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

/** A stand-in for Google Drive, holding what is uploaded in memory. */
function fakeDrive() {
  const files = new Map<string, { name: string; parent?: string; folder: boolean; trashed: boolean; createdTime: string; bytes?: Buffer }>();
  const sessions = new Map<string, { id:string; name: string; parent: string; chunks: Buffer[] }>();
  let next = 0;
  let clock = 0;
  const state = { down: false, calls: 0 };
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  const fetcher: Fetch = async (input, init) => {
    state.calls++;
    if (state.down) throw new Error("getaddrinfo ENOTFOUND www.googleapis.com");
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    if (url.host === "oauth2.googleapis.com" && url.pathname === "/token") return json({ access_token: "access" });
    if(url.pathname.endsWith("/userinfo")) return json({email:"lab@example.org",email_verified:true,sub:"abc"});
    if(url.pathname.endsWith("/generateIds")) return json({ids:["reserved"+next++]});
    if (url.pathname.startsWith("/upload/drive/v3/files/session/")) {
      const session = sessions.get(url.pathname)!;
      session.chunks.push(Buffer.from(init!.body as Uint8Array));
      const id = session.id;
      files.set(id, { name: session.name, parent: session.parent, folder: false, trashed: false, createdTime: new Date(1_800_000_000_000 + clock++ * 1000).toISOString(), bytes: Buffer.concat(session.chunks) });
      return json({ id });
    }
    if (url.pathname === "/upload/drive/v3/files") {
      const meta = JSON.parse(String(init!.body)) as { id:string;name: string; parents: string[] };
      const key = `/upload/drive/v3/files/session/${next++}`;
      sessions.set(key, { id:meta.id,name: meta.name, parent: meta.parents[0]!, chunks: [] });
      return new Response(null, { status: 200, headers: { location: `https://www.googleapis.com${key}` } });
    }
    const id = url.pathname.split("/files/")[1];
    if (id && method === "GET") return files.has(id) ? json({ id, trashed: files.get(id)!.trashed, parents:[files.get(id)!.parent],size:files.get(id)?.bytes?.length,
      sha256Checksum:createHash("sha256").update(files.get(id)?.bytes ?? "").digest("hex") }) : json({ error: { message: "not found" } }, 404);
    if (id && method === "PATCH") {
      files.get(decodeURIComponent(id))!.trashed = true;
      return json({ id,trashed:true });
    }
    if (method === "POST") {
      const meta = JSON.parse(String(init!.body)) as { name: string };
      const made = `d${next++}`;
      files.set(made, { name: meta.name, folder: true, trashed: false, createdTime: new Date().toISOString() });
      return json({ id: made });
    }
    const q = url.searchParams.get("q") ?? "";
    const live = [...files.entries()].filter(([, file]) => !file.trashed);
    if (q.includes("vnd.google-apps.folder")) return json({ files: live.filter(([, file]) => file.folder).map(([fileId]) => ({ id: fileId })) });
    return json({
      files: live
        .filter(([, file]) => !file.folder && q.includes(`'${file.parent}' in parents`))
        .sort((a, b) => b[1].createdTime.localeCompare(a[1].createdTime))
        .map(([fileId, file]) => ({ id: fileId, name: file.name, createdTime: file.createdTime })),
    });
  };
  const backups = () => [...files.values()].filter((file) => !file.folder && !file.trashed);
  return { fetcher, files, backups, state };
}

const backupsDir = () => path.join(root, "Documents", "Asset Management backups");
const automatic = () => readdirSync(path.join(backupsDir(), "Automatic")).filter((name) => name.startsWith(AUTOMATIC_PREFIX)).sort();
/** Makes a small backup folder, as the real backup would. */
const makeBackup = async (folder: string) => {
  mkdirSync(folder, { recursive: true });
  const dump = path.join(folder, "database.dump");
  writeFileSync(dump, "db");
  writeFileSync(path.join(folder, "manifest.json"), JSON.stringify({
    version: 2, automatic: true, database: "test", migrations: 1, madeAt: new Date().toISOString(),
    dump: { file: "database.dump", bytes: 2, sha256: await sha256(dump) }, files: { count: 0, bytes: 0, entries: [] },
  }));
};
const link = () => {
  saveClient({ clientId: "id.apps.googleusercontent.com", clientSecret: "secret-secret" });
  writeLink({ email: "lab@example.org", linkedAt: new Date().toISOString(), refreshToken: "sealed:cmVmcmVzaA==", password: "sealed:Y29ycmVjdCBob3JzZSBiYXR0ZXJ5" });
};
const at = (day: number, hour = 9) => () => new Date(Date.UTC(2026, 11, day, hour));

test("without a Google account, a backup is made on this computer once a day and nothing is sent anywhere", async () => {
  const drive = fakeDrive();
  const deps = { makeBackup, backupsDir: backupsDir(), fetcher: drive.fetcher };
  expect((await autoBackupTick({ ...deps, now: at(1) })).made).toBeTruthy();
  expect(await autoBackupTick({ ...deps, now: at(1, 20) })).toEqual({});
  expect((await autoBackupTick({ ...deps, now: at(2, 10) })).made).toBeTruthy();
  expect(automatic()).toHaveLength(2);
  expect(drive.state.calls).toBe(0);
  expect(readStatus().lastLocalAt).toBe(at(2, 10)().toISOString());
});

test("with an account linked, each day's backup is locked and put in that Drive; the newest 14 are kept in both places", async () => {
  link();
  const drive = fakeDrive();
  // A backup made by hand in the same folder is never removed.
  mkdirSync(path.join(backupsDir(), "Automatic", "My own copy"), { recursive: true });
  for (let day = 1; day <= 16; day++) {
    const outcome = await autoBackupTick({ makeBackup, backupsDir: backupsDir(), fetcher: drive.fetcher, now: at(day) });
    expect(outcome.uploaded).toMatch(/^AssetFlow backup 2026-12-\d\d-09-00-00\.afbackup$/);
  }
  expect(automatic()).toHaveLength(14);
  expect(automatic()[0]).toContain("2026-12-03");
  expect(existsSync(path.join(backupsDir(), "Automatic", "My own copy"))).toBe(true);
  expect(drive.backups()).toHaveLength(14);
  expect([...drive.files.values()].filter((file) => file.folder).map((file) => file.name)).toEqual(["AssetFlow backups"]);
  expect(readLink()?.folderId).toBeTruthy();
  expect(readStatus()).toMatchObject({ lastUploadEmail: "lab@example.org" });

  // What reached Drive is locked, and opens with the backup password.
  const copy = drive.backups().at(-1)!;
  expect(copy.bytes!.includes(Buffer.from("manifest"))).toBe(false);
  writeFileSync(path.join(root, "copy.afbackup"), copy.bytes!);
  await unpackBackup(path.join(root, "copy.afbackup"), path.join(root, "opened"), "correct horse battery");
  expect(readdirSync(path.join(root, "opened")).sort()).toEqual(["database.dump", "manifest.json"]);
});

test("when Google cannot be reached, the local backup stays and the upload is tried again an hour later", async () => {
  link();
  const drive = fakeDrive();
  drive.state.down = true;
  const deps = { makeBackup, backupsDir: backupsDir(), fetcher: drive.fetcher };
  const first = await autoBackupTick({ ...deps, now: at(5, 9) });
  expect(first.made).toBeTruthy();
  expect(first.error).toMatch(/did not reach Google Drive/);
  expect(readStatus().uploadPending).toBe(first.made);
  drive.state.down = false;
  expect(await autoBackupTick({ ...deps, now: at(5, 9) })).toEqual({}); // too soon
  const retried = await autoBackupTick({ ...deps, now: at(5, 10) });
  expect(retried.uploaded).toBeTruthy();
  expect(retried.made).toBeUndefined();
  expect(readStatus().uploadPending).toBeUndefined();
  expect(readStatus().lastError).toBeUndefined();
});

test("Back up now makes one at once, even if today's is done", async () => {
  const deps = { makeBackup, backupsDir: backupsDir(), fetcher: fakeDrive().fetcher };
  await autoBackupTick({ ...deps, now: at(7, 9) });
  askForBackupNow();
  expect((await autoBackupTick({ ...deps, now: at(7, 9) })).made).toBeTruthy();
  expect(await autoBackupTick({ ...deps, now: at(7, 9) })).toEqual({});
});

test("a backup that fails is reported and not retried every minute", async () => {
  const failing = async () => {
    throw new Error("Open AssetFlow first");
  };
  const deps = { makeBackup: failing, backupsDir: backupsDir() };
  expect((await autoBackupTick({ ...deps, now: at(8, 9) })).error).toMatch(/Open AssetFlow first/);
  expect(readStatus().lastError).toMatch(/was not made/);
  expect(await autoBackupTick({ ...deps, now: at(8, 9) })).toEqual({});
});

test("signing in: only the right answer links the account, and the password must be long enough and typed twice", async () => {
  await expect(startGoogleLink({ password: "long enough pw", confirm: "long enough pw" })).rejects.toMatchObject({ code: "GOOGLE_NOT_SET_UP" });
  saveClient({ clientId: "id.apps.googleusercontent.com", clientSecret: "secret-secret" });
  await expect(startGoogleLink({ password: "short", confirm: "short" })).rejects.toMatchObject({ issues: [{ path: "password" }] });
  await expect(startGoogleLink({ password: "long enough pw", confirm: "different pw" })).rejects.toMatchObject({ issues: [{ path: "confirm" }] });

  const sent: URLSearchParams[] = [];
  const user={sub:"123",email:"person@gmail.com",email_verified:true};
  const restore = useGoogleFetch(async (_input, init) => {
    if(String(_input).endsWith("userinfo")) return Response.json(user);
    sent.push(new URLSearchParams(String(init!.body)));
    return new Response(JSON.stringify({ refresh_token: "the-refresh", access_token: "temporary" }), { status: 200 });
  });
  try {
    const { url } = await startGoogleLink({ password: "long enough pw", confirm: "long enough pw",saved:true });
    const asked = new URL(url);
    expect(asked.origin).toBe("https://accounts.google.com");
    expect(asked.searchParams.get("scope")).toBe("openid email https://www.googleapis.com/auth/drive.file");
    expect(asked.searchParams.get("code_challenge_method")).toBe("S256");
    const redirect = asked.searchParams.get("redirect_uri")!;
    expect(redirect).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);

    // An answer with the wrong state is not taken.
    expect((await fetch(`${redirect}?state=wrong&code=abc`)).status).toBe(404);
    expect(readLink()).toBeNull();

    const answer = await fetch(`${redirect}?state=${asked.searchParams.get("state")}&code=abc`);
    expect(answer.status).toBe(200);
    expect(await answer.text()).toContain("Review");
    expect(readLink()).toBeNull();
    const review=googleStatus().signIn?.reviewId;
    confirmGoogleLink(review);
    confirmGoogleLink(review);
    expect(sent[0]!.get("code_verifier")).toBeTruthy();
    expect(readLink()).toMatchObject({ email: "person@gmail.com" });
    // Nothing secret is kept in the clear.
    expect(JSON.stringify(readLink())).not.toContain("the-refresh");
    expect(JSON.stringify(readLink())).not.toContain("long enough pw");
    expect(googleStatus().linked?.email).toBe("person@gmail.com");
    await expect(startGoogleLink({ password: "long enough pw", confirm: "long enough pw" })).rejects.toMatchObject({ code: "GOOGLE_LINKED" });

    expect(await unlinkGoogle(googleStatus().linked?.linkedAt)).toEqual({ revoked: true });
    expect(readLink()).toBeNull();
  } finally {
    restore();
  }
});

test("a refusal at Google's sign-in page links nothing", async () => {
  saveClient({ clientId: "id.apps.googleusercontent.com", clientSecret: "secret-secret" });
  const { url } = await startGoogleLink({ password: "long enough pw", confirm: "long enough pw",saved:true });
  const asked = new URL(url);
  const answer = await fetch(`${asked.searchParams.get("redirect_uri")}?state=${asked.searchParams.get("state")}&error=access_denied`);
  expect(answer.status).toBe(400);
  expect(readLink()).toBeNull();
  expect(googleStatus().signIn).toMatchObject({ outcome: "failed", message: "Google was not given permission." });
});
