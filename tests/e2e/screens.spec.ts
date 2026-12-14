import path from "node:path";
import { expect, test } from "@playwright/test";
import { ADMIN, apiAs, createLab, createStaff, fillRequired, mutate, signIn } from "./helpers";

const out = path.resolve(import.meta.dirname, "../../test-results/screens");

/** Saves pictures of the main screens for visual review. It asserts only that they render. */
test("screens render for review", async ({ page, playwright, baseURL }, info) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const lab = await createLab(admin, `Electronics ${info.project.name} ${Date.now() % 10000}`);
  const tech = await createStaff(playwright.request, baseURL!, admin, "technician", [lab.id]);
  for (const [kind, name, extra] of [
    ["equipment", "Projector", { tracking: "individual", model: "Epson EB-X51", location: "Ceiling mount" }],
    ["equipment", "Desktop PC", { tracking: "individual", model: "Dell OptiPlex 7010", location: "Row A" }],
    ["tool", "Multimeter", { tracking: "group", quantity: 10 }],
    ["supply", "Nitrile gloves", { quantity: 12, stockUnit: "boxes" }],
  ] as const) {
    await mutate(admin, "item.create", { labId: lab.id, kind, name, ...extra });
  }
  await admin.dispose();

  const shot = (name: string) => page.screenshot({ path: path.join(out, `${info.project.name}-${name}.png`) });
  await signIn(page, tech.login, tech.password);
  await shot("home");
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  await page.getByLabel("Item name").fill("Document camera");
  await fillRequired(page);
  await shot("add-item");
  await page.getByRole("button", { name: "Save item", exact: true }).click();
  await expect(page.getByTestId("saved-note")).toBeVisible();
  await shot("saved");
  await page.getByRole("link", { name: "View in list" }).click();
  await expect(page.getByTestId("inventory")).toBeVisible();
  await shot("inventory");
});

test("transfer and weekly inspection screens render for review", async ({ page, playwright, baseURL }, info) => {
  const { fridayOnOrAfter, todayIn } = await import("../../lib/domain/weeks");
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const from = await createLab(admin, `Electronics Lab ${Date.now() % 10000}`);
  const to = await createLab(admin, `Networking Lab ${Date.now() % 10000}`);
  const make = (payload: Record<string, unknown>) => mutate<{ item: { id: string } }>(admin, "item.create", { labId: from.id, ...payload });
  const gloves = await make({ kind: "supply", name: "Nitrile gloves", quantity: 20, stockUnit: "boxes" });
  const pc = await make({ kind: "equipment", name: "Instructor PC", tracking: "individual" });
  const drivers = await make({ kind: "tool", name: "Screwdriver set", tracking: "group", quantity: 10 });
  const stations = await make({ kind: "equipment", name: "Student workstation", tracking: "group", quantity: 25 });
  const sent = await mutate<{ transfer: { id: string; version: number; lines: { id: string; name: string }[] } }>(admin, "transfer.dispatch", {
    fromLabId: from.id, toLabId: to.id, note: "Term 2 set-up",
    lines: [{ itemId: gloves.item.id, quantity: 8 }, { itemId: pc.item.id }, { itemId: drivers.item.id, quantity: 4 }],
  });
  const glovesLine = sent.transfer.lines.find((line) => line.name === "Nitrile gloves")!;
  const part = await mutate<{ transfer: { id: string; version: number } }>(admin, "transfer.receive", { id: sent.transfer.id, expectedVersion: sent.transfer.version, lines: [{ lineId: glovesLine.id, quantity: 5 }] });
  await mutate(admin, "transfer.close", { id: part.transfer.id, expectedVersion: part.transfer.version, note: "3 boxes, the PC and the screwdrivers did not arrive" });
  const friday = fridayOnOrAfter(todayIn());
  const week = await mutate<{ inspection: { id: string } }>(admin, "inspection.open", { labId: from.id, weekEnding: friday });
  await mutate(admin, "inspection.observe", { expectedRevision: 0,
    inspectionId: week.inspection.id, itemId: stations.item.id,
    groups: [
      { quantity: 19, presence: "present", condition: "working" },
      { quantity: 2, presence: "present", condition: "not_working", note: "No power" },
      { quantity: 3, presence: "present", condition: "not_working", note: "No display" },
      { quantity: 1, presence: "present", condition: "needs_repair", note: "CMOS battery" },
    ],
  });
  await admin.dispose();

  const shot = (name: string) => page.screenshot({ path: path.join(out, `${info.project.name}-${name}.png`), fullPage: true });
  await signIn(page, ADMIN.login, ADMIN.password);
  await page.goto("/transfers");
  await expect(page.getByTestId("transfers")).toBeVisible();
  await shot("transfers");
  await page.getByTestId("transfers").locator("> li").first().getByRole("button", { name: /^Record what happened/ }).click();
  await shot("transfer-resolve");
  await page.goto(`/labs/${from.id}/week/${friday}`);
  await expect(page.getByTestId("inspect-list")).toBeVisible();
  await page.getByTestId("inspect-list").locator("> li").filter({ hasText: "Screwdriver set" }).getByRole("button", { name: /^Record/ }).click();
  await shot("week");
});
