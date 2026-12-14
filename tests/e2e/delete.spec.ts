import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { ADMIN, apiAs, createLab, mutate, signIn, unique } from "./helpers";

test("an administrator deletes an archived item, after a confirmation that says it cannot be undone", async ({ page, playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const lab = await createLab(admin);
  const name = unique("Mistaken Scope");
  const made = await mutate<{ item: { id: string; tag: string } }>(admin, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name });
  await mutate(admin, "item.archive", { id: made.item.id });
  await admin.dispose();
  await signIn(page, ADMIN.login, ADMIN.password);

  await page.goto(`/inventory?lab=${lab.id}&archived=1`);
  const row = page.getByRole("row").filter({ hasText: name });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: `Delete ${name} ${made.item.tag}` }).click();

  const dialog = page.getByRole("dialog", { name: `Delete ${made.item.tag} ${name}?` });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Nothing else is deleted with it.");
  await expect(dialog).toContainText("This cannot be undone.");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  // Scanned once the dialog has finished appearing, so its colours are not caught mid-fade.
  await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== "running"));
  const results = await new AxeBuilder({ page }).include("dialog").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(results.violations.map((v) => `${v.id} (${v.nodes.length}) ${v.nodes[0]?.html ?? ""}`)).toEqual([]);

  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText(`Deleted ${made.item.tag} ${name}.`)).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("row").filter({ hasText: name })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("row").filter({ hasText: name })).toHaveCount(0);
});
