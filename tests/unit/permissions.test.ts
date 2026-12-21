import { describe, expect, test } from "vitest";
import { BUILT_IN_ROLES, can, labsFor, PERMISSION_SCOPE, STANDALONE_EXCLUDED, type Grant } from "@/lib/domain/permissions";

const grant = (roleKey: keyof typeof BUILT_IN_ROLES, labId: string | null): Grant => ({ roleKey, permissions: BUILT_IN_ROLES[roleKey].permissions, labId });

describe("permission catalogue", () => {
  test("built-in roles match spec 5.5", () => {
    expect(BUILT_IN_ROLES.administrator.permissions).not.toContain("finance.view");
    expect(BUILT_IN_ROLES.administrator.permissions).not.toContain("finance.export");
    expect(BUILT_IN_ROLES.administrator.permissions).toContain("accounts.manage");
    expect(BUILT_IN_ROLES.technician.permissions).toEqual(expect.arrayContaining(["inventory.edit", "loans.handout", "repairs.work", "stock.adjust", "reports.view"]));
    expect(BUILT_IN_ROLES.technician.permissions).not.toContain("accounts.manage");
    expect(BUILT_IN_ROLES.technician.permissions).not.toContain("inventory.delete");
    expect(BUILT_IN_ROLES.approver.permissions).toEqual(expect.arrayContaining(["inspections.review", "purchasing.approve", "reports.export"]));
    expect([...BUILT_IN_ROLES.requester.permissions].sort()).toEqual(["loans.request", "purchasing.request"]);
  });

  test("every role permission is in the catalogue", () => {
    for (const role of Object.values(BUILT_IN_ROLES)) for (const p of role.permissions) expect(PERMISSION_SCOPE[p]).toBeDefined();
  });

  test("a site grant never widens to another site", () => {
    const g = [grant("technician", "A")];
    expect(can(g, "inventory.edit", "A")).toBe(true);
    expect(can(g, "inventory.edit", "B")).toBe(false);
    expect(labsFor(g, "inventory.view")).toEqual(["A"]);
  });

  test("an all-sites grant covers every site", () => {
    const g = [grant("technician", null)];
    expect(can(g, "inventory.edit", "B")).toBe(true);
    expect(labsFor(g, "inventory.view")).toBe("all");
  });

  test("two site grants list both sites once", () => {
    const g = [grant("technician", "A"), grant("approver", "B"), grant("approver", "A")];
    expect(labsFor(g, "inventory.view")).toEqual(["A", "B"]);
    expect(labsFor(g, "loans.handout")).toEqual(["A"]);
  });

  test("workspace keys need an all-sites grant", () => {
    expect(can([grant("administrator", "A")], "accounts.manage", null)).toBe(false);
    expect(can([grant("administrator", null)], "accounts.manage", null)).toBe(true);
  });

  test("no grants means no access", () => {
    expect(can([], "inventory.view", "A")).toBe(false);
    expect(labsFor([], "inventory.view")).toEqual([]);
  });

  test("standalone excludes only account and session administration", () => {
    expect([...STANDALONE_EXCLUDED].sort()).toEqual(["access.grant", "accounts.manage", "sessions.administer"]);
  });
});
