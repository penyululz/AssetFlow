import { expect, test } from "@playwright/test";
import { ADMIN, expectNoSidewaysScroll, fillRequired } from "./helpers";

/**
 * §21.1 and usability task 1: a brand-new system. The administrator sets a
 * password, then goes Home → Add item → create lab → save item, with no shared
 * names, weekly report or Settings visit first.
 */
test("first run: set up, create the first lab from Add item, save the first item", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/setup$/);
  await page.getByLabel("Organisation or campus").fill("Test Campus");
  await page.getByLabel("Your name").fill(ADMIN.name);
  await page.getByLabel("Administrator login").fill(ADMIN.login);
  await page.getByLabel("Password", { exact: true }).fill(ADMIN.password);
  await page.getByLabel("Password again").fill(ADMIN.password);
  await page.getByRole("button", { name: "Create administrator" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Welcome, Aisyah" })).toBeVisible();

  let clicks = 0;
  const started = Date.now();
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  clicks++;
  await expect(page.getByRole("heading", { name: "Create your first site" })).toBeVisible();
  await page.getByLabel("Site name").fill("Electronics Lab");
  await page.getByRole("button", { name: "Create site and continue" }).click();
  clicks++;

  const name = page.getByLabel("Item name");
  await expect(name).toBeFocused();
  await name.fill("Projector");
  await fillRequired(page);
  await page.getByRole("button", { name: "Save item", exact: true }).click();
  clicks++;

  const note = page.getByTestId("saved-note");
  await expect(note).toContainText("Saved Projector");
  await expect(note.locator(".tag")).toHaveText("L1-E-001");
  const seconds = (Date.now() - started) / 1000;
  expect(clicks).toBeLessThanOrEqual(6);
  expect(seconds).toBeLessThan(45);
  console.log(`usability task 1: ${clicks} clicks, ${seconds.toFixed(1)} s (scripted, not a person)`);

  await note.getByRole("link", { name: "View in list" }).click();
  await expect(page).toHaveURL(/\/inventory/);
  await expect(page.getByTestId("inventory").locator("tbody tr", { hasText: "Projector" })).toContainText("L1-E-001");
  await expectNoSidewaysScroll(page);
});
