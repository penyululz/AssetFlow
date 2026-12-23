import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { api, createLab, createPlace, mutate, unique } from "./helpers";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

test("scan box opens an item", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const made = await mutate<{ item: { id: string; tag: string; version: number } }>(local, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name: unique("Scan PC") });
  const newTag = unique("NEW-TAG").replace(/ /g, "-");
  const oldTag = made.item.tag;
  await mutate(local, "item.update", { id: made.item.id, expectedVersion: made.item.version, name: "Scan PC", tag: newTag });
  const other = await mutate<{ item: { id: string; tag: string } }>(local, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name: unique("Scan Other") });
  await local.dispose();

  await page.goto("/inventory?scan=1");
  const box = page.getByLabel("Scan or type a tag");
  await expect(box).toBeVisible();

  // An unknown code: the message shows, and the text stays and is selected.
  await box.fill("NOPE-123");
  await box.press("Enter");
  await expect(page.getByText("No item has the tag or asset number NOPE-123.")).toBeVisible();
  await expect(box).toHaveValue("NOPE-123");
  expect(await box.evaluate((input: HTMLInputElement) => input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0))).toBe("NOPE-123");
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  expect(results.violations).toEqual([]);

  // A current tag opens the item, typed the way a scanner types it.
  await box.fill(` ${other.item.tag.toLowerCase()} `);
  await box.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/inventory/${other.item.id}$`));

  // A former tag opens the current item with the notice.
  await page.goto("/inventory?scan=1");
  await page.getByLabel("Scan or type a tag").fill(oldTag);
  await page.getByLabel("Scan or type a tag").press("Enter");
  await expect(page).toHaveURL(new RegExp(`/inventory/${made.item.id}\\?scanned=`));
  await expect(page.getByTestId("former-tag-note")).toHaveText(`${oldTag} is a former tag of ${newTag}.`);
  const itemResults = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  expect(itemResults.violations).toEqual([]);
});

test("print labels", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const one = await mutate<{ item: { id: string; tag: string } }>(local, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name: unique("Label PC") });
  const two = await mutate<{ item: { id: string; tag: string } }>(local, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name: unique("Label PC") });
  const room = await mutate<{ place: { id: string; path: string } }>(local, "place.create", { labId: lab.id, name: unique("Room") });
  const shelf = await mutate<{ place: { id: string } }>(local, "place.create", { labId: lab.id, name: unique("Shelf"), parentId: room.place.id });
  await mutate(local, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name: unique("Shelf PC"), placeId: shelf.place.id });
  await local.dispose();

  // A room whose items are all on its shelves still offers labels, and counts them.
  await page.goto("/places");
  await page.getByRole("button", { name: `Print labels for items here: ${room.place.path}`, exact: true }).click();
  await expect(page.getByTestId("print-labels").getByText("1 label", { exact: true })).toBeVisible();

  await page.goto(`/inventory?lab=${lab.id}`);
  await page.getByRole("checkbox", { name: new RegExp(`Select .*${one.item.tag}`) }).check();
  await page.getByRole("checkbox", { name: new RegExp(`Select .*${two.item.tag}`) }).check();
  await page.getByRole("button", { name: "Print labels" }).click();
  const panel = page.getByTestId("print-labels");
  await expect(panel.getByText("2 labels")).toBeVisible();
  await expect(panel.getByLabel("Start at position (1 to 24)")).toHaveValue("1");
  await panel.getByLabel("Start at position (1 to 24)").fill("5");
  await page.evaluate(() => window.scrollTo(0, 0)); // the sticky header must not cover the page's own controls in the scan
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  expect(results.violations).toEqual([]);
  const request = page.waitForRequest((r) => r.url().includes("/api/labels") && r.method() === "POST");
  const download = page.waitForEvent("download");
  await panel.getByRole("button", { name: /Download labels/ }).click();
  expect((await request).postDataJSON()).toMatchObject({ start: 5 });
  expect((await download).suggestedFilename()).toMatch(/^labels-\d{4}-\d{2}-\d{2}\.pdf$/);

  // The item page prints its own label.
  await page.goto(`/inventory/${one.item.id}`);
  await page.getByRole("button", { name: "Print label" }).click();
  await expect(page.getByTestId("print-labels").getByText("1 label", { exact: true })).toBeVisible();
  const itemDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: /Download labels/ }).click();
  expect((await itemDownload).suggestedFilename()).toMatch(/^labels-/);
});

test("audit a room", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const roomA = await createPlace(local, lab.id, unique("Audit A"));
  const roomB = await createPlace(local, lab.id, unique("Audit B"));
  const roomC = await createPlace(local, lab.id, unique("Audit C"));
  const shelf = await mutate<{ place: { id: string } }>(local, "place.create", { labId: lab.id, name: unique("Shelf"), parentId: roomA.id });
  const item = async (name: string, placeId: string) =>
    (await mutate<{ item: { id: string; tag: string } }>(local, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name: unique(name), placeId })).item;
  const found = await item("Audit PC", roomA.id);
  const unfound = await item("Audit Shelf PC", shelf.place.id);
  const stray = await item("Audit Stray PC", roomB.id);
  const far = await item("Audit Far PC", roomC.id);
  await local.dispose();

  // Start an audit from the list.
  await page.goto("/audits");
  await page.getByRole("button", { name: "Start audit", exact: true }).first().click();
  const start = page.getByTestId("start-audit");
  await start.getByLabel("Site").selectOption(lab.id);
  await start.getByLabel("Note (optional)").fill("Year-end count");
  await page.evaluate(() => window.scrollTo(0, 0));
  const listResults = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  expect(listResults.violations).toEqual([]);
  await start.getByRole("button", { name: "Start audit" }).click();
  await expect(page).toHaveURL(/\/audits\/[0-9a-f-]+$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Audit of ${lab.name}`);
  await expect(page.getByTestId("audit-status")).toHaveText("Open");

  // Open a room and scan an expected tag: found, and the box is ready for the next scan.
  await page.getByRole("link", { name: roomA.path, exact: true }).click();
  await expect(page).toHaveURL(/\?room=/);
  const box = page.getByLabel("Scan or type a tag");
  await box.fill(found.tag);
  await box.press("Enter");
  const result = page.getByTestId("scan-result");
  await expect(result).toHaveText(`${found.tag}: Found`);
  await expect(box).toHaveValue("");
  await expect(box).toBeFocused();
  const recorded = page.getByTestId("recorded-lines");
  await expect(recorded.getByRole("row").filter({ hasText: found.tag })).toContainText("Found");

  // The same tag again is not recorded twice.
  await box.fill(found.tag);
  await box.press("Enter");
  await expect(result).toHaveText(`${found.tag}: Already recorded in ${roomA.path}.`);

  // Another room's item: in the wrong place, then moved here.
  await box.fill(stray.tag);
  await box.press("Enter");
  await expect(result).toContainText(`${stray.tag}: In the wrong place`);
  await recorded.getByRole("button", { name: `Move it here: ${stray.tag}` }).click();
  await expect(recorded.getByRole("row").filter({ hasText: stray.tag })).toContainText("Found (moved)");
  await page.evaluate(() => window.scrollTo(0, 0));
  const roomResults = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  expect(roomResults.violations).toEqual([]);

  // Done: the item not found shows as missing.
  await page.getByRole("button", { name: "Mark room done" }).click();
  await expect(page.getByTestId("expected-items").getByRole("row").filter({ hasText: unfound.tag })).toContainText("Missing");
  await expect(page.getByRole("button", { name: "Reopen room" })).toBeVisible();

  // Finish: the confirmation names the rooms not checked, then the summary shows the counts.
  await page.getByRole("button", { name: "Finish audit" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText(`2 rooms not checked: ${roomB.path}, ${roomC.path}. They will be shown as not checked.`);
  await expect(confirm.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
  await confirm.getByRole("button", { name: "Finish audit" }).click();
  await expect(page.getByTestId("audit-status")).toHaveText("Finished");
  const counts = page.getByTestId("summary-counts");
  const count = (label: string) => counts.locator("div").filter({ has: page.getByText(label, { exact: true }) }).locator("dd");
  await expect(count("Found")).toHaveText("1");
  await expect(count("Found (moved)")).toHaveText("1");
  await expect(count("Missing")).toHaveText("1");
  await expect(count("Rooms not checked")).toHaveText("2");
  const summary = page.getByTestId("audit-summary");
  await expect(summary.getByRole("row").filter({ hasText: unfound.tag })).toContainText("Missing");
  // A missing item links to its page, where it can be recorded as lost.
  await expect(summary.getByRole("row").filter({ hasText: unfound.tag }).getByRole("link")).toHaveAttribute("href", `/inventory/${unfound.id}`);
  await expect(summary.getByRole("row").filter({ hasText: far.tag })).toContainText("Not checked");
  await expect(page.getByRole("button", { name: "Print" })).toBeVisible();
  await expect(page.getByLabel("Scan or type a tag")).toHaveCount(0);
  const auditUrl = page.url();
  const auditRef = (await page.locator(".tag.large").first().textContent())!.trim();
  await page.evaluate(() => window.scrollTo(0, 0));
  const summaryResults = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  expect(summaryResults.violations).toEqual([]);

  // The list shows the note as the audit page does.
  await page.goto("/audits");
  await expect(page.locator(`li[data-ref="${auditRef}"]`)).toContainText("Note: Year-end count");

  // The item page shows when it was verified, linked to the audit; the one not found stays "Never verified".
  await page.goto(`/inventory/${found.id}`);
  const verified = page.getByTestId("last-verified");
  await expect(verified).toContainText(`(${auditRef})`);
  await expect(verified.getByRole("link")).toHaveAttribute("href", new RegExp(`/audits/${auditUrl.split("/audits/")[1]!.split("?")[0]}$`));
  await page.goto(`/inventory/${far.id}`);
  await expect(page.getByTestId("last-verified")).toHaveText("Never verified");

  // Inventory: the column is off until chosen, and the filter narrows the list to the items not verified.
  await page.goto(`/inventory?lab=${lab.id}`);
  await expect(page.getByRole("columnheader", { name: "Last verified" })).toBeHidden();
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByLabel("Not verified since").selectOption("never");
  await expect(page).toHaveURL(/verified=never/);
  await expect(page.getByRole("link", { name: /Audit Far PC/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Audit PC/ })).toHaveCount(0);
  await page.getByText("Columns", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Last verified" }).check();
  await expect(page.getByTestId("inventory").getByRole("row").filter({ hasText: far.tag }).locator("td[data-col=verified]")).toHaveText("Never verified");
  await page.getByLabel("Not verified since").selectOption("3m");
  await expect(page.getByRole("link", { name: /Audit Far PC/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Audit PC/ })).toHaveCount(0);
});

test("cancel an audit", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  await createPlace(local, lab.id, unique("Audit Room"));
  const started = await mutate<{ audit: { id: string; ref: string } }>(local, "audit.start", { labId: lab.id });
  await local.dispose();

  await page.goto(`/audits/${started.audit.id}`);
  await page.getByRole("button", { name: "Cancel audit" }).click();
  const confirm = page.getByRole("alertdialog");
  // A reason is required.
  await confirm.getByRole("button", { name: "Cancel audit" }).click();
  await expect(confirm.getByText("Say why the audit is being cancelled.")).toBeVisible();
  await expect(confirm.getByLabel("Reason")).toHaveAttribute("aria-invalid", "true");
  await confirm.getByLabel("Reason").fill("Started on the wrong site");
  await confirm.getByRole("button", { name: "Cancel audit" }).click();
  await expect(page.getByTestId("audit-status")).toHaveText("Cancelled");
  await expect(page.getByText("Cancelled: Started on the wrong site")).toBeVisible();
  await expect(page.getByRole("button", { name: "Finish audit" })).toHaveCount(0);

  await page.goto("/audits");
  await expect(page.locator(`li[data-ref="${started.audit.ref}"]`)).toContainText("Cancelled");
});

test("two quick scans are both recorded, and a group counted 0 shows as missing", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const room = await createPlace(local, lab.id, unique("Quick Room"));
  const item = async (name: string, extra: Record<string, unknown> = {}) =>
    (await mutate<{ item: { id: string; tag: string } }>(local, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name: unique(name), placeId: room.id, ...extra })).item;
  const first = await item("Quick PC");
  const second = await item("Quick Monitor");
  const chairs = await item("Quick Chair", { tracking: "group", quantity: 3 });
  const started = await mutate<{ audit: { id: string } }>(local, "audit.start", { labId: lab.id });
  await local.dispose();

  await page.goto(`/audits/${started.audit.id}?room=${room.id}`);
  const box = page.getByLabel("Scan or type a tag");
  const recorded = page.getByTestId("recorded-lines");
  await expect(recorded.getByText("Nothing recorded in this room yet.")).toBeVisible();

  // Each write is held back, so the second scan arrives while the first is still being saved.
  await page.route("**/api/mutate", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 700));
    await route.continue();
  });
  await box.fill(first.tag);
  await box.press("Enter");
  await expect(box).toHaveValue("");
  await box.fill(second.tag);
  await box.press("Enter");
  await expect(box).toHaveValue("");
  await expect(box).toBeFocused();
  // While scans wait, the audit cannot be finished or cancelled under them.
  await expect(page.getByRole("button", { name: "Finish audit" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Cancel audit" })).toBeDisabled();
  await expect(recorded.getByRole("row").filter({ hasText: first.tag })).toContainText("Found");
  await expect(recorded.getByRole("row").filter({ hasText: second.tag })).toContainText("Found");
  await expect(page.getByTestId("scan-result")).toHaveText(`${second.tag}: Found`);
  await expect(page.getByRole("button", { name: "Finish audit" })).toBeEnabled();
  await expect(recorded.getByRole("row").filter({ hasText: "Unexpected" })).toHaveCount(0);
  await expect(recorded.getByRole("row").filter({ hasText: `${first.tag}${second.tag}` })).toHaveCount(0);
  await page.unroute("**/api/mutate");

  // A group counted 0 is missing, on its expected row and on its line, and can still be counted again.
  await box.fill(chairs.tag);
  await box.press("Enter");
  await expect(page.getByTestId("scan-result")).toContainText(`${chairs.tag}: Found`);
  const expectedRow = page.getByTestId("expected-items").getByRole("row").filter({ hasText: chairs.tag });
  await expectedRow.getByLabel(/How many found, of 3/).fill("0");
  await expectedRow.getByRole("button", { name: "Save count" }).click();
  await expect(expectedRow).toContainText("Missing 3 of 3");
  await expect(expectedRow).not.toContainText("Found");
  const chairLine = recorded.getByRole("row").filter({ hasText: chairs.tag });
  await expect(chairLine).toContainText("Missing");
  await expect(chairLine).toContainText("Missing 3 of 3");
  await expect(expectedRow.getByRole("button", { name: "Save count" })).toBeVisible();
});
