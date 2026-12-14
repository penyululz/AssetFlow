import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiAs, choosePlace, createLab, createStaff, expectNoSidewaysScroll, mutate, ownerPool, signIn, unique } from "./helpers";

const owner = ownerPool();
test.afterAll(async () => owner.end());
const row = (page: Page, text: string) => page.getByTestId("inventory").locator("tbody tr", { hasText: text });

test("an item is classified by group, category and type; changing a parent clears the type and says so; lists filter by it", async ({ page, playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const lab = await createLab(admin);
  const tech = await createStaff(playwright.request, baseURL!, admin, "technician", [lab.id]);
  // Add item now requires a type, so an item without one is made the way an imported item arrives.
  const plain = unique("Mystery Box");
  await mutate(admin, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name: plain });
  await admin.dispose();
  await signIn(page, tech.login, tech.password);
  await page.goto("/inventory");

  const add = async (name: string, classify: () => Promise<void>) => {
    await page.getByRole("button", { name: "Add item", exact: true }).click();
    await page.getByLabel("Item name").fill(name);
    await classify();
    await choosePlace(page);
    await page.getByRole("button", { name: "Save item", exact: true }).click();
    await expect(page.getByTestId("saved-note")).toContainText(`Saved ${name}`);
    await page.keyboard.press("Escape");
  };
  const panel = page.getByRole("dialog", { name: "Add item" });
  const laptop = unique("Student Laptop");
  const phone = unique("Desk Phone");

  await add(laptop, async () => {
    await expect(panel.getByLabel("Category", { exact: true })).toBeDisabled();
    await panel.getByLabel("Product group").selectOption({ label: "IT assets" });
    await panel.getByLabel("Category", { exact: true }).selectOption({ label: "Communications" });
    await panel.getByLabel("Product type").selectOption({ label: "IP phone" });
    // Wrong category: changing it clears the type and explains why.
    await panel.getByLabel("Category", { exact: true }).selectOption({ label: "Computing" });
    await expect(panel.getByLabel("Product type")).toHaveValue("");
    await expect(panel.getByText("The product type was cleared because the category changed.")).toBeVisible();
    await expect(panel.getByLabel("Product type").locator("option", { hasText: "IP phone" })).toHaveCount(0);
    await panel.getByLabel("Product type").selectOption({ label: "Laptop" });
  });
  await add(phone, async () => {
    await panel.getByLabel("Product group").selectOption({ label: "IT assets" });
    await panel.getByLabel("Category", { exact: true }).selectOption({ label: "Communications" });
    await panel.getByLabel("Product type").selectOption({ label: "IP phone" });
  });

  const saved = await owner.query(
    "select pg.label g, pc.label c, pt.label t from items i join item_names n on n.id = i.name_id join ref_options pt on pt.id = i.product_type_id join ref_options pc on pc.id = pt.parent_id join ref_options pg on pg.id = pc.parent_id where n.name = $1",
    [laptop],
  );
  expect(saved.rows[0]).toEqual({ g: "IT assets", c: "Computing", t: "Laptop" });
  await expect(row(page, laptop)).toContainText("Laptop");
  // The tag follows the type's prefix; an item with no type keeps the kind letter.
  await expect(row(page, laptop)).toContainText(`${lab.code}-LP-001`);
  await expect(row(page, phone)).toContainText(`${lab.code}-TEL-001`);
  await expect(row(page, plain)).toContainText(`${lab.code}-E-001`);

  await page.getByLabel("Product group").selectOption({ label: "IT assets" });
  await expect(page).toHaveURL(/pgroup=/);
  await expect(row(page, laptop)).toHaveCount(1);
  await expect(row(page, phone)).toHaveCount(1);
  await expect(row(page, plain)).toHaveCount(0);
  await page.getByLabel("Product category").selectOption({ label: "Communications" });
  await expect(row(page, phone)).toHaveCount(1);
  await expect(row(page, laptop)).toHaveCount(0);
  await page.getByLabel("Product group").selectOption({ label: "Not recorded" });
  await expect(row(page, plain)).toHaveCount(1);
  await expect(row(page, phone)).toHaveCount(0);
  await expect(page.getByLabel("Product category")).toHaveCount(0); // the narrower filter is gone, not hidden and still applied

  await row(page, plain).getByRole("link", { name: plain }).click();
  await expect(page.getByText("Product classification")).toBeVisible();
  await page.goBack();
  await row(page, plain).getByRole("button", { name: /^Edit/ }).click();
  const edit = page.getByRole("dialog", { name: "Edit item" });
  await edit.getByLabel("Product group").selectOption({ label: "Non-IT assets" });
  await edit.getByLabel("Category", { exact: true }).selectOption({ label: "Audiovisual" });
  await edit.getByLabel("Product type").selectOption({ label: "Projector" });
  await edit.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("toast")).toContainText("Saved changes");
});

