import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { api, createLab, createPlace, DESKTOP, fillRequired, mutate, ownerPool, unique } from "./helpers";

const owner = ownerPool();
test.afterAll(async () => owner.end());

type Item = { item: { id: string; tag: string; version: number } };
const row = (page: Page, text: string) => page.getByTestId("inventory").locator("tbody tr", { hasText: text });

test("stock: the balance after use is shown before saving, an overdraw is blocked, and the movement is recorded once", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const name = unique("Gloves");
  const created = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "supply", name, quantity: 12, stockUnit: "boxes" });
  await local.dispose();
  await page.goto("/inventory");

  await row(page, name).getByRole("button", { name: /^Use stock/ }).click();
  const panel = page.getByRole("dialog", { name: "Stock" });
  await panel.getByLabel(/^Quantity/).fill("5");
  await expect(panel.getByTestId("balance-preview")).toHaveText("Balance 12 → 7 boxes after use");

  await panel.getByLabel(/^Quantity/).fill("13");
  await expect(panel.getByTestId("balance-preview")).toContainText("Only 12 boxes are in stock. You cannot use 13.");
  await expect(panel.getByRole("button", { name: "Use", exact: true })).toBeDisabled();

  await panel.getByLabel(/^Quantity/).fill("5");
  await panel.getByLabel(/Note/).fill("Week 41 practicals");
  await panel.getByRole("button", { name: "Use", exact: true }).click();
  await expect(page.getByTestId("toast")).toContainText("balance is now 7 boxes");
  await expect(row(page, name)).toContainText("7 boxes");

  await row(page, name).getByRole("button", { name: /^Receive stock/ }).click();
  await panel.getByLabel(/^Quantity/).fill("20");
  await expect(panel.getByTestId("balance-preview")).toHaveText("Balance 7 → 27 boxes after receiving");
  await panel.getByRole("button", { name: "Receive", exact: true }).click();
  await expect(row(page, name)).toContainText("27 boxes");

  const ledger = await owner.query("select kind, delta, balance_after from stock_movements where item_id = $1 order by created_at", [created.item.id]);
  expect(ledger.rows).toEqual([
    { kind: "opening", delta: 12, balance_after: 12 },
    { kind: "use", delta: -5, balance_after: 7 },
    { kind: "receive", delta: 20, balance_after: 27 },
  ]);

  await row(page, name).getByRole("link", { name }).click();
  await page.getByRole("tab", { name: "Stock movements" }).click();
  const movements = page.getByTestId("movements");
  await expect(movements.locator("tbody tr")).toHaveCount(3);
  await expect(movements.locator("tbody tr").first()).toContainText("Received");
  await expect(movements).toContainText("Week 41 practicals");
});

test("add multiple assets: paste from Excel fills the grid, a bad row rejects everything, then all are saved together", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const taken = `TAKEN-${Date.now() % 100000}`;
  await mutate(local, "item.create", { labId: lab.id, kind: "tool", name: unique("Existing"), tracking: "individual", tag: taken });
  await local.dispose();
  await page.goto("/inventory");

  await page.getByRole("button", { name: "Add multiple assets" }).click();
  const panel = page.getByRole("dialog", { name: "Add multiple assets" });
  const name = unique("Workstation");
  await panel.getByLabel("Item name").fill(name);
  await panel.getByLabel("Model (optional)").fill("OptiPlex 7010");
  await fillRequired(panel, "Room 1", DESKTOP, lab.id);
  await panel.getByLabel("How many").fill("3");
  await panel.getByRole("button", { name: "Next: tags and serials" }).click();
  await expect(panel.getByTestId("batch-grid").locator("tbody tr")).toHaveCount(3);

  // Paste three rows of "serial <tab> IP" copied from a spreadsheet into the first Serial cell.
  await panel.getByLabel("Serial number, row 1").focus();
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData("text", "SN-A1\t10.0.0.11\nSN-A2\t10.0.0.12\nSN-A3\t10.0.0.999\n");
    document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(panel.getByLabel("Serial number, row 3")).toHaveValue("SN-A3");
  await expect(panel.getByLabel("IP address, row 2")).toHaveValue("10.0.0.12");
  await panel.getByLabel("Tag, row 2").fill(taken.toLowerCase());

  await panel.getByRole("button", { name: "Save 3 assets" }).click();
  const errors = panel.getByTestId("batch-errors");
  await expect(errors).toContainText("2 rows need attention. Nothing was saved.");
  await expect(errors).toContainText("Row 3: IP address must be IPv4 or IPv6.");
  await expect(errors).toContainText(`Row 2: Tag ${taken.toLowerCase()} is already used`);
  expect(Number((await owner.query("select count(*) n from items i join item_names n on n.id = i.name_id where n.name = $1", [name])).rows[0].n)).toBe(0);

  await errors.getByRole("link", { name: /Row 3/ }).click();
  await expect(panel.getByLabel("IP address, row 3")).toBeFocused();
  await panel.getByLabel("IP address, row 3").fill("10.0.0.13");
  await panel.getByLabel("Tag, row 2").fill("");
  await panel.getByRole("button", { name: "Save 3 assets" }).click();

  await expect(page.getByTestId("toast")).toContainText(`Saved 3 × ${name}, tags ${lab.code}-PC-001 to ${lab.code}-PC-003`);
  await expect(row(page, name)).toHaveCount(3);
  const saved = await owner.query("select i.tag, i.serial, i.model from items i join item_names n on n.id = i.name_id where n.name = $1 order by i.tag", [name]);
  expect(saved.rows.map((r) => [r.tag, r.serial, r.model])).toEqual([
    [`${lab.code}-PC-001`, "SN-A1", "OptiPlex 7010"],
    [`${lab.code}-PC-002`, "SN-A2", "OptiPlex 7010"],
    [`${lab.code}-PC-003`, "SN-A3", "OptiPlex 7010"],
  ]);
});

