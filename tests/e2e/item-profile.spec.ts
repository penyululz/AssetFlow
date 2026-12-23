import path from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { api, createLab, fillRequired, mutate, unique } from "./helpers";

const fixture = (name: string) => path.join(import.meta.dirname, "fixtures", name);

async function makeItem(extra: Record<string, unknown> = {}) {
  return async (local: Awaited<ReturnType<typeof api>>) => {
    const lab = await createLab(local);
    const name = unique("Profile PC");
    const made = await mutate<{ item: { id: string; tag: string } }>(local, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name, ...extra });
    return { id: made.item.id, tag: made.item.tag, name };
  };
}

test("details are grouped as identity, where and who, purchase", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const item = await (await makeItem({ brand: "Dell", model: "OptiPlex 7090", purchaseDate: "2025-01-10", inLabSince: "2023-03-14" }))(local);
  await local.dispose();
  await page.goto(`/inventory/${item.id}`);
  const identity = page.getByTestId("facts-identity");
  await expect(identity).toBeVisible();
  const order = await page.locator("[data-testid^=facts-]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-testid")).filter((id) => ["facts-identity", "facts-where", "facts-purchase"].includes(id ?? "")));
  expect(order).toEqual(["facts-identity", "facts-where", "facts-purchase"]);
  await expect(identity.locator("dt", { hasText: /^Brand$/ })).toBeVisible();
  await expect(identity.locator("dt", { hasText: /^Model$/ })).toBeVisible();
  await expect(identity.locator("dt", { hasText: /^In service since$/ })).toBeVisible();
  await expect(identity).toContainText("2023");
  await expect(page.getByTestId("facts-where")).toContainText("No one in charge");
});

test("a supply has the Photos and documents tab", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const name = unique("Profile Paper");
  const made = await mutate<{ item: { id: string } }>(local, "item.create", { labId: lab.id, kind: "supply", name, quantity: 4, stockUnit: "reams" });
  await local.dispose();
  await page.goto(`/inventory/${made.item.id}`);
  await page.getByRole("tab", { name: "Photos and documents" }).click();
  await expect(page.getByRole("tabpanel", { name: "Photos and documents" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add photo" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Stock movements" })).toBeVisible();
});

test("the asset number shows under the tag", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const number = unique("TTC-ICT");
  const item = await (await makeItem({ assetNumber: number }))(local);
  await local.dispose();
  await page.goto(`/inventory/${item.id}`);
  await expect(page.locator(".item-title")).toContainText(`Asset no. ${number}`);
});

test("change person in charge records it in history", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const item = await (await makeItem())(local);
  const name = unique("Aziz Karim");
  await mutate(local, "person.create", { name });
  await local.dispose();
  await page.goto(`/inventory/${item.id}`);
  await page.getByText("Change who is in charge").click();
  const panel = page.getByTestId("person-control");
  await panel.getByLabel("Person in charge", { exact: true }).selectOption({ label: name });
  await panel.getByRole("button", { name: "Save person in charge" }).click();
  await expect(page.getByTestId("facts-where")).toContainText(name);
  await page.getByRole("tab", { name: /^History/ }).click();
  await expect(page.getByRole("tabpanel", { name: "History" })).toContainText(`Person in charge changed from no one to ${name}.`);
});

test("adds a main photo that shows in the header, and a manual document", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const item = await (await makeItem())(local);
  await local.dispose();
  await page.goto(`/inventory/${item.id}`);
  await page.getByRole("tab", { name: "Photos and documents" }).click();
  await page.getByRole("button", { name: "Add photo" }).click();
  const photo = page.getByTestId("attach-photo-form");
  await photo.getByLabel("Photo", { exact: true }).setInputFiles(fixture("photo.jpg"));
  await photo.getByRole("button", { name: "Attach photo" }).click();
  await expect(page.locator(".item-title img.item-photo")).toHaveAttribute("src", /\/api\/files\/.+\?view=1/);

  await page.getByRole("button", { name: "Add document" }).click();
  const document = page.getByTestId("attach-document-form");
  await document.getByLabel("Kind of document").selectOption("manual");
  await document.getByLabel(/^Document/).setInputFiles(fixture("manual.pdf"));
  await document.getByRole("button", { name: "Attach document" }).click();
  await expect(page.getByTestId("item-attachments")).toContainText("Manual");
  await expect(page.getByRole("link", { name: "Download manual.pdf" })).toBeVisible();
  await page.getByRole("tab", { name: /^History/ }).click();
  await expect(page.getByRole("tabpanel", { name: "History" })).toContainText("Added main photo: photo.jpg.");
  await expect(page.getByRole("tabpanel", { name: "History" })).toContainText("Added Manual: manual.pdf.");
});

