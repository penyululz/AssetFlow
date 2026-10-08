import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { attention, listNotifications } from "@/lib/server/attention";
import type { Actor } from "@/lib/server/auth";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; tag: string } };
let t: TestDb;
let lab: string;
let tech: Actor;
let teacher: Actor;
let approver: Actor;
const opt: Record<string, string> = {};
const counts = async (actor: Actor) => Object.fromEntries((await attention(t.db, actor)).map((line) => [line.key, line.count]));

beforeAll(async () => {
  t = await openTestDb("lr3_attention");
  lab = (await addLab(t, "Electronics")).lab.id;
  tech = await addUser(t, "technician", "Alert Tech", [lab]);
  teacher = await addUser(t, "technician", "Alert Teacher", [(await addLab(t, "Other")).lab.id]);
  approver = await addUser(t, "approver", "Alert Approver");
  for (const row of (await t.owner.query("select seed_key, id from ref_options where seed_key is not null")).rows) opt[row.seed_key] = row.id;
});
afterAll(async () => t.close());

describe("what needs attention is counted from the records", () => {
  test("a lab with nothing wrong shows only what is true of it; each problem adds its own line", async () => {
    const make = (name: string) => mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name, tracking: "individual" });
    const pc = await make("Attention PC");
    const scope = await make("Attention scope");
    expect(await counts(tech)).toEqual({ not_assessed: 2 });

    await mutate(t.db, tech, "assessment.create", { itemId: pc.item.id, groups: [{ quantity: 1, functionalConditionId: opt["functional_condition.not_working"] }] });
    await mutate(t.db, tech, "workorder.create", { itemId: pc.item.id, title: "Replace power supply", actionIds: [opt["required_actions.needs_repair"]], priorityId: opt["priority.critical"], dueDate: "2099-01-01" });
    await t.owner.query("update work_orders set due_date = '2020-01-01'");
    const out = await mutate<{ checkout: { id: string } }>(t.db, tech, "checkout.create", { itemId: scope.item.id, recipientKind: "user", recipientUserId: teacher.id, requireAcceptance: true, dueDate: "2099-01-01" });
    await t.owner.query("update checkouts set due_date = '2020-01-01' where id = $1", [out.checkout.id]);
    await mutate(t.db, tech, "licence.create", { labId: lab, name: "Old licence", seats: 1, expiryDate: "2025-01-01", startDate: "2024-01-01", facets: { lifecycle_status: opt["lifecycle_status.active"] } });
    const asked = await mutate<{ purchase: { id: string; version: number } }>(t.db, tech, "purchase.request", { labId: lab, description: "Power supply", quantity: 1 });

    expect(await counts(tech)).toEqual({ work_overdue: 1, work_urgent: 1, not_working: 1, not_assessed: 1, checkouts_overdue: 1, licences_expiring: 1 });
    // an approver sees what waits for a decision; the recipient sees what waits for them, and nothing of a lab that is not theirs
    expect(await counts(approver)).toMatchObject({ purchases_to_decide: 1, work_overdue: 1 });
    expect(await counts(teacher)).toEqual({ awaiting_me: 1 });

    await mutate(t.db, approver, "purchase.decide", { id: asked.purchase.id, expectedVersion: asked.purchase.version, decision: "approved" });
    expect(await counts(tech)).toMatchObject({ purchases_to_order: 1 });
    expect((await counts(approver)).purchases_to_decide).toBeUndefined();
    for (const line of await attention(t.db, tech)) expect(line.href.startsWith("/")).toBe(true);
  });
});

describe("notifications", () => {
  test("the person concerned is told once, never about their own action, and can mark it read", async () => {
    const mine = await listNotifications(t.db, teacher);
    expect(mine.notifications.map((entry) => entry.kind)).toEqual(["checkout"]);
    expect(mine.notifications[0]!.title).toContain("Please confirm that you have it");
    expect(mine.unread).toBe(1);
    // the requester was told about the decision
    expect((await listNotifications(t.db, tech)).notifications.map((entry) => entry.title)).toEqual(["Your purchase request was approved."]);
    // nobody is told about what they did themselves
    expect((await listNotifications(t.db, approver)).notifications).toEqual([]);

    // a retried save does not notify twice
    const item = (await mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Retry meter", tracking: "individual" })).item;
    const requestId = randomUUID();
    const payload = { itemId: item.id, title: "Calibrate", actionIds: [opt["required_actions.needs_testing"]], priorityId: opt["priority.low"], ownerId: tech.id };
    await mutate(t.db, t.admin, "workorder.create", payload, requestId);
    await mutate(t.db, t.admin, "workorder.create", payload, requestId);
    const after = await listNotifications(t.db, tech);
    expect(after.notifications.filter((entry) => entry.kind === "work")).toHaveLength(1);
    expect(after.unread).toBe(2);

    expect(await mutate(t.db, tech, "notification.read", { ids: [after.notifications[0]!.id] })).toEqual({ unread: 1 });
    expect(await mutate(t.db, tech, "notification.read", {})).toEqual({ unread: 0 });
    // one person cannot mark another's as read
    await mutate(t.db, tech, "notification.read", { ids: [mine.notifications[0]!.id] });
    expect((await listNotifications(t.db, teacher)).unread).toBe(1);
  });
});
