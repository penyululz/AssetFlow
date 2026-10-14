import { createHash, randomBytes } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";
import { sql } from "drizzle-orm";
import { rows, type Db, type Tx } from "./db";
import { AppError, validation } from "./errors";

export type Role = "administrator" | "technician" | "approver" | "requester";
export type Actor = { id: string; name: string; login: string; role: Role; mustChangePassword: boolean; localWorkspace?: true };

export const SESSION_IDLE_HOURS = 12;
export const SESSION_ABSOLUTE_DAYS = 7;
export const PASSWORD_MIN_LENGTH = 12;
const MAX_FAILURES = 5;
const FAILURE_WINDOW_MINUTES = 15;

// Argon2id (the library default), 19 MiB memory, 2 passes: the OWASP baseline.
const ARGON = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export const hashPassword = (password: string) => hash(password, ARGON);

export function passwordIssue(password: unknown, path: string) {
  return typeof password === "string" && password.length >= PASSWORD_MIN_LENGTH
    ? null
    : { path, message: `Use at least ${PASSWORD_MIN_LENGTH} characters.` };
}

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

// Verified against when the login is unknown, so both failures take the same time.
let dummyHash: Promise<string> | undefined;

type UserRow = { id: string; name: string; login: string; role: Role; must_change_password: boolean; password_hash: string; active: boolean };

const toActor = (row: UserRow): Actor => ({
  id: row.id,
  name: row.name,
  login: row.login,
  role: row.role,
  mustChangePassword: row.must_change_password,
  ...(row.id === "00000000-0000-4000-8000-000000000001" ? { localWorkspace: true as const } : {}),
});

export async function loadActor(db: Tx, userId: string): Promise<Actor | null> {
  const found = rows<UserRow>(
    await db.execute(sql`select id, name, login, role, must_change_password, password_hash, active from users where id = ${userId} and active`),
  )[0];
  return found ? toActor(found) : null;
}

export async function signIn(db: Db, input: { login: string; password: string; ip: string }): Promise<{ token: string; user: Actor }> {
  const loginLower = String(input.login ?? "").trim().toLowerCase();
  const password = String(input.password ?? "");
  const wrong = new AppError(401, "SIGN_IN", "That login or password is not right.");
  if (!loginLower || !password) throw wrong;

  const failures = rows<{ n: string }>(
    await db.execute(sql`
      select count(*) as n from login_attempts
      where login_lower = ${loginLower} and not success
        and at > now() - make_interval(mins => ${FAILURE_WINDOW_MINUTES})
        and at > coalesce((select max(at) from login_attempts where login_lower = ${loginLower} and success), '-infinity')`),
  )[0];
  if (Number(failures?.n ?? 0) >= MAX_FAILURES) {
    throw new AppError(429, "TOO_MANY_ATTEMPTS", `Too many wrong passwords. Wait ${FAILURE_WINDOW_MINUTES} minutes, or ask an administrator to reset the password.`);
  }

  const user = rows<UserRow>(
    await db.execute(sql`select id, name, login, role, must_change_password, password_hash, active from users where lower(login) = ${loginLower}`),
  )[0];
  dummyHash ??= hashPassword(randomBytes(16).toString("hex"));
  const matches = await verify(user?.password_hash ?? (await dummyHash), password).catch(() => false);
  const success = Boolean(user && user.active && matches);
  await db.execute(sql`insert into login_attempts (login_lower, ip, success) values (${loginLower}, ${input.ip}, ${success})`);
  if (!success || !user) throw wrong;

  // The password was checked against a hash read a moment ago. A reset may have happened since, and it
  // revokes sessions: so the account is locked and read again, and the session is created only if the
  // hash that was verified is still the current one.
  const token = randomBytes(32).toString("base64url");
  const current = await db.transaction(async (tx) => {
    const now = rows<UserRow>(
      await tx.execute(sql`select id, name, login, role, must_change_password, password_hash, active from users where id = ${user.id} for update`),
    )[0];
    if (!now?.active || now.password_hash !== user.password_hash) return null;
    await tx.execute(sql`
      insert into sessions (token_hash, user_id, expires_at)
      values (${tokenHash(token)}, ${now.id}, now() + make_interval(days => ${SESSION_ABSOLUTE_DAYS}))`);
    return now;
  });
  if (!current) throw wrong;
  return { token, user: toActor(current) };
}

/** Resolves a session cookie to its user and slides the idle timer. Null when expired, revoked or unknown. */
export async function actorFromToken(db: Db, token: string | undefined): Promise<Actor | null> {
  if (!token) return null;
  // The idle timer is moved at most once a minute: a page asks every few seconds, and a write for each
  // ask would keep the database busy for nothing.
  const session = rows<{ user_id: string }>(
    await db.execute(sql`
      with found as (
        select id, user_id, last_seen_at from sessions
        where token_hash = ${tokenHash(token)} and revoked_at is null and expires_at > now()
          and last_seen_at > now() - make_interval(hours => ${SESSION_IDLE_HOURS})),
      touched as (update sessions s set last_seen_at = now() from found where s.id = found.id and found.last_seen_at < now() - interval '1 minute')
      select user_id from found`),
  )[0];
  return session ? loadActor(db, session.user_id) : null;
}

export async function signOut(db: Db, token: string | undefined) {
  if (!token) return;
  await db.execute(sql`update sessions set revoked_at = now() where token_hash = ${tokenHash(token)} and revoked_at is null`);
}

export async function changePassword(db: Db, actor: Actor, input: { current: string; next: string }) {
  const issue = passwordIssue(input.next, "next");
  if (issue) throw validation([issue]);
  const user = rows<UserRow>(await db.execute(sql`select password_hash from users where id = ${actor.id}`))[0];
  if (!user || !(await verify(user.password_hash, String(input.current ?? "")).catch(() => false))) {
    throw validation([{ path: "current", message: "The current password is not right." }]);
  }
  if (input.next === input.current) throw validation([{ path: "next", message: "Choose a password you have not used here." }]);
  const nextHash = await hashPassword(input.next);
  await db.transaction(async (tx) => {
    // Only replaces the password that was just verified. If an administrator reset it in the meantime,
    // nothing is changed and the reset stands.
    const changed = rows<{ id: string }>(
      await tx.execute(sql`
        update users set password_hash = ${nextHash}, must_change_password = false
        where id = ${actor.id} and active and password_hash = ${user.password_hash} returning id`),
    );
    if (changed.length === 0) throw validation([{ path: "current", message: "The password was changed while you were here. Sign in again with the new one." }]);
    await tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id) values (${actor.id}, 'user.password_change', 'user', ${actor.id})`);
  });
}