test("removing a photo needs a reason and hides it; Show removed lists it", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const item = await (await makeItem())(local);
  await local.dispose();
  await page.goto(`/inventory/${item.id}`);
  await page.getByRole("tab", { name: "Photos and documents" }).click();
  await page.getByRole("button", { name: "Add photo" }).click();
  await page.getByTestId("attach-photo-form").getByLabel("Photo", { exact: true }).setInputFiles(fixture("photo.jpg"));
  await page.getByRole("button", { name: "Attach photo" }).click();
  await expect(page.getByTestId("item-attachment")).toHaveCount(1);

  await page.getByRole("button", { name: "Remove photo.jpg" }).click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.locator("span.error-text", { hasText: "Say why it is being removed." })).toBeVisible();
  await page.getByLabel("Why is it being removed?").fill("Wrong item");
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByTestId("item-attachment")).toHaveCount(0);
  await expect(page.locator(".item-title img.item-photo")).toHaveCount(0);

  await page.getByLabel("Show removed").check();
  await expect(page.getByTestId("item-attachment")).toContainText("Removed: Wrong item");
  await page.getByRole("tab", { name: /^History/ }).click();
  await expect(page.getByRole("tabpanel", { name: "History" })).toContainText("Removed photo.jpg: Wrong item.");
});

test("leaving the page and coming back keeps the tab, the open add form and what was typed in it", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const item = await (await makeItem())(local);
  await local.dispose();
  await page.goto(`/inventory/${item.id}`);
  await page.getByRole("tab", { name: "Photos and documents" }).click();
  await page.getByRole("button", { name: "Add photo" }).click();
  await page.getByLabel("Caption (optional)").fill("Front of the case");
  await expect(page.getByLabel("Caption (optional)")).toHaveValue("Front of the case");
  // Drafts live in the app, not the address: leave by the page's own link and come back.
  await page.getByRole("link", { name: "Assets" }).first().click();
  await expect(page).toHaveURL(/\/inventory$/);
  await page.goBack();
  await expect(page.getByRole("tab", { name: "Photos and documents" })).toHaveAttribute("aria-selected", "true");
  const photo = page.getByTestId("attach-photo-form");
  await expect(photo).toBeVisible();
  await expect(photo.getByLabel("Caption (optional)")).toHaveValue("Front of the case");
  await photo.getByLabel("Photo", { exact: true }).setInputFiles(fixture("photo.jpg"));
  await photo.getByRole("button", { name: "Attach photo" }).click();
  await expect(page.getByTestId("item-attachment")).toContainText("Front of the case");
});

test("the Photos and documents tab has no accessibility violations", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const item = await (await makeItem())(local);
  await local.dispose();
  await page.goto(`/inventory/${item.id}`);
  await page.getByRole("tab", { name: "Photos and documents" }).click();
  await page.getByRole("button", { name: "Add document" }).click();
  await expect(page.getByTestId("attach-document-form")).toBeVisible();
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(results.violations).toEqual([]);
});

