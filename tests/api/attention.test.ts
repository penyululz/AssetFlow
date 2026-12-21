import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { fridayOnOrAfter as weekOf_, todayIn } from "@/lib/domain/weeks";
import { attention, listNotifications } from "@/lib/server/reports/attention";
import type { Actor } from "@/lib/server/auth";
import { addLab, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; tag: string } };
let t: TestDb;
let lab: string;
let operator: Actor;
const opt: Record<string, string> = {};
const counts = async () => Object.fromEntries((await attention(t.db, operator)).map((line) => [line.key, line.count]));

beforeAll(async () => {
  t = await openTestDb("lr3_attention");
  operator = t.admin;
  lab = (await addLab(t, "Electronics")).lab.id;
  await addLab(t, "Other");
  for (const row of (await t.owner.query("select seed_key, id from ref_options where seed_key is not null")).rows) opt[row.seed_key] = row.id;
});
afterAll(async () => t.close());

describe("what needs attention is counted from the records", () => {
  test("a site with nothing wrong shows only what is true of it; each problem adds its own line", async () => {
    const make = (name: string) => mutate<One>(t.db, operator, "item.create", { labId: lab, kind: "equipment", name, tracking: "individual" });
    const pc = await make("Attention PC");
    const scope = await make("Attention scope");
    expect(await counts()).toEqual({ not_assessed: 2 });

    await mutate(t.db, operator, "assessment.create", { itemId: pc.item.id, groups: [{ quantity: 1, functionalConditionId: opt["functional_condition.not_working"] }] });
    await mutate(t.db, operator, "workorder.create", { itemId: pc.item.id, title: "Replace power supply", actionIds: [opt["required_actions.needs_repair"]], priorityId: opt["priority.critical"], dueDate: "2099-01-01" });
    await t.owner.query("update work_orders set due_date = '2020-01-01'");
    const out = await mutate<{ checkout: { id: string } }>(t.db, operator, "checkout.create", { itemId: scope.item.id, recipientKind: "person", recipientName: "Alert Teacher", dueDate: "2099-01-01" });
    // a handover made before acceptance was dropped still waits to be confirmed
    await t.owner.query("update checkouts set acceptance = 'pending' where id = $1", [out.checkout.id]);
    await t.owner.query("update checkouts set due_date = '2020-01-01' where id = $1", [out.checkout.id]);
    await mutate(t.db, operator, "licence.create", { labId: lab, name: "Old licence", seats: 1, expiryDate: "2025-01-01", startDate: "2024-01-01", facets: { lifecycle_status: opt["lifecycle_status.active"] } });
    const asked = await mutate<{ purchase: { id: string; version: number } }>(t.db, operator, "purchase.request", { labId: lab, description: "Power supply", quantity: 1 });

    expect(await counts()).toEqual({ work_overdue: 1, work_urgent: 1, not_working: 1, not_assessed: 1, checkouts_overdue: 1, licences_expiring: 1, purchases_to_decide: 1, awaiting_me: 1 });

    await mutate(t.db, operator, "purchase.decide", { id: asked.purchase.id, expectedVersion: asked.purchase.version, decision: "approved" });
    expect(await counts()).toMatchObject({ purchases_to_order: 1 });
    expect((await counts()).purchases_to_decide).toBeUndefined();
    // a handover waiting to be confirmed stops counting once it is confirmed
    const version = (await t.owner.query("select version from checkouts where id = $1", [out.checkout.id])).rows[0].version as number;
    await mutate(t.db, operator, "checkout.respond", { id: out.checkout.id, expectedVersion: version, decision: "accepted" });
    expect((await counts()).awaiting_me).toBeUndefined();
    for (const line of await attention(t.db, operator)) expect(line.href.startsWith("/")).toBe(true);
  });
});

describe("notifications", () => {
  test("a message kept from before the upgrade can be read and marked read", async () => {
    // A message kept from before the upgrade, addressed to the local workspace, can be read and marked read.
    await t.owner.query("insert into notifications (user_id, kind, title, href, dedupe_key) values ($1, 'work', 'Kept message', '/actions', 'kept:1'), ($1, 'work', 'Another', '/actions', 'kept:2')", [operator.id]);
    const mine = await listNotifications(t.db, operator);
    expect(mine.unread).toBe(2);
    expect(await mutate(t.db, operator, "notification.read", { ids: [mine.notifications[0]!.id] })).toEqual({ unread: 1 });
    expect(await mutate(t.db, operator, "notification.read", {})).toEqual({ unread: 0 });
  });
});

describe("your own work counts as waiting", () => {
  test("your own submitted week and your own purchase request count as waiting", async () => {
    const week = await mutate<{ inspection: { id: string } }>(t.db, t.admin, "inspection.open", { labId: lab, weekEnding: weekOf_(todayIn()) });
    await t.owner.query("update inspections set status = 'submitted', submitted_by = $1 where id = $2", [t.admin.id, week.inspection.id]);
    await mutate(t.db, t.admin, "purchase.request", { labId: lab, description: "My own request", quantity: 1 });
    expect(await counts()).toMatchObject({ reviews: 1, purchases_to_decide: 1 });
  });
});
