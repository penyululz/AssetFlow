import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { api, createLab, DESKTOP, expectNoSidewaysScroll, fillRequired, ownerPool, unique } from "./helpers";

const owner = ownerPool();
test.afterAll(async () => owner.end());

const itemCount = async (name: string) =>
  Number((await owner.query("select count(*) n from items i join item_names n on n.id = i.name_id where n.name = $1", [name])).rows[0].n);

test("§0 success test: an item is added from Home and then found in Inventory with its tag", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);

  await page.goto("/");
  await page.getByRole("button", { name: "Add asset", exact: true }).click();
  const name = unique("Projector");
  await page.getByLabel("Item name").fill(name);
  await fillRequired(page, "Room 1", undefined, lab.id);
  const save = page.getByRole("button", { name: "Save asset", exact: true });
  await expect(save).toBeInViewport({ ratio: 1 });
  await save.click();

  const note = page.getByTestId("saved-note");
  await expect(note).toContainText(`Saved ${name}`);
  const tag = await note.locator(".tag").innerText();
  expect(tag).toBe(`${lab.code}-E-001`);

  await note.getByRole("link", { name: "View in list" }).click();
  await expect(page).toHaveURL(/\/inventory/);
  await expect(page.getByTestId("inventory").locator("tbody tr", { hasText: name })).toContainText(tag);
  expect(await itemCount(name)).toBe(1);
  await expectNoSidewaysScroll(page);

  // and it is still there after a full reload: it came from the database, not from page memory
  await page.goto("/inventory");
  await expect(page.getByTestId("inventory").locator("tbody tr", { hasText: name })).toContainText(tag);
});

test("a supply is saved with an opening quantity and unit, and a group with its count", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);

  await page.goto("/inventory");
  await page.getByRole("button", { name: "Add asset", exact: true }).click();
  await page.getByRole("radio", { name: /Supply/ }).check();
  const supply = unique("Gloves");
  await page.getByLabel("Item name").fill(supply);
  await fillRequired(page, "Room 1", undefined, lab.id);
  await page.getByLabel("Opening quantity").fill("12");
  await page.getByLabel("Stock unit").selectOption("boxes");
  await page.getByRole("button", { name: "Save & add another" }).click();
  await expect(page.getByTestId("saved-note")).toContainText(`${lab.code}-S-001`);

  await page.getByRole("radio", { name: /Tool/ }).check();
  const tool = unique("Screwdriver");
  await page.getByLabel("Item name").fill(tool);
  await page.getByRole("radio", { name: "Grouped quantity" }).check();
  await page.getByLabel("How many").fill("10");
  await page.getByRole("button", { name: "Save asset", exact: true }).click();
  await expect(page.getByTestId("saved-note")).toContainText(`${lab.code}-T-001`);

  const list = page.getByTestId("inventory");
  await expect(list.locator("tbody tr", { hasText: supply })).toContainText("12 boxes");
  await expect(list.locator("tbody tr", { hasText: tool })).toContainText("10 in group");
});

test("a wrong IP address is explained beside the field and nothing typed is lost", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  await page.goto("/");

  await page.getByRole("button", { name: "Add asset", exact: true }).click();
  const name = unique("Desktop PC");
  await page.getByLabel("Item name").fill(name);
  await fillRequired(page, "Room 1", DESKTOP, lab.id);
  await page.getByText("Optional details").click();
  await page.getByLabel("IP address").fill("10.0.0.999");
  await page.getByLabel("AnyDesk ID").fill("123 456 789");
  await page.getByRole("button", { name: "Save asset", exact: true }).click();

  const ip = page.getByLabel("IP address");
  await expect(ip).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByTestId("error-summary")).toContainText("IP address must be IPv4 or IPv6.");
  await expect(page.getByLabel("Item name")).toHaveValue(name);
  await expect(page.getByLabel("AnyDesk ID")).toHaveValue("123 456 789");
  expect(await itemCount(name)).toBe(0);

  await page.getByTestId("error-summary").getByRole("link", { name: "IP address must be IPv4 or IPv6." }).click();
  await expect(ip).toBeFocused();
  await ip.fill("10.0.0.99");
  await page.getByRole("button", { name: "Save asset", exact: true }).click();
  await expect(page.getByTestId("saved-note")).toContainText(`Saved ${name}`);
  expect(await itemCount(name)).toBe(1);
});

test("closing the panel keeps the draft, and reopening restores it", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  await page.goto("/");

  await page.getByRole("button", { name: "Add asset", exact: true }).click();
  await page.getByLabel("Item name").fill("Half typed");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("status").filter({ hasText: "Draft kept" })).toBeVisible();
  await page.getByRole("button", { name: "Reopen" }).click();
  await expect(page.getByLabel("Item name")).toHaveValue("Half typed");
});

