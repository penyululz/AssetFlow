import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { ADMIN, apiAs, createLab, createStaff, expectNoSidewaysScroll, mutate, signIn, unique } from "./helpers";

test("the menu reads as numbered steps (set up, add items, keep them working, move, records); the Maintenance page lists an item with an open issue", async ({ page, playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const lab = await createLab(admin);
  const tech = await createStaff(playwright.request, baseURL!, admin, "technician", [lab.id]);
  const broken = unique("Broken Scope");
  const fine = unique("Fine Scope");
  const made = await mutate<{ item: { id: string } }>(admin, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name: broken });
  await mutate(admin, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name: fine });
  const reference = await (await admin.get("/api/reference?field=issue_types")).json();
  const power = reference.options.find((option: { seedKey: string }) => option.seedKey === "issue_types.power_issue");
  await mutate(admin, "issue.create", { itemId: made.item.id, summary: "Does not power on", issueTypeIds: [power.id], affectedQuantity: 1 });
  await admin.dispose();
  await signIn(page, tech.login, tech.password);

  // The group headings are decorative (hidden from screen readers), and on a phone the sidebar itself is folded away,
  // so the menu is read from the page's markup rather than from what is visible.
  const headings = page.locator('nav[aria-label="Main"] .nav-heading');
  // Background work is not in the menu; its page still opens from where work is started.
  await expect(page.locator('nav[aria-label="Main"] a[href="/jobs"]')).toHaveCount(0);
  await expect(headings).toHaveText([/^1\s*Set up where things are$/, /^2\s*Add your items$/, /^3\s*Keep them working$/, /^4\s*Move and lend$/, /^5\s*Records$/]);

  await expect(page.locator('nav[aria-label="Main"] a[href="/maintenance"]')).toHaveText(/Needs maintenance/);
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

  await page.getByRole("link", { name: "Open in Inventory" }).click();
  await expect(page.getByLabel("Needs maintenance only")).toBeChecked();
  await expect(page.getByTestId("inventory").locator("tbody tr", { hasText: broken })).toHaveCount(1);
  await expect(page.getByTestId("inventory").locator("tbody tr", { hasText: fine })).toHaveCount(0);
});

test("an administrator unticks Licences in Settings and it leaves the menu; ticking it brings it back", async ({ page }) => {
  await signIn(page, ADMIN.login, ADMIN.password);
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