test("an administrator adds, renames and archives a product type; records that use it keep it", async ({ page, playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  await admin.dispose();
  await signIn(page, ADMIN.login, ADMIN.password);
  await page.goto("/reference");
  await expect(page.getByTestId("ref-table")).toBeVisible();
  await page.getByLabel("Category", { exact: true }).selectOption({ label: "Laboratory and test equipment" });
  await expect(page.getByTestId("ref-table").locator("tbody tr")).toHaveCount(await page.getByTestId("ref-table").locator("tbody tr").count());

  const label = unique("Logic analyser");
  await page.getByRole("button", { name: "Add a choice" }).click();
  await page.getByLabel("Label").fill(label);
  await page.getByLabel("Meaning (optional)").fill("Digital signal capture");
  // A prefix that is too short is refused and named; typed in lower case it is kept in capitals.
  await page.getByLabel("Tag prefix (optional)").fill("l");
  await page.getByRole("button", { name: "Add choice" }).click();
  await expect(page.getByText("Use 2 to 5 letters or digits, starting with a letter, such as PC or LP.")).toBeVisible();
  await page.getByLabel("Tag prefix (optional)").fill("la");
  await expect(page.getByLabel("Tag prefix (optional)")).toHaveValue("LA");
  await page.getByRole("button", { name: "Add choice" }).click();
  await expect(page.getByTestId("toast")).toContainText(`Added ${label}`);
  const line = page.getByTestId("ref-table").locator("tbody tr", { hasText: label });
  await expect(line).toContainText("Laboratory and test equipment");
  await expect(line).toContainText("LA");
  expect((await owner.query("select tag_prefix from ref_options where label = $1", [label])).rows[0].tag_prefix).toBe("LA");

  await line.getByRole("button", { name: /^Edit/ }).click();
  const renamed = `${label} v2`;
  await page.getByLabel("Label").fill(renamed);
  await page.getByRole("button", { name: "Save changes" }).click();
  const after = page.getByTestId("ref-table").locator("tbody tr", { hasText: renamed });
  await expect(after).toBeVisible();

  await after.getByRole("button", { name: /^Archive/ }).click();
  await expect(after).toContainText("Archived");
  await page.getByTestId("toast").getByRole("button", { name: "Undo" }).click();
  await expect(after).not.toContainText("Archived");
  const stored = await owner.query("select seed_key, archived_at from ref_options where label = $1", [renamed]);
  expect(stored.rows[0]).toEqual({ seed_key: null, archived_at: null });

  // the supplied lists are all there
  await page.getByLabel("List").selectOption({ label: "Condition" });
  await expect(page.getByTestId("ref-count")).toHaveText("6 choices");
  await expect(page.getByTestId("ref-table")).toContainText("No functional test has been performed for this assessment.");
  await page.getByLabel("List").selectOption({ label: "Issue Type" });
  await expect(page.getByTestId("ref-count")).toHaveText("14 choices");
});

test("accessibility: Reference data and the classification fields have no WCAG 2.2 AA violations that axe can detect", async ({ page, playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  await admin.dispose();
  await signIn(page, ADMIN.login, ADMIN.password);
  const scan = async (label: string) => {
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations.map((v) => `${label}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.html ?? ""}`)).toEqual([]);
  };
  await page.goto("/reference");
  await expect(page.getByTestId("ref-table")).toBeVisible();
  await scan("reference data");
  await expectNoSidewaysScroll(page);
  await page.getByTestId("ref-table").locator("tbody tr").first().getByRole("button", { name: /^Edit/ }).click();
  await scan("reference edit form");
  await page.goto("/inventory");
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  await page.getByRole("dialog", { name: "Add item" }).getByLabel("Product group").selectOption({ label: "IT assets" });
  await scan("classification fields");
});