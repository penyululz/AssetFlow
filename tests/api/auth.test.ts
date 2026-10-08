import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { actorFromToken, changePassword, signIn, signOut } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { runSetup } from "@/lib/server/setup";
import { addUser, openTestDb, TEST_PASSWORD, type TestDb } from "../helpers/testdb";

let t: TestDb;
beforeAll(async () => {
  t = await openTestDb("lr3_auth");
});
afterAll(async () => t.close());

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected the call to be rejected");
}

describe("setup", () => {
  test("stores an Argon2id hash, never the password", async () => {
    const row = (await t.owner.query("select password_hash from users where id = $1", [t.admin.id])).rows[0];
    expect(row.password_hash).toMatch(/^\$argon2id\$/);
    expect(row.password_hash).not.toContain(TEST_PASSWORD);
  });

  test("refuses to run again once an administrator exists", async () => {
    const error = await failure(
      runSetup(t.db, { organisationName: "Other", name: "Mallory", login: "mallory@labreport.local", password: "another long password" }),
    );
    expect(error.status).toBe(409);
  });
});

describe("sign-in", () => {
  test("a correct password opens a session that identifies the user", async () => {
    const { token, user } = await signIn(t.db, { login: "ADMIN@labreport.local ", password: TEST_PASSWORD, ip: "10.0.0.1" });
    expect(user.role).toBe("administrator");
    const actor = await actorFromToken(t.db, token);
    expect(actor?.id).toBe(t.admin.id);
    const stored = (await t.owner.query("select token_hash from sessions where user_id = $1", [t.admin.id])).rows;
    expect(stored.some((row) => row.token_hash === token)).toBe(false);
  });

  test("a wrong password and an unknown login give the same answer", async () => {
    const wrong = await failure(signIn(t.db, { login: "admin@labreport.local", password: "not the password", ip: "10.0.0.2" }));
    const unknown = await failure(signIn(t.db, { login: "nobody@labreport.local", password: "not the password", ip: "10.0.0.2" }));
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(unknown.message).toBe(wrong.message);
  });

  test("repeated failures are rate-limited", async () => {
    const tech = await addUser(t, "technician", "Rate Limited");
    for (let i = 0; i < 5; i++) {
      await failure(signIn(t.db, { login: tech.login, password: "wrong wrong wrong", ip: "10.0.0.3" }));
    }
    const blocked = await failure(signIn(t.db, { login: tech.login, password: TEST_PASSWORD, ip: "10.0.0.3" }));
    expect(blocked.status).toBe(429);
  });

  test("a deactivated account cannot sign in and its sessions stop working", async () => {
    const tech = await addUser(t, "technician", "Leaving Soon");
    const { token } = await signIn(t.db, { login: tech.login, password: TEST_PASSWORD, ip: "10.0.0.4" });
    await t.owner.query("update users set active = false where id = $1", [tech.id]);
    expect(await actorFromToken(t.db, token)).toBeNull();
    expect((await failure(signIn(t.db, { login: tech.login, password: TEST_PASSWORD, ip: "10.0.0.4" }))).status).toBe(401);
  });
});

describe("sessions", () => {
  test("sign-out ends the session", async () => {
    const { token } = await signIn(t.db, { login: "admin@labreport.local", password: TEST_PASSWORD, ip: "10.0.0.5" });
    await signOut(t.db, token);
    expect(await actorFromToken(t.db, token)).toBeNull();
  });

  test("a session idle for more than 12 hours has expired", async () => {
    const { token } = await signIn(t.db, { login: "admin@labreport.local", password: TEST_PASSWORD, ip: "10.0.0.6" });
    await t.owner.query("update sessions set last_seen_at = now() - interval '12 hours 1 minute' where revoked_at is null");
    expect(await actorFromToken(t.db, token)).toBeNull();
  });

  test("a session older than 7 days has expired even if active", async () => {
    const { token } = await signIn(t.db, { login: "admin@labreport.local", password: TEST_PASSWORD, ip: "10.0.0.7" });
    await t.owner.query("update sessions set expires_at = now() - interval '1 minute' where revoked_at is null");
    expect(await actorFromToken(t.db, token)).toBeNull();
  });
});

describe("temporary passwords", () => {
  test("a new staff account must change its password, and the change is enforced at 12 characters", async () => {
    const tech = await addUser(t, "technician", "First Timer");
    expect(tech.mustChangePassword).toBe(true);
    const short = await failure(changePassword(t.db, tech, { current: TEST_PASSWORD, next: "short" }));
    expect(short.status).toBe(400);
    await changePassword(t.db, tech, { current: TEST_PASSWORD, next: "a brand new long password" });
    const { user } = await signIn(t.db, { login: tech.login, password: "a brand new long password", ip: "10.0.0.8" });
    expect(user.mustChangePassword).toBe(false);
  });
});