test("add item with brand, asset number and person in charge", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const person = unique("Siti Aminah");
  const inactive = unique("Gone Person");
  await mutate(local, "person.create", { name: person });
  const gone = await mutate<{ person: { id: string; version: number } }>(local, "person.create", { name: inactive });
  await mutate(local, "person.activate", { id: gone.person.id, expectedVersion: gone.person.version, active: false });
  await local.dispose();
  await page.goto("/inventory");
  await page.getByRole("button", { name: "Add asset", exact: true }).click();
  const name = unique("Branded PC");
  const number = unique("TTC-ICT");
  await page.getByRole("radio", { name: /Equipment/ }).check();
  await page.getByLabel("Item name").fill(name);
  await fillRequired(page, "Room 1", undefined, lab.id);
  await page.getByText("Optional details").click();
  await page.getByRole("textbox", { name: "Brand", exact: true }).fill("Dell");
  await page.getByLabel("Asset number (optional)").fill(number);
  const picker = page.getByLabel("Person in charge (optional)");
  await expect(picker.locator("option").first()).toHaveText("No one in charge");
  await expect(picker.locator("option", { hasText: inactive })).toHaveCount(0);
  await picker.selectOption({ label: person });
  await page.getByRole("button", { name: "Save asset", exact: true }).click();
  await expect(page.getByTestId("saved-note")).toContainText(`Saved ${name}`);
  await page.getByTestId("saved-note").getByRole("link", { name: "View in list" }).click();
  await page.getByTestId("inventory").locator("tbody tr", { hasText: name }).getByRole("link", { name }).click();
  await expect(page.locator(".item-title")).toContainText(`Asset no. ${number}`);
  await expect(page.getByTestId("facts-identity")).toContainText("Dell");
  await expect(page.getByTestId("facts-where")).toContainText(person);
});

test("a duplicate asset number shows the message under the field", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const stem = unique("TTC-ICT").replace(/\s/g, "-");
  const holder = await (await makeItem({ labId: lab.id, assetNumber: `${stem} 001` }))(local);
  await local.dispose();
  await page.goto("/inventory");
  await page.getByRole("button", { name: "Add asset", exact: true }).click();
  await page.getByLabel("Item name").fill(unique("Second PC"));
  await fillRequired(page, "Room 1", undefined, lab.id);
  await page.getByText("Optional details").click();
  const typed = `${stem.toLowerCase()}001`;
  const field = page.getByLabel("Asset number (optional)");
  await field.fill(typed);
  await page.getByRole("button", { name: "Save asset", exact: true }).click();
  const message = `Asset number ${typed} is already used by ${holder.tag} ${holder.name}.`;
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("span.field-error", { hasText: message })).toBeVisible();
});

test("the inventory person filter and the No one in charge filter", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const person = unique("Hana Rahim");
  const made = await mutate<{ person: { id: string } }>(local, "person.create", { name: person });
  const assigned = await (await makeItem({ labId: lab.id, personId: made.person.id }))(local);
  const free = await (await makeItem({ labId: lab.id }))(local);
  await local.dispose();
  const filter = page.locator("#inventory-person");
  const rows = page.getByTestId("inventory").locator("tbody tr");

  await page.goto(`/inventory?lab=${lab.id}&person=${made.person.id}`);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(assigned.name);
  await expect(filter).toHaveValue(made.person.id);

  await filter.selectOption({ label: "No one in charge" });
  await expect(page).toHaveURL(/person=none/);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(free.name);

  await filter.selectOption({ label: "Anyone" });
  await expect(rows).toHaveCount(2);

  // The optional columns are off until chosen.
  await expect(page.getByTestId("inventory").locator("th[data-col=person]")).toBeHidden();
  await page.getByText("Columns", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Person in charge" }).check();
  await expect(rows.filter({ hasText: assigned.name }).locator("td[data-col=person]")).toContainText(person);
});

