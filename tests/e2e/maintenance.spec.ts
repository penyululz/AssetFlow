import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { api, createLab, expectNoSidewaysScroll, mutate, unique } from "./helpers";

test("the workspace and resources menu opens maintenance and the Maintenance page lists an item with an open issue", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const broken = unique("Broken Scope");
  const fine = unique("Fine Scope");
  const made = await mutate<{ item: { id: string } }>(local, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name: broken });
  await mutate(local, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name: fine });
  const reference = await (await local.get("/api/reference?field=issue_types")).json();
  const power = reference.options.find((option: { seedKey: string }) => option.seedKey === "issue_types.power_issue");
  await mutate(local, "issue.create", { itemId: made.item.id, summary: "Does not power on", issueTypeIds: [power.id], affectedQuantity: 1 });
  await local.dispose();
  await page.goto("/");

  const headings = page.locator('nav[aria-label="Main"] .af-group');
  // Background work is not in the menu; its page still opens from where work is started.
  await expect(page.locator('nav[aria-label="Main"] a[href="/jobs"]')).toHaveCount(0);
  await expect(headings).toHaveText(["Workspace","Resources"]);
  await expect(page.locator('nav[aria-label="Main"] a[href="/maintenance"]')).toHaveText("Maintenance");
  await page.goto("/maintenance");
  await expect(page.getByRole("heading", { level: 1, name: "Maintenance" })).toBeVisible();
  const list = page.getByTestId("maintenance-items");
  await expect(list).toContainText(broken);
  await expect(list).toContainText("Open issue or work order");
  await expect(list).not.toContainText(fine);
  await expect(page.getByRole("link", { name: "Issues and work orders" }).last()).toBeVisible();

  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(results.violations.map((v) => `${v.id} (${v.nodes.length}) ${v.nodes[0]?.html ?? ""}`)).toEqual([]);
  await expectNoSidewaysScroll(page);

  await page.getByRole("link", { name: "Open in Assets" }).click();
  await expect(page.getByLabel("Needs maintenance only")).toBeChecked();
  await expect(page.getByTestId("inventory").locator("tbody tr", { hasText: broken })).toHaveCount(1);
  await expect(page.getByTestId("inventory").locator("tbody tr", { hasText: fine })).toHaveCount(0);
});

test("Licences is unticked in Settings and it leaves the menu; ticking it brings it back", async ({ page }) => {
  await page.goto("/");
  // Read from the markup: on a phone the sidebar is folded away.
  const licences = page.locator('nav[aria-label="Main"] a[href="/licences"]');
  await expect(licences).toHaveCount(1);
  await page.goto("/settings");
  const form = page.getByTestId("settings-form");
  await form.getByRole("checkbox", { name: /^Licences/ }).uncheck();
  await form.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByTestId("toast")).toContainText("Settings saved.");
  await expect(licences).toHaveCount(0);
  await page.goto("/licences"); // the page itself still opens
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  await page.goto("/settings");
  await form.getByRole("checkbox", { name: /^Licences/ }).check();
  await form.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByTestId("toast")).toContainText("Settings saved.");
  await expect(licences).toHaveCount(1);
});
