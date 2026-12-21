import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { api, expectNoSidewaysScroll, mutate, unique } from "./helpers";

const entry = (page: Page, name: string) => page.locator("li", { has: page.getByText(name, { exact: true }) });

test("adds, edits and makes a person inactive", async ({ page }) => {
  const name = unique("Aminah Rahman");
  await page.goto("/people");
  await page.getByRole("button", { name: "Add a person" }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Position").fill("Technician");
  await page.getByLabel("Department").fill("ICT");
  await page.getByRole("button", { name: "Add person", exact: true }).click();
  await expect(entry(page, name)).toContainText("Technician");
  await expect(entry(page, name)).toContainText("0 items in their charge");

  await page.getByRole("button", { name: `Edit ${name}` }).click();
  await page.getByLabel("Position").fill("Senior technician");
  await page.getByRole("button", { name: "Save person", exact: true }).click();
  await expect(entry(page, name)).toContainText("Senior technician");

  await page.getByRole("button", { name: `Edit ${name}` }).click();
  await page.getByRole("button", { name: "Make inactive" }).click();
  await expect(page.getByText(name, { exact: true })).toHaveCount(0);

  await page.getByLabel("Show inactive people").check();
  await expect(entry(page, name)).toContainText("Inactive");
  await expect(page.getByRole("button", { name: `Delete ${name}` })).toBeVisible();
});

test("a same-name person shows the warning and is saved", async ({ page }) => {
  const name = unique("Rosli Dupe");
  await page.goto("/people");
  for (const position of ["First", "Second"]) {
    await page.getByRole("button", { name: "Add a person" }).click();
    await page.getByLabel("Name", { exact: true }).fill(name);
    await page.getByLabel("Position").fill(position);
    await page.getByRole("button", { name: "Add person", exact: true }).click();
    await expect(page.getByText(position, { exact: false }).first()).toBeVisible();
  }
  await expect(page.getByRole("status").filter({ hasText: "There is already an active person named" })).toBeVisible();
  await expect(page.getByText(name, { exact: true })).toHaveCount(2);
});

test("the item count links to Inventory filtered by that person", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const name = unique("Linked Person");
  const { person } = await mutate<{ person: { id: string } }>(local, "person.create", { name });
  await local.dispose();
  await page.goto("/people");
  const link = entry(page, name).getByRole("link", { name: /item/ });
  await expect(link).toHaveAttribute("href", `/inventory?person=${person.id}`);
});

test("a person never in charge can be deleted from the page", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const name = unique("Never Assigned");
  const { person } = await mutate<{ person: { id: string; version: number } }>(local, "person.create", { name });
  await mutate(local, "person.activate", { id: person.id, expectedVersion: person.version, active: false });
  await local.dispose();
  await page.goto("/people");
  await page.getByLabel("Show inactive people").check();
  await page.getByRole("button", { name: `Delete ${name}` }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^Delete/ }).click();
  await expect(page.getByText(name, { exact: true })).toHaveCount(0);
});

test("makes an inactive person active again, and Delete goes away", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const name = unique("Returning Person");
  const { person } = await mutate<{ person: { id: string; version: number } }>(local, "person.create", { name });
  await mutate(local, "person.activate", { id: person.id, expectedVersion: person.version, active: false });
  await local.dispose();
  await page.goto("/people");
  await page.getByLabel("Show inactive people").check();
  await expect(page.getByRole("button", { name: `Delete ${name}` })).toBeVisible();
  await page.getByRole("button", { name: `Edit ${name}` }).click();
  await page.getByRole("button", { name: "Make active" }).click();
  await expect(entry(page, name)).not.toContainText("Inactive");
  await expect(page.getByRole("button", { name: `Delete ${name}` })).toHaveCount(0);
});

test("the People in charge page has no accessibility violations", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  await mutate(local, "person.create", { name: unique("Axe Person"), position: "Clerk" });
  await local.dispose();
  await page.goto("/people");
  await expect(page.getByRole("heading", { name: "People in charge" })).toBeVisible();
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(results.violations.map((v) => `${v.id} (${v.nodes.length}) ${v.nodes[0]?.html ?? ""}`)).toEqual([]);
  await expectNoSidewaysScroll(page);
});