test("bulk Set person in charge on three items", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const person = unique("Bulk Owner");
  await mutate(local, "person.create", { name: person });
  const items = [];
  for (let index = 0; index < 3; index++) items.push(await (await makeItem({ labId: lab.id }))(local));
  const supply = unique("Bulk Paper");
  await mutate(local, "item.create", { labId: lab.id, kind: "supply", name: supply, quantity: 3, stockUnit: "reams" });
  await local.dispose();
  await page.goto(`/inventory?lab=${lab.id}`);
  for (const item of items) await page.getByRole("checkbox", { name: `Select ${item.name} ${item.tag}` }).check();
  await page.getByRole("checkbox", { name: new RegExp(`^Select ${supply}`) }).check();
  await page.getByRole("button", { name: "Set person in charge" }).click();
  const form = page.getByTestId("bulk-person");
  await expect(form).toContainText("Set the person in charge of 3 items");
  await expect(form).toContainText("left out");
  await expect(form.getByRole("button", { name: /^Record for/ })).toBeDisabled();
  await form.getByLabel("Person in charge", { exact: true }).selectOption({ label: person });
  await form.getByRole("button", { name: /^Record for 3 items/ }).click();
  await expect(page.getByTestId("toast")).toContainText("Set the person in charge for 3 items");
  for (const item of items) {
    await page.goto(`/inventory/${item.id}`);
    await page.getByRole("tab", { name: /^History/ }).click();
    await expect(page.getByRole("tabpanel", { name: "History" })).toContainText(`Person in charge changed from no one to ${person}.`);
  }
});