test("accessibility: Home, Inventory and the Add item panel have no WCAG 2.2 AA violations that axe can detect", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  await local.dispose();
  await page.goto("/");
  const scan = async (label: string) => {
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations.map((v) => `${label}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.html ?? ""}`)).toEqual([]);
  };
  await scan("home");
  await page.getByRole("button", { name: "Add asset", exact: true }).click();
  await page.getByText("Optional details").click();
  await scan("add item panel");
  await page.keyboard.press("Escape");
  await page.goto("/inventory");
  await expect(page.getByTestId("inventory")).toBeVisible();
  await scan("inventory");
  await expectNoSidewaysScroll(page);
});

test("Save item with nothing filled saves nothing and lists what is missing", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  await page.goto("/");
  const before = Number((await owner.query("select count(*) n from items where lab_id = $1", [lab.id])).rows[0].n);

  await page.getByRole("button", { name: "Add asset", exact: true }).click();
  // The workspace has several sites, so the site is chosen first: this test is about the other required fields.
  await page.getByRole("dialog", { name: "Add asset" }).getByRole("combobox", { name: "Site", exact: true }).selectOption(lab.id);
  await page.getByRole("button", { name: "Save asset", exact: true }).click();
  const summary = page.getByTestId("error-summary");
  await expect(summary).toContainText("Fill in Item name, Product type and Place to save this item.");
  await expect(summary.getByRole("link", { name: "Choose a place." })).toBeVisible();
  await expect(page.getByLabel("Item name")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("combobox", { name: "Product type", exact: true })).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("combobox", { name: "Place", exact: true })).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("combobox", { name: "Place", exact: true })).toHaveAttribute("aria-required", "true");
  expect(Number((await owner.query("select count(*) n from items where lab_id = $1", [lab.id])).rows[0].n)).toBe(before);
});

test("a site with no places: Add a place inside the form, then save; Save & add another keeps type and place; the item page shows the place", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  await page.goto("/");

  await page.getByRole("button", { name: "Add asset", exact: true }).click();
  const first = unique("Projector");
  await page.getByLabel("Item name").fill(first);
  await fillRequired(page, "Bench room", undefined, lab.id);
  const type = await page.getByRole("combobox", { name: "Product type", exact: true }).inputValue();
  const place = await page.getByRole("combobox", { name: "Place", exact: true }).inputValue();
  await page.getByRole("button", { name: "Save & add another" }).click();
  await expect(page.getByTestId("saved-note")).toContainText(`Saved ${first}`);
  await expect(page.getByRole("combobox", { name: "Product type", exact: true })).toHaveValue(type);
  await expect(page.getByRole("combobox", { name: "Place", exact: true })).toHaveValue(place);

  const row = (await owner.query("select i.id, p.name from items i join item_names n on n.id = i.name_id join places p on p.id = i.place_id where n.name = $1", [first])).rows[0];
  expect(row.name).toBe("Bench room");
  await page.keyboard.press("Escape");
  await page.goto(`/inventory/${row.id}`);
  await expect(page.getByTestId("place-control").getByLabel("Place at the site")).toHaveValue(place);
});

test("an item with no fixed place: Anywhere in the site saves, and Inventory and the item page say so", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  await local.dispose();
  await page.goto("/");

  await page.getByRole("button", { name: "Add asset", exact: true }).click();
  const name = unique("Extension Reel");
  await page.getByLabel("Item name").fill(name);
  await fillRequired(page, "Room 1", undefined, lab.id);
  // fillRequired added a place; this item instead has none fixed.
  await page.getByRole("combobox", { name: "Place", exact: true }).selectOption({ label: "Anywhere in the site (no fixed place)" });
  await expect(page.getByText("It has no fixed place; it is somewhere in the site.")).toBeVisible();
  await page.getByRole("button", { name: "Save asset", exact: true }).click();
  await expect(page.getByTestId("saved-note")).toContainText(`Saved ${name}`);

  const row = (await owner.query("select i.id, i.place_id, i.whole_site from items i join item_names n on n.id = i.name_id where n.name = $1", [name])).rows[0];
  expect(row).toMatchObject({ place_id: null, whole_site: true });
  await page.keyboard.press("Escape");
  await page.goto(`/inventory?q=${encodeURIComponent(name)}`);
  await expect(page.getByTestId("inventory").locator("tbody tr", { hasText: name })).toContainText("Anywhere in the site");
  await page.goto(`/inventory/${row.id}`);
  await expect(page.getByTestId("place-control").getByLabel("Place at the site")).toHaveValue("site");
});
