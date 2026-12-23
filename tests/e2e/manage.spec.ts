import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { api, createLab, createPlace, DESKTOP, expectNoSidewaysScroll, fillRequired, mutate, ownerPool, unique } from "./helpers";

const owner = ownerPool();
test.afterAll(async () => owner.end());

type Item = { item: { id: string; tag: string; version: number } };

async function setup(playwright: { request: Parameters<typeof api>[0] }, baseURL: string) {
  const local = await api(playwright.request, baseURL);
  const lab = await createLab(local);
  return { local, lab };
}
const row = (page: Page, text: string) => page.getByTestId("inventory").locator("tbody tr", { hasText: text });

test("Undo after adding removes the item and keeps its tag reserved", async ({ page, playwright, baseURL }) => {
  const { lab } = await setup(playwright, baseURL!);
  await page.goto("/");
  await page.getByRole("button", { name: "Add asset", exact: true }).click();
  // The form remembers the last kind used, and other tests share this workspace.
  await page.getByRole("radio", { name: /Equipment/ }).check();
  const name = unique("Undo Me");
  await page.getByLabel("Item name").fill(name);
  await fillRequired(page, "Room 1", undefined, lab.id);
  await page.getByRole("button", { name: "Save asset", exact: true }).click();
  await expect(page.getByTestId("saved-note")).toContainText(`${lab.code}-E-001`);

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByTestId("undone-note")).toContainText("will not be reused");
  // Recently added lists every site's items; only this one must be gone from it.
  await expect(page.getByTestId("recent-list").getByText(name)).toHaveCount(0);
  const stored = await owner.query("select archived_at from items where tag = $1", [`${lab.code}-E-001`]);
  expect(stored.rows[0].archived_at).not.toBeNull();

  await page.getByRole("button", { name: "Add another item" }).click();
  await page.getByLabel("Item name").fill(name);
  await fillRequired(page, "Room 1", undefined, lab.id);
  await page.getByRole("button", { name: "Save asset", exact: true }).click();
  await expect(page.getByTestId("saved-note")).toContainText(`${lab.code}-E-002`);
});

test("Save & add another keeps shared details, clears identifiers and counts; a repeated serial is flagged before saving", async ({ page, playwright, baseURL }) => {
  const { lab } = await setup(playwright, baseURL!);
  await page.goto("/");
  await page.getByRole("button", { name: "Add asset", exact: true }).click();
  // The form remembers the last kind used, and other tests share this workspace.
  await page.getByRole("radio", { name: /Equipment/ }).check();
  const name = unique("Lab PC");
  const serial = unique("SN").replace(" ", "-");
  await page.getByLabel("Item name").fill(name);
  await fillRequired(page, "Room 1", DESKTOP, lab.id);
  await page.getByText("Optional details").click();
  await expect(page.getByLabel("Processor")).toBeVisible(); // a "PC" gets its specification fields without asking
  await page.getByLabel("Model").fill("OptiPlex 7010");
  await page.getByLabel("Serial number").fill(serial);
  await page.getByLabel("IP address").fill("10.20.30.40");
  await page.getByLabel("Item name").press("Control+Enter");

  await expect(page.getByTestId("saved-note")).toContainText(`${lab.code}-PC-001`);
  await expect(page.getByLabel("Item name")).toHaveValue(name);
  await expect(page.getByLabel("Model")).toHaveValue("OptiPlex 7010");
  await expect(page.getByLabel("Serial number")).toHaveValue("");
  await expect(page.getByLabel("IP address")).toHaveValue("");
  await expect(page.getByLabel("Tag", { exact: true })).toBeFocused();

  await page.getByLabel("Serial number").fill(serial.toLowerCase());
  await expect(page.getByRole("status").filter({ hasText: `Already used by ${name}` })).toBeVisible();
  await page.getByLabel("Serial number").fill(`${serial}-B`);
  await expect(page.getByRole("status").filter({ hasText: `Already used by ${name}` })).toHaveCount(0);
  await page.getByRole("button", { name: "Save asset", exact: true }).click();
  await expect(page.getByTestId("saved-note")).toContainText(`${lab.code}-PC-002`);
  await expect(page.getByText("2 added this session")).toBeVisible();
});

