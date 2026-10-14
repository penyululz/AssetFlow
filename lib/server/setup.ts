import { sql } from "drizzle-orm";
import { tidyName } from "@/lib/domain/names";
import { hashPassword, passwordIssue } from "./auth";
import { rows, type Db } from "./db";
import { conflict, validation, type Issue } from "./errors";
import { accountsRequired, localWorkspaceActor } from "./local-workspace";

export async function needsSetup(db: Db): Promise<boolean> {
  if (!accountsRequired()) {
    await localWorkspaceActor(db);
    return false;
  }
  const found = rows<{ n: string }>(await db.execute(sql`select count(*) as n from users`))[0];
  return Number(found?.n ?? 0) === 0;
}

/** First run only: creates the organisation and its first administrator with the password they chose. */
export async function runSetup(
  db: Db,
  input: { organisationName: string; name: string; login: string; password: string },
): Promise<{ userId: string }> {
  const organisationName = tidyName(String(input.organisationName ?? ""));
  const name = tidyName(String(input.name ?? ""));
  const login = String(input.login ?? "").trim();
  const issues: Issue[] = [];
  if (!organisationName) issues.push({ path: "organisationName", message: "Enter the organisation or campus name." });
  if (!name) issues.push({ path: "name", message: "Enter your name." });
  if (!/^\S+@\S+$/.test(login)) issues.push({ path: "login", message: "Enter a login such as admin@assets.local." });
  const weak = passwordIssue(input.password, "password");
  if (weak) issues.push(weak);
  if (issues.length) throw validation(issues);

  const passwordHash = await hashPassword(input.password);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(3001)`);
    const existing = rows<{ n: string }>(await tx.execute(sql`select count(*) as n from users`))[0];
    if (Number(existing?.n ?? 0) > 0) {
      throw conflict("ALREADY_SET_UP", "This system is already set up. Sign in instead.");
    }
    await tx.execute(sql`insert into organisation (name) values (${organisationName})`);
    const user = rows<{ id: string }>(
      await tx.execute(sql`
        insert into users (name, login, password_hash, role) values (${name}, ${login}, ${passwordHash}, 'administrator') returning id`),
    )[0]!;
    await tx.execute(sql`
      insert into audit_events (actor_id, action, entity, entity_id) values (${user.id}, 'setup.complete', 'organisation', 'campus')`);
    return { userId: user.id };
  });
}