test("transfer: an item moves to another lab and keeps its tag", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const from = await createLab(local);
  const to = await createLab(local);
  const name = unique("Oscilloscope");
  const created = await mutate<Item>(local, "item.create", { labId: from.id, kind: "equipment", name, tracking: "individual" });
  await local.dispose();
  await page.goto("/inventory");

  await row(page, name).getByRole("button", { name: /^Transfer/ }).click();
  const dialog = page.getByRole("dialog", { name: "Move to another site" });
  await dialog.getByLabel("Move to").selectOption(to.id);
  await dialog.getByLabel("Reason (optional)").fill("Needed for Year 2");
  await dialog.getByRole("button", { name: "Move item" }).click();
  await expect(page.getByTestId("toast")).toContainText(`Moved ${name} ${created.item.tag} to ${to.name}`);
  await expect(row(page, name)).toContainText(to.name);
  await expect(row(page, name)).toContainText(created.item.tag);
  expect((await owner.query("select lab_id from items where id = $1", [created.item.id])).rows[0].lab_id).toBe(to.id);
});

test("accessibility: the Stock panel, Add multiple grid and Transfer dialog have no WCAG 2.2 AA violations that axe can detect", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  await createLab(local);
  const supply = unique("Axe Paper");
  await mutate(local, "item.create", { labId: lab.id, kind: "supply", name: supply, quantity: 4, stockUnit: "reams" });
  await local.dispose();
  const scan = async (label: string) => {
    // A dialog fades in. Its colours count once it is fully there.
    await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations.map((v) => `${label}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.html ?? ""}`)).toEqual([]);
  };
  await page.goto(`/inventory?lab=${lab.id}`);
  await row(page, supply).getByRole("button", { name: /^Use stock/ }).click();
  await expect(page.getByTestId("balance-preview")).toBeVisible();
  await scan("stock panel");
  await page.keyboard.press("Escape");
  await row(page, supply).getByRole("button", { name: /^Transfer/ }).click();
  await expect(page.getByRole("dialog", { name: "Move to another site" })).toBeVisible();
  await scan("transfer dialog");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Add multiple assets" }).click();
  const panel = page.getByRole("dialog", { name: "Add multiple assets" });
  await panel.getByLabel("Site").selectOption(lab.id);
  await panel.getByLabel("Item name").fill("Axe Monitor");
  await fillRequired(panel);
  await scan("add multiple, step 1");
  await panel.getByRole("button", { name: "Next: tags and serials" }).click();
  await expect(panel.getByTestId("batch-grid")).toBeVisible();
  await scan("add multiple, step 2");
});

test("Add multiple: Next without Product type and Place lists what is missing; with them every unit gets the place", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const place = await createPlace(local, lab.id, "Store cupboard");
  await local.dispose();
  await page.goto("/inventory");

  await page.getByRole("button", { name: "Add multiple assets" }).click();
  const panel = page.getByRole("dialog", { name: "Add multiple assets" });
  const name = unique("Soldering Iron");
  // The workspace has several sites, so the site is chosen first: this test is about the type and place.
  await panel.getByLabel("Site").selectOption(lab.id);
  await panel.getByLabel("Item name").fill(name);
  await panel.getByRole("button", { name: "Next: tags and serials" }).click();
  await expect(panel.getByTestId("batch-required")).toContainText("Fill in Product type and Place to save this item.");
  await expect(panel.getByTestId("batch-grid")).toHaveCount(0);

  await fillRequired(panel);
  await panel.getByLabel("How many").fill("2");
  await panel.getByRole("button", { name: "Next: tags and serials" }).click();
  await panel.getByRole("button", { name: "Save 2 assets" }).click();
  await expect(page.getByTestId("toast")).toContainText(`Saved 2 × ${name}`);
  const saved = await owner.query("select i.place_id, i.product_type_id is not null typed from items i join item_names n on n.id = i.name_id where n.name = $1", [name]);
  expect(saved.rows).toEqual([
    { place_id: place.id, typed: true },
    { place_id: place.id, typed: true },
  ]);
});

test("the Stock page says where each supply is kept", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const cupboard = await createPlace(local, lab.id, "Store cupboard");
  const placed = unique("Gloves"), loose = unique("Tape");
  await mutate(local, "item.create", { labId: lab.id, kind: "supply", name: placed, quantity: 6, stockUnit: "boxes", placeId: cupboard.id });
  await mutate(local, "item.create", { labId: lab.id, kind: "supply", name: loose, quantity: 4, stockUnit: "rolls" });
  await local.dispose();
  await page.goto(`/inventory?view=stock&lab=${lab.id}`);

  await expect(page.getByRole("link", { name: placed })).toContainText("Store cupboard · 6 boxes");
  await expect(page.getByRole("link", { name: loose })).toContainText("Location not recorded · 4 rolls");
});