test("an already-used lookup that answers after the save does not mark the empty form", async ({ page, playwright, baseURL }) => {
  const { lab } = await setup(playwright, baseURL!);
  // The lookup is held back until the asset it asks about has been saved.
  let answer = () => {};
  const saved = new Promise<void>((resolve) => { answer = resolve; });
  await page.route("**/api/duplicates?**", async (route) => { await saved; await route.continue(); });
  await page.goto("/");
  await page.getByRole("button", { name: "Add asset", exact: true }).click();
  await page.getByRole("radio", { name: /Equipment/ }).check();
  await page.getByLabel("Item name").fill(unique("Slow PC"));
  await fillRequired(page, "Room 1", DESKTOP, lab.id);
  await page.getByText("Optional details").click();
  const asked = page.waitForRequest(/\/api\/duplicates\?/);
  await page.getByLabel("Serial number").fill(unique("SN").replace(" ", "-"));
  await asked;
  await page.getByLabel("Item name").press("Control+Enter");
  await expect(page.getByTestId("saved-note")).toContainText(`${lab.code}-PC-001`);
  await expect(page.getByLabel("Serial number")).toHaveValue("");

  const late = page.waitForResponse(/\/api\/duplicates\?/);
  answer();
  expect(((await (await late).json()) as { duplicates: unknown[] }).duplicates).toHaveLength(1); // it does find the asset just saved
  await page.waitForTimeout(500); // time for the page to show a wrong hint
  await expect(page.getByText(/Already used by/)).toHaveCount(0);
});

test("editing an item saves, and a stale edit is shown side by side instead of overwriting", async ({ page, playwright, baseURL }) => {
  const { local, lab } = await setup(playwright, baseURL!);
  const name = unique("Projector");
  const created = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "equipment", name, tracking: "individual", location: "Room A" });
  await page.goto("/inventory");

  await row(page, name).getByRole("button", { name: /^Edit/ }).click();
  const panel = page.getByRole("dialog", { name: "Edit item" });
  await expect(panel.getByLabel("Spot (optional)")).toHaveValue("Room A");
  await expect(panel.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await panel.getByLabel("Model").fill("Epson EB-X51");
  await expect(panel.getByTestId("save-state")).toHaveText("Unsaved changes");
  await panel.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("toast")).toContainText(`Saved changes to ${name}`);
  await expect(row(page, name)).toContainText("Epson EB-X51");

  // Someone else changes the item while this person has the form open.
  await row(page, name).getByRole("button", { name: /^Edit/ }).click();
  await expect(panel.getByLabel("Model")).toHaveValue("Epson EB-X51");
  await panel.getByLabel("Spot (optional)").fill("Room B");
  await mutate(local, "item.update", { id: created.item.id, expectedVersion: created.item.version + 1, name, location: "Store", model: "Epson EB-X51" });
  await panel.getByRole("button", { name: "Save changes" }).click();

  const conflict = page.getByRole("dialog", { name: "Someone else changed this item" });
  await expect(conflict).toBeVisible();
  await expect(conflict.getByRole("row", { name: /Spot/ })).toContainText("Store");
  await expect(conflict.getByRole("row", { name: /Spot/ })).toContainText("Room B");
  expect((await owner.query("select location from items where id = $1", [created.item.id])).rows[0].location).toBe("Store");

  await conflict.getByRole("button", { name: "Keep my edits and review" }).click();
  await expect(panel.getByLabel("Spot (optional)")).toHaveValue("Room B");
  await panel.getByRole("button", { name: "Save changes" }).click();
  await expect(row(page, name)).toContainText("Room B");
  expect((await owner.query("select location from items where id = $1", [created.item.id])).rows[0].location).toBe("Room B");
  await local.dispose();
});

test("archive is undone from the toast; archived items can be shown and restored; filters live in the URL", async ({ page, playwright, baseURL }) => {
  const { local, lab } = await setup(playwright, baseURL!);
  const keep = unique("Keeper");
  const gone = unique("Goner");
  await mutate(local, "item.create", { labId: lab.id, kind: "tool", name: keep, tracking: "individual" });
  await mutate(local, "item.create", { labId: lab.id, kind: "equipment", name: gone, tracking: "individual" });
  await local.dispose();
  await page.goto("/inventory");

  await row(page, gone).getByRole("button", { name: /^Archive/ }).click();
  await expect(row(page, gone)).toHaveCount(0);
  await page.getByTestId("toast").getByRole("button", { name: "Undo" }).click();
  await expect(row(page, gone)).toHaveCount(1);

  await row(page, gone).getByRole("button", { name: /^Archive/ }).click();
  await expect(row(page, gone)).toHaveCount(0);
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByLabel("Show archived").check();
  await expect(page).toHaveURL(/archived=1/);
  await expect(row(page, gone)).toContainText("Archived");
  await row(page, gone).getByRole("button", { name: /^Restore/ }).click();
  await expect(row(page, gone)).not.toContainText("Archived");

  await page.getByLabel("Category").selectOption("tool");
  await expect(page).toHaveURL(/kind=tool/);
  await expect(row(page, keep)).toHaveCount(1);
  await expect(row(page, gone)).toHaveCount(0);
  await page.reload();
  await expect(page.getByLabel("Category")).toHaveValue("tool");
  await expect(row(page, keep)).toHaveCount(1);
});

