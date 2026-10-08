import path from "node:path";
import { expect, test } from "@playwright/test";
import { ADMIN, apiAs, createLab, createStaff, mutate, signIn } from "./helpers";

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
  await shot("add-item");
  await page.getByRole("button", { name: "Save item", exact: true }).click();
  await expect(page.getByTestId("saved-note")).toBeVisible();
  await shot("saved");
  await page.getByRole("link", { name: "View in list" }).click();
  await expect(page.getByTestId("inventory")).toBeVisible();
  await shot("inventory");
});
