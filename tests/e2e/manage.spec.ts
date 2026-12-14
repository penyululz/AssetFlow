import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiAs, createLab, createPlace, createStaff, DESKTOP, expectNoSidewaysScroll, fillRequired, mutate, ownerPool, signIn, unique } from "./helpers";

const owner = ownerPool();
test.afterAll(async () => owner.end());

type Item = { item: { id: string; tag: string; version: number } };

async function setup(playwright: { request: Parameters<typeof apiAs>[0] }, baseURL: string) {
  const admin = await apiAs(playwright.request, baseURL, ADMIN.login, ADMIN.password);
  const lab = await createLab(admin);
  const tech = await createStaff(playwright.request, baseURL, admin, "technician", [lab.id]);
  return { admin, lab, tech };
}
const row = (page: Page, text: string) => page.getByTestId("inventory").locator("tbody tr", { hasText: text });

test("Undo after adding removes the item and keeps its tag reserved", async ({ page, playwright, baseURL }) => {
  const { lab, tech } = await setup(playwright, baseURL!);
  await signIn(page, tech.login, tech.password);
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  const name = unique("Undo Me");
  await page.getByLabel("Item name").fill(name);
  await fillRequired(page);
  await page.getByRole("button", { name: "Save item", exact: true }).click();
  await expect(page.getByTestId("saved-note")).toContainText(`${lab.code}-E-001`);

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByTestId("undone-note")).toContainText("will not be reused");
  await expect(page.getByTestId("recent-list")).toHaveCount(0);
  const stored = await owner.query("select archived_at from items where tag = $1", [`${lab.code}-E-001`]);
  expect(stored.rows[0].archived_at).not.toBeNull();

  await page.getByRole("button", { name: "Add another item" }).click();
  await page.getByLabel("Item name").fill(name);
  await fillRequired(page);
  await page.getByRole("button", { name: "Save item", exact: true }).click();
  await expect(page.getByTestId("saved-note")).toContainText(`${lab.code}-E-002`);
});

test("Save & add another keeps shared details, clears identifiers and counts; a repeated serial is flagged before saving", async ({ page, playwright, baseURL }) => {
  const { lab, tech } = await setup(playwright, baseURL!);
  await signIn(page, tech.login, tech.password);
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  const name = unique("Lab PC");
  const serial = unique("SN").replace(" ", "-");
  await page.getByLabel("Item name").fill(name);
  await fillRequired(page, "Room 1", DESKTOP);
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
  await page.getByRole("button", { name: "Save item", exact: true }).click();
  await expect(page.getByTestId("saved-note")).toContainText(`${lab.code}-PC-002`);
  await expect(page.getByText("2 added this session")).toBeVisible();
});

test("editing an item saves, and a stale edit is shown side by side instead of overwriting", async ({ page, playwright, baseURL }) => {
  const { admin, lab, tech } = await setup(playwright, baseURL!);
  const name = unique("Projector");
  const created = await mutate<Item>(admin, "item.create", { labId: lab.id, kind: "equipment", name, tracking: "individual", location: "Room A" });
  await signIn(page, tech.login, tech.password);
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
  await mutate(admin, "item.update", { id: created.item.id, expectedVersion: created.item.version + 1, name, location: "Store", model: "Epson EB-X51" });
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
  await admin.dispose();
});

test("archive is undone from the toast; archived items can be shown and restored; filters live in the URL", async ({ page, playwright, baseURL }) => {
  const { admin, lab, tech } = await setup(playwright, baseURL!);
  const keep = unique("Keeper");
  const gone = unique("Goner");
  await mutate(admin, "item.create", { labId: lab.id, kind: "tool", name: keep, tracking: "individual" });
  await mutate(admin, "item.create", { labId: lab.id, kind: "equipment", name: gone, tracking: "individual" });
  await admin.dispose();
  await signIn(page, tech.login, tech.password);
  await page.goto("/inventory");

  await row(page, gone).getByRole("button", { name: /^Archive/ }).click();
  await expect(row(page, gone)).toHaveCount(0);
  await page.getByTestId("toast").getByRole("button", { name: "Undo" }).click();
  await expect(row(page, gone)).toHaveCount(1);

  await row(page, gone).getByRole("button", { name: /^Archive/ }).click();
  await expect(row(page, gone)).toHaveCount(0);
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
  const { admin, lab, tech } = await setup(playwright, baseURL!);
  const name = unique("Switch");
  const created = await mutate<Item>(admin, "item.create", { labId: lab.id, kind: "equipment", name, tracking: "individual", ipAddress: "10.5.5.5", coreRole: "Network switch" });
  await admin.dispose();
  await signIn(page, tech.login, tech.password);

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
  await expect(page.getByRole("tabpanel", { name: "History" })).toContainText(`Added${ADMIN.name}`);
  await expectNoSidewaysScroll(page);
});

test("an administrator creates, edits and archives a lab, and manages a staff account", async ({ page, playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const tech = await createStaff(playwright.request, baseURL!, admin, "technician");
  await admin.dispose();
  await signIn(page, ADMIN.login, ADMIN.password);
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

  await page.goto("/users");
  const person = page.getByTestId("users").locator("> li", { hasText: tech.name });
  await person.getByRole("button", { name: /^Edit/ }).click();
  await person.getByLabel(/Can sign in/).uncheck();
  await person.getByRole("button", { name: "Save account" }).click();
  await expect(person.getByTestId("deactivated")).toBeVisible();
  const blocked = await playwright.request.newContext({ baseURL });
  expect((await blocked.post("/api/auth/sign-in", { data: { login: tech.login, password: tech.password } })).status()).toBe(401);
  await blocked.dispose();

  await person.getByRole("button", { name: /^Edit/ }).click();
  await person.getByLabel(/Can sign in/).check();
  await person.getByRole("button", { name: "Save account" }).click();
  await expect(person.getByTestId("deactivated")).toHaveCount(0);
  await person.getByRole("button", { name: /^Reset password/ }).click();
  await person.getByLabel(/New temporary password/).fill("fresh temporary pass");
  await person.getByRole("button", { name: "Reset password", exact: true }).click();
  await expect(person).toContainText("temporary password not changed yet");
});

test("accessibility: Labs, Users, the item page and the Edit panel have no WCAG 2.2 AA violations that axe can detect", async ({ page, playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const lab = await createLab(admin);
  const created = await mutate<Item>(admin, "item.create", { labId: lab.id, kind: "equipment", name: unique("Axe PC"), tracking: "individual", specs: { ram: "16 GB" } });
  await admin.dispose();
  await signIn(page, ADMIN.login, ADMIN.password);
  const scan = async (label: string) => {
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations.map((v) => `${label}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.html ?? ""}`)).toEqual([]);
  };
  await page.goto("/labs");
  await expect(page.getByTestId("labs")).toBeVisible();
  await scan("labs");
  await expectNoSidewaysScroll(page);
  await page.goto("/users");
  await expect(page.getByTestId("users")).toBeVisible();
  await scan("users");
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
  const { admin, lab, tech } = await setup(playwright, baseURL!);
  const place = await createPlace(admin, lab.id, "Lab bench");
  const name = unique("Imported Scope");
  const created = await mutate<Item>(admin, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name });
  await signIn(page, tech.login, tech.password);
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