test("the item page shows details and history, and the command palette finds an item by tag", async ({ page, playwright, baseURL }) => {
  const { local, lab } = await setup(playwright, baseURL!);
  const name = unique("Switch");
  const created = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "equipment", name, tracking: "individual", ipAddress: "10.5.5.5", coreRole: "Network switch" });
  await local.dispose();
  await page.goto("/");

  // The shortcut is handled by the page's script, so wait until it is running before pressing the keys.
  await page.waitForFunction(() => (window as unknown as { __lr3Ready?: boolean }).__lr3Ready === true);
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Find or jump" });
  await expect(palette).toBeVisible();
  await palette.getByRole("combobox").fill(created.item.tag);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/inventory\?q=/);
  await row(page, name).getByRole("link", { name }).click();

  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByText("10.5.5.5")).toBeVisible();
  await expect(page.getByText("Network switch")).toBeVisible();
  await page.getByRole("tab", { name: /History/ }).click();
  await expect(page.getByRole("tabpanel", { name: "History" })).toContainText("AddedLocal workspace");
  await expectNoSidewaysScroll(page);
});

test("a site is created, edited and archived, and archiving can be undone", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  await local.dispose();
  await page.goto("/labs");

  const labName = unique("Physics Lab");
  await page.getByRole("button", { name: "Add site" }).click();
  await page.getByLabel("Site name").fill(labName);
  await page.getByRole("button", { name: "Create site" }).click();
  const card = page.getByTestId("labs").locator("li", { hasText: labName });
  await expect(card).toBeVisible();

  await card.getByRole("button", { name: /^Edit/ }).click();
  const code = `P${Date.now() % 100000}`;
  await card.getByLabel("Code").fill(code);
  await card.getByLabel("Seats").fill("30");
  await card.getByRole("button", { name: "Save changes" }).click();
  await expect(card).toContainText(code);
  await expect(card).toContainText("30 seats");

  await card.getByRole("button", { name: /^Archive/ }).click();
  await expect(card).toContainText("Archived");
  await page.getByTestId("toast").getByRole("button", { name: "Undo" }).click();
  await expect(card).not.toContainText("Archived");
});

test("accessibility: Labs, the item page and the Edit panel have no WCAG 2.2 AA violations that axe can detect", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const created = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "equipment", name: unique("Axe PC"), tracking: "individual", specs: { ram: "16 GB" } });
  await local.dispose();
  const scan = async (label: string) => {
    // A dialog fades in. Its colours are only right once it has settled.
    await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== "running"));
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations.map((v) => `${label}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.html ?? ""}`)).toEqual([]);
  };
  await page.goto("/labs");
  await expect(page.getByTestId("labs")).toBeVisible();
  await scan("labs");
  await expectNoSidewaysScroll(page);
  await page.goto(`/inventory/${created.item.id}`);
  await expect(page.getByRole("heading", { level: 2, name: "Details" })).toBeVisible();
  await scan("item page");
  await page.getByRole("tab", { name: /History/ }).click();
  await scan("item history");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Edit item" }).getByLabel("Item name")).toBeVisible();
  await scan("edit panel");
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog", { name: "Find or jump" })).toBeVisible();
  await scan("command palette");
});

test("Edit item: an item with no place or type still saves, and choosing a place in Edit records it", async ({ page, playwright, baseURL }) => {
  const { local, lab } = await setup(playwright, baseURL!);
  const place = await createPlace(local, lab.id, "Lab bench");
  const name = unique("Imported Scope");
  const created = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name });
  await page.goto(`/inventory/${created.item.id}`);

  const panel = page.getByRole("dialog", { name: "Edit item" });
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(panel.getByRole("combobox", { name: "Place", exact: true })).toHaveValue("");
  await expect(panel.getByText("Not recorded yet.", { exact: true })).toBeVisible();
  await panel.getByLabel("Model").fill("TBS1052C");
  await panel.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("toast")).toContainText(`Saved changes to ${name}`);
  await expect(panel).toHaveCount(0);

  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await panel.getByRole("combobox", { name: "Place", exact: true }).selectOption({ label: "Lab bench" });
  await expect(panel.getByLabel("Spot (optional)")).toBeVisible();
  await panel.getByLabel("Spot (optional)").fill("Row B");
  await panel.getByRole("button", { name: "Save changes" }).click();
  await expect(panel).toHaveCount(0);
  const stored = (await owner.query("select place_id, location, model from items where id = $1", [created.item.id])).rows[0];
  expect(stored).toEqual({ place_id: place.id, location: "Row B", model: "TBS1052C" });
});
