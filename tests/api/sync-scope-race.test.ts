import { expect, test, vi } from "vitest";
import { listReference } from "@/lib/server/reference";
import { syncBootstrap, syncPull } from "@/lib/server/sync";
import * as ticketReads from "@/lib/server/tickets";
import { addLab, addUser, mutate, openTestDb } from "../helpers/testdb";

test("revoking site access while bootstrap is reading cannot label old internal notes with the new access scope", async () => {
  const t = await openTestDb("lr3_sync_scope_race");
  try {
    const lab = (await addLab(t, "Scope race lab")).lab.id;
    const actor = await addUser(t, "technician", "Scope race technician", [lab]);
    const categoryId = (await listReference(t.db, t.admin, {})).find((option) => option.seedKey === "ticket_category.other")!.id;
    const made = await mutate<{ ticket: { id: string } }>(t.db, actor, "ticket.create", { subject: "Owned ticket", description: "x", categoryId, labId: lab });
    await mutate(t.db, t.admin, "ticket.comment", { ticketId: made.ticket.id, body: "Internal note read just before access was revoked", internal: true });
    const realDetail = ticketReads.ticketDetail;
    const detail = vi.spyOn(ticketReads, "ticketDetail").mockImplementationOnce(async (...args) => {
      const snapshot = await realDetail(...args);
      // The administrator's revocation commits after the old snapshot was read, before bootstrap returns.
      await t.owner.query("delete from lab_assignments where user_id = $1", [actor.id]);
      return snapshot;
    });
    try {
      const copy = await syncBootstrap(t.db, actor);
      expect(detail).toHaveBeenCalledOnce();
      expect(JSON.stringify(copy.tickets)).toContain("Internal note read just before access was revoked");
      // This copy must carry its OLD scope, so the next pull requires it to be replaced.
      expect(await syncPull(t.db, actor, { since: copy.changeCursor, generation: copy.generation, held: [made.ticket.id] })).toMatchObject({ reset: true, tickets: [] });
    } finally { detail.mockRestore(); }
  } finally { await t.close(); }
});
