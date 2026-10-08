import { sql } from "drizzle-orm";
import type { Kind } from "@/lib/domain/tags";
import { administratorNames, visibleLabs, type LabRef } from "./access";
import type { Actor } from "./auth";
import { rows, type Db } from "./db";
import { listInventory, type ItemRow } from "./inventory";

export type HomeSummary = {
  user: Actor;
  labs: LabRef[];
  canAddItems: boolean;
  /** Why Add item is unavailable, when it is. */
  addItemBlock: null | "technician-no-labs" | "approver-read-only";
  administrators: string[];
  /** Administrators only: technicians who cannot work yet because no lab is assigned. */
  techniciansWithoutLabs: { id: string; name: string }[];
  recentItems: ItemRow[];
  /** The lab and kind this user saved last, offered as the starting choice next time. */
  lastUsed: { labId: string; kind: Kind } | null;
  changeCursor: number;
};

export async function homeSummary(db: Db, actor: Actor): Promise<HomeSummary> {
  const labs = await visibleLabs(db, actor);
  const administrators = await administratorNames(db);
  const techniciansWithoutLabs =
    actor.role === "administrator"
      ? rows<{ id: string; name: string }>(
          await db.execute(sql`
            select u.id, u.name from users u
            where u.role = 'technician' and u.active
              and not exists (select 1 from lab_assignments a join labs l on l.id = a.lab_id where a.user_id = u.id and l.archived_at is null)
            order by u.name`),
        )
      : [];
  const addItemBlock =
    actor.role === "approver" ? "approver-read-only" : actor.role === "technician" && labs.length === 0 ? "technician-no-labs" : null;
  const page = await listInventory(db, actor, { limit: 5 });
  const last = rows<{ labId: string; kind: Kind }>(
    await db.execute(sql`select lab_id as "labId", kind from items where created_by = ${actor.id} order by created_at desc limit 1`),
  )[0];
  return {
    user: actor,
    labs,
    canAddItems: addItemBlock === null,
    addItemBlock,
    administrators,
    techniciansWithoutLabs,
    recentItems: page.items,
    lastUsed: last && labs.some((lab) => lab.id === last.labId) ? last : null,
    changeCursor: page.changeCursor,
  };
}
