import { sql } from "drizzle-orm";
import { requireAdministrator } from "./access";
import type { Actor, Role } from "./auth";
import { rows, type Db } from "./db";

export type UserRow = {
  id: string;
  name: string;
  login: string;
  role: Role;
  active: boolean;
  mustChangePassword: boolean;
  version: number;
  labIds: string[];
  labCodes: string[];
  /** A technician with no lab cannot add items or inspect anything. */
  needsLabs: boolean;
};

export async function listUsers(db: Db, actor: Actor): Promise<UserRow[]> {
  requireAdministrator(actor, "see staff accounts");
  const found = rows<Omit<UserRow, "needsLabs">>(
    await db.execute(sql`
      select u.id, u.name, u.login, u.role, u.active, u.must_change_password as "mustChangePassword", u.version,
        coalesce(array_agg(l.id order by l.number) filter (where l.id is not null), '{}') as "labIds",
        coalesce(array_agg(l.code order by l.number) filter (where l.id is not null), '{}') as "labCodes"
      from users u
      left join lab_assignments a on a.user_id = u.id
      left join labs l on l.id = a.lab_id and l.archived_at is null
      group by u.id order by u.name`),
  );
  return found.map((user) => ({ ...user, needsLabs: user.role === "technician" && user.active && user.labIds.length === 0 }));
}