test("the model field is labelled Model", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const item = await (await makeItem({ model: "OptiPlex" }))(local);
  await local.dispose();
  await page.goto("/inventory");
  await page.getByRole("button", { name: "Add asset", exact: true }).click();
  await page.getByText("Optional details").click();
  await expect(page.getByLabel("Model", { exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Brand", exact: true })).toBeVisible();
  await expect(page.getByText("Brand / model")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.goto(`/inventory?q=${encodeURIComponent(item.name)}`);
  await page.getByRole("button", { name: `Edit ${item.name} ${item.tag}` }).click();
  const panel = page.getByRole("dialog", { name: "Edit item" });
  await expect(panel.getByLabel("Model", { exact: true })).toHaveValue("OptiPlex");
  await panel.getByLabel("Brand", { exact: true }).fill("HP");
  await panel.getByLabel("Asset number (optional)").fill(unique("EDIT-NO"));
  await panel.getByRole("button", { name: "Save changes" }).click();
  await page.goto(`/inventory/${item.id}`);
  await expect(page.getByTestId("facts-identity")).toContainText("HP");
});

test("Add multiple takes an asset number per row and names the row that clashes", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const taken = unique("BATCH-NO").replace(/\s/g, "-");
  const holder = await (await makeItem({ labId: lab.id, assetNumber: taken }))(local);
  await local.dispose();
  await page.goto("/inventory");
  await page.getByRole("button", { name: "Add multiple assets" }).click();
  const panel = page.getByRole("dialog", { name: "Add multiple assets" });
  await panel.getByLabel("Site").selectOption(lab.id);
  await panel.getByLabel("Item name").fill(unique("Batch PC"));
  await panel.getByLabel("Brand (optional)").fill("Lenovo");
  await fillRequired(panel);
  await panel.getByLabel("How many").fill("2");
  await panel.getByRole("button", { name: "Next: tags and serials" }).click();
  await panel.getByLabel("Asset number, row 1").fill(unique("FREE-NO"));
  await panel.getByLabel("Asset number, row 2").fill(taken.toLowerCase());
  await panel.getByRole("button", { name: "Save 2 assets" }).click();
  await expect(panel.getByTestId("batch-errors")).toContainText(`Row 2: Asset number ${taken.toLowerCase()} is already used by ${holder.tag} ${holder.name}.`);
});

test("a saved column choice from before keeps the new columns hidden until chosen", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  await makeItem({ labId: lab.id }).then((make) => make(local));
  await local.dispose();
  await page.goto(`/inventory?lab=${lab.id}`);
  await page.evaluate(() => window.localStorage.setItem("am-columns-inventory", JSON.stringify(["condition"])));
  await page.reload();
  const table = page.getByTestId("inventory");
  await expect(table.locator("th[data-col=condition]")).toBeHidden();
  await expect(table.locator("th[data-col=person]")).toBeHidden();
  await page.getByText("Columns", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Asset number" }).check();
  await expect(table.locator("th[data-col=asset]")).toBeVisible();
  await page.reload();
  await expect(table.locator("th[data-col=asset]")).toBeVisible();
  await expect(table.locator("th[data-col=person]")).toBeHidden();
  // Brand is off until chosen, and shows a muted "Not recorded" for an item with no brand.
  await expect(table.locator("th[data-col=brand]")).toBeHidden();
  await page.getByText("Columns", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Brand" }).check();
  await expect(table.locator("th[data-col=brand]")).toBeVisible();
  await expect(table.locator("td[data-col=brand]").first()).toContainText("Not recorded");
});

test("editing only the name keeps brand, asset number and an inactive person", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const person = unique("Left Staff");
  const made = await mutate<{ person: { id: string; version: number } }>(local, "person.create", { name: person });
  const number = unique("KEEP-NO");
  const item = await (await makeItem({ labId: lab.id, brand: "Acer", assetNumber: number, personId: made.person.id }))(local);
  await mutate(local, "person.activate", { id: made.person.id, expectedVersion: made.person.version, active: false });
  await local.dispose();
  await page.goto(`/inventory?q=${encodeURIComponent(item.name)}`);
  await page.getByRole("button", { name: `Edit ${item.name} ${item.tag}` }).click();
  const panel = page.getByRole("dialog", { name: "Edit item" });
  await expect(panel.getByLabel("Person in charge (optional)")).toHaveValue(made.person.id);
  await panel.getByLabel("Item name").fill(`${item.name} renamed`);
  await panel.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("toast")).toContainText("Saved changes");
  await page.goto(`/inventory/${item.id}`);
  await expect(page.getByTestId("facts-identity")).toContainText("Acer");
  await expect(page.locator(".item-title")).toContainText(`Asset no. ${number}`);
  await expect(page.getByTestId("facts-where")).toContainText(`${person} (inactive)`);
});

test("the new item surfaces have no accessibility violations", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  await mutate(local, "person.create", { name: unique("Axe Person") });
  const items = [];
  for (let index = 0; index < 2; index++) items.push(await (await makeItem({ labId: lab.id }))(local));
  const supply = unique("Axe Paper");
  await mutate(local, "item.create", { labId: lab.id, kind: "supply", name: supply, quantity: 2, stockUnit: "reams" });
  await local.dispose();
  const scan = async (label: string) => {
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations.map((v) => `${label}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.html ?? ""}`)).toEqual([]);
  };
  await page.goto(`/inventory?lab=${lab.id}`);
  await expect(page.locator("#inventory-person")).toBeHidden();
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(page.locator("#inventory-person")).toBeVisible();
  await scan("inventory filter row");
  for (const item of items) await page.getByRole("checkbox", { name: `Select ${item.name} ${item.tag}` }).check();
  await page.getByRole("checkbox", { name: new RegExp(`^Select ${supply}`) }).check();
  await page.getByRole("button", { name: "Set person in charge" }).click();
  const form = page.getByTestId("bulk-person");
  await expect(form).toContainText("left out");
  await scan("bulk person panel");
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Add asset", exact: true }).click();
  await page.getByRole("radio", { name: /Equipment/ }).check();
  await page.getByText("Optional details").click();
  await expect(page.getByRole("textbox", { name: "Brand", exact: true })).toBeVisible();
  await expect(page.getByLabel("Asset number (optional)")).toBeVisible();
  await expect(page.getByLabel("Person in charge (optional)")).toBeVisible();
  await scan("add item panel");
});

test("a view saved before the new columns existed does not turn them on", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  await makeItem({ labId: lab.id }).then((make) => make(local));
  const name = unique("Old view");
  await mutate(local, "view.save", { screen: "inventory", name, query: `lab=${lab.id}`, hiddenColumns: ["condition"] });
  await local.dispose();
  await page.goto("/inventory");
  const table = page.getByTestId("inventory");
  await page.evaluate(() => { window.localStorage.setItem("am-columns-inventory", JSON.stringify(["lab"])); window.localStorage.setItem("am-columns-inventory-known", "not json"); });
  await page.reload();
  // A malformed record of what was seen does not throw away the saved choice.
  await expect(table.locator("th[data-col=lab]")).toBeHidden();
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByLabel("Saved view").selectOption({ label: name });
  await expect(table.locator("th[data-col=condition]")).toBeHidden();
  await expect(table.locator("th[data-col=person]")).toBeHidden();
  await expect(table.locator("th[data-col=asset]")).toBeHidden();
});
