import { readFileSync } from "node:fs";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { api, createLab, mutate, ownerPool, unique } from "./helpers";

const noViolations = async (page: Page, where: string) => {
  const found = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(found.violations.map((one) => `${where}: ${one.id} ${one.nodes.map((node) => node.target).join(" ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${where} scrolls sideways`).toBeLessThanOrEqual(0);
};

/** Sends a list in a layout of its own and stops where its columns are matched. */
async function sendList(page: Page, name: string, text: string) {
  await page.goto("/import");
  await page.getByLabel("Excel workbook (.xlsx) or .csv file").setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(text) });
  await page.getByRole("button", { name: "Read the file" }).click();
  await expect(page.getByTestId("import-match")).toBeVisible({ timeout: 30_000 });
}

test("a list in its own layout goes in with a new site, can be downloaded again, and can be undone from Background work (accessibility checked on the way)", async ({ page }) => {
  const site = unique("Makerspace");
  const drill = unique("Cordless drill");
  const tag = unique("T").replace(" ", "-");
  await sendList(page, "tools.csv", `Workshop tools,,,,,\r\nEquipment,Asset ID,Kept in,Assigned to,Price,Colour\r\n${drill},${tag},Bay 1,Aisha Rahman,RM 389.00,Blue\r\n${drill} stand,,Bay 1,,,\r\n,${tag}-X,,,,\r\n`);
  // "Kept in" is not a heading AssetFlow knows: it is offered for the notes, and the person says what it is.
  const kept = page.getByLabel("Kept in goes to");
  await expect(kept).toHaveValue("keep");
  await kept.selectOption({ label: "Room or storage" });
  await expect(page.getByLabel("Equipment goes to")).toHaveValue("name");
  await noViolations(page, "matching");

  await page.getByLabel("Site", { exact: true }).selectOption({ label: "Add a new site" });
  await page.getByRole("button", { name: "Check the list" }).click();
  await expect(page.getByTestId("import-match").getByRole("alert")).toHaveText("Name the new site.");
  await page.getByLabel("Name of the new site").fill(site);
  await page.getByLabel("What the list holds").selectOption({ label: "Tools" });
  await page.getByRole("button", { name: "Check the list" }).click();

  const review = page.getByTestId("import-review");
  await expect(review).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("review-skipped")).toHaveText(`Row 5, ${tag}-X: It has no item name.`);
  await expect(page.getByTestId("review-sites")).toHaveText(site);
  await expect(page.getByTestId("review-places")).toHaveText(`${site}: Bay 1`);
  await expect(page.getByTestId("review-sample")).toContainText("MYR 389.00");
  await noViolations(page, "review");
  await review.getByRole("button", { name: "Import 2 records" }).click();

  const result = page.getByTestId("import-result");
  await expect(result.locator("dl")).toContainText("Records added2", { timeout: 30_000 });
  await noViolations(page, "result");
  await result.getByRole("link", { name: "See them in Assets" }).click();
  await expect(page.getByText(drill, { exact: true }).first()).toBeVisible();

  // The new site is offered at once, and the download holds what the filters show.
  await page.goto(`/inventory?q=${encodeURIComponent(drill)}`);
  await expect(page.getByTestId("result-count")).toHaveText("2 assets");
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByTestId("download-list").getByRole("link", { name: "CSV" }).click()]);
  expect(file.suggestedFilename()).toMatch(/^AssetFlow assets \d{4}-\d{2}-\d{2}\.csv$/);
  const lines = readFileSync(await file.path(), "utf8").trimEnd().split("\r\n");
  expect(lines).toHaveLength(3);
  expect(lines.find((line) => line.includes(tag))).toContain(`"${site}","Bay 1"`);

  // Later, from another page: the import is opened again and taken back.
  await page.goto("/jobs");
  await page.getByTestId("job").filter({ hasText: "Importing a list: tools.csv" }).first().getByRole("link", { name: "Open the import" }).click();
  await page.getByRole("button", { name: "Undo this import" }).click();
  await expect(page.getByTestId("import-undo")).toContainText("deleted for good");
  await page.getByRole("button", { name: "Delete the imported records" }).click();
  await expect(page.getByTestId("import-undone")).toContainText("2 records were deleted. Sites, rooms and people that the import added are still here.", { timeout: 30_000 });
  await noViolations(page, "undone");
  await page.goto(`/inventory?q=${encodeURIComponent(drill)}`);
  await expect(page.getByText("No assets match these filters.")).toBeVisible();
});

test("a choice changed at the review is checked again before anything is imported", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local, unique("Review Lab"));
  await local.dispose();
  const word = unique("Zzgadget");
  await sendList(page, "gadgets.csv", `Item,Category\r\nThing one,${word}\r\nThing two,${word}\r\n`);
  await page.getByLabel("Site", { exact: true }).selectOption(lab.id);
  await page.getByRole("button", { name: "Check the list" }).click();
  await page.getByLabel(`${word} (2 rows)`).selectOption({ label: "Laptop" });
  await expect(page.getByRole("button", { name: /^Import/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(page.getByRole("button", { name: "Import 2 records" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("review-sample")).toContainText("Laptop");
  // Going back keeps what was said about the columns.
  await page.getByRole("button", { name: "Back to the columns" }).click();
  await expect(page.getByLabel("Site", { exact: true })).toHaveValue(lab.id);
});

test("the link to loans past their return date shows only those, and the filter can be taken off", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local, unique("Loan Lab"));
  const names = [unique("Late camera"), unique("Timely camera")];
  for (const name of names) {
    const { item } = await mutate<{ item: { id: string } }>(local, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name });
    await mutate(local, "checkout.create", { itemId: item.id, quantity: 1, recipientKind: "person", recipientName: "Visitor", dueDate: "2035-01-01", conditionReason: "Seen working" });
    if (name === names[0]) {
      const pool = ownerPool();
      await pool.query("update checkouts set due_date = current_date - 5 where item_id = $1", [item.id]);
      await pool.end();
    }
  }
  await local.dispose();
  await page.goto("/checkouts?overdue=1");
  const list = page.getByTestId("checkouts");
  await expect(list).toContainText(names[0]!);
  await expect(list).not.toContainText(names[1]!);
  await noViolations(page, "overdue loans");
  await page.getByLabel("Only loans past their return date").uncheck();
  await expect(list).toContainText(names[1]!);
});
