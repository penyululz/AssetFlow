import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { fridayOnOrAfter, todayIn } from "../../lib/domain/weeks";
import { api, createLab, mutate, unique } from "./helpers";

type Item = { item: { id: string; tag: string } };

test("units are handed out in parts, and returns free the units again", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const kits = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "equipment", name: unique("Robot kit"), tracking: "group", quantity: 6 });
  await local.dispose();

  await page.goto(`/inventory/${kits.item.id}?tab=custody`);
  await expect(page.getByTestId("custody-summary")).toContainText("All 6 units are at the site.");

  // Four go to a class.
  await page.getByRole("button", { name: "Hand out" }).click();
  const form = page.getByTestId("handout-form");
  await form.getByLabel(/^How many/).fill("4");
  await expect(form.getByRole("radio", { name: "A person" })).toBeChecked();
  await form.getByRole("button", { name: "Hand out" }).click();
  await expect(form.getByRole("alert")).toContainText("Enter the person's name.");
  await form.getByLabel("Their name, and a way to contact them").fill("Class 4B, Mr Lim");
  await form.getByRole("button", { name: "Hand out" }).click();
  await expect(page.getByTestId("custody-summary")).toContainText("4 of 6 units checked out; 2 free.");

  // Two go to a named teacher, with nothing to confirm.
  await page.getByRole("button", { name: "Hand out" }).click();
  await form.getByLabel(/^How many/).fill("2");
  await form.getByLabel("Their name, and a way to contact them").fill("Ms Tan, Science");
  await expect(form.getByLabel("Ask them to confirm they have received it")).toHaveCount(0);
  await form.getByRole("button", { name: "Hand out" }).click();
  await expect(page.getByTestId("custody-summary")).toContainText("6 of 6 units checked out; 0 free.");
  await expect(page.getByRole("button", { name: "Hand out" })).toBeDisabled();
  await expect(page.getByTestId("item-availability")).toContainText("In Use");
  const list = page.getByTestId("checkouts").locator("> li");
  await expect(list.filter({ hasText: "Ms Tan" })).not.toContainText("Waiting for them to confirm receipt");

  // Part of the first handover comes back.
  const classRow = list.filter({ hasText: "Class 4B" });
  await classRow.getByRole("button", { name: /^Record return/ }).click();
  await classRow.getByLabel(/^How many came back/).fill("3");
  await classRow.getByRole("button", { name: "Record return" }).click();
  await expect(classRow).toContainText("1 of 4 out");
  await expect(page.getByTestId("custody-summary")).toContainText("3 of 6 units checked out; 3 free.");

  // Nothing waits for anyone to confirm.
  await page.goto("/checkouts");
  await expect(page.getByTestId("awaiting-me")).toHaveCount(0);
});

test("a broken item cannot be handed out and a partly working one needs a reason", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const pc = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "equipment", name: unique("Loan PC"), tracking: "individual" });
  const week = await mutate<{ inspection: { id: string } }>(local, "inspection.open", { labId: lab.id, weekEnding: fridayOnOrAfter(todayIn()) });
  await mutate(local, "inspection.observe", { expectedRevision: 0, inspectionId: week.inspection.id, itemId: pc.item.id, groups: [{ quantity: 1, presence: "present", condition: "not_working", note: "No power" }] });

  // Found not working: the form says why and will not save.
  await page.goto(`/inventory/${pc.item.id}?tab=custody`);
  await expect(page.getByTestId("item-availability")).toContainText("Not working in the weekly check on");
  await expect(page.getByTestId("item-availability")).not.toContainText("From the weekly check");
  await expect(page.getByTestId("item-condition")).toContainText(/^Condition: not working \(the weekly check, \d{1,2} [A-Z][a-z]{2} \d{4}\)\.$/);
  await page.getByRole("button", { name: "Hand out" }).click();
  const form = page.getByTestId("handout-form");
  await expect(form.getByRole("alert")).toContainText("found not working in the weekly check");
  await expect(form.getByRole("button", { name: "Hand out" })).toBeDisabled();
  await expect(form.getByLabel("Why is it going out in this condition?")).toHaveCount(0);
  await form.getByRole("button", { name: "Cancel" }).click();

  // Found needing repair: it can go out, but only with a reason.
  await mutate(local, "inspection.observe", { expectedRevision: 1, inspectionId: week.inspection.id, itemId: pc.item.id, groups: [{ quantity: 1, presence: "present", condition: "needs_repair", note: "Loose key" }] });
  await local.dispose();
  await page.goto(`/inventory/${pc.item.id}?tab=custody`);
  await page.getByRole("button", { name: "Hand out" }).click();
  await form.getByLabel("Their name, and a way to contact them").fill("Ms Tan, Science");
  const reason = form.getByLabel("Why is it going out in this condition?");
  await expect(reason).toBeVisible();
  await expect(form.getByRole("button", { name: "Hand out" })).toBeEnabled();
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(results.violations.map((v) => `${v.id} (${v.nodes.length}) ${v.nodes[0]?.html ?? ""}`)).toEqual([]);
  await reason.fill("Only the space bar sticks; fine for a typing lesson.");
  await form.getByRole("button", { name: "Hand out" }).click();
  await expect(page.getByTestId("checkouts").locator("> li").first()).toContainText("Handed out in this condition because: Only the space bar sticks; fine for a typing lesson.");
});
