import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { ADMIN, apiAs, createLab, createStaff, expectNoSidewaysScroll, mutate, ownerPool, signIn, unique } from "./helpers";

const owner = ownerPool();
test.afterAll(async () => owner.end());

type Item = { item: { id: string; tag: string } };

test("a transfer is sent, partly received by the other lab, and closed with a discrepancy; nothing is lost", async ({ page, playwright, baseURL, browser }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const from = await createLab(admin);
  const to = await createLab(admin);
  const sender = await createStaff(playwright.request, baseURL!, admin, "technician", [from.id]);
  const receiver = await createStaff(playwright.request, baseURL!, admin, "technician", [to.id]);
  const pcName = unique("Transfer PC");
  const gloveName = unique("Transfer Gloves");
  const pc = await mutate<Item>(admin, "item.create", { labId: from.id, kind: "equipment", name: pcName, tracking: "individual" });
  const gloves = await mutate<Item>(admin, "item.create", { labId: from.id, kind: "supply", name: gloveName, quantity: 20, stockUnit: "boxes" });
  await admin.dispose();

  // The sender dispatches one PC and 8 boxes.
  await signIn(page, sender.login, sender.password);
  await page.goto("/transfers");
  await page.getByRole("button", { name: "Send your first transfer" }).click();
  const panel = page.getByRole("dialog", { name: "New transfer" });
  await panel.getByLabel("To", { exact: true }).selectOption(to.id);
  await panel.getByRole("button", { name: `Add ${pcName} ${pc.item.tag}` }).click();
  await panel.getByRole("button", { name: `Add ${gloveName} ${gloves.item.tag}` }).click();
  await panel.getByLabel(new RegExp(`How many boxes of ${gloveName}`)).fill("8");
  await panel.getByRole("button", { name: "Send 2 items" }).click();
  await expect(page.getByTestId("toast")).toContainText("It is in transit until someone there receives it.");
  const card = page.getByTestId("transfers").locator("> li").first();
  await expect(card).toContainText("In transit");

  // At the source the stock has left the shelf and the PC is marked; the destination has nothing yet.
  await page.goto("/inventory");
  await expect(page.getByTestId("inventory").locator("tbody tr", { hasText: gloveName })).toContainText("12 boxes");
  await expect(page.getByTestId("inventory").locator("tbody tr", { hasText: pcName })).toContainText("In transit");

  // The receiver records what arrived: the PC and only 5 boxes.
  const other = await browser.newContext({ baseURL, viewport: page.viewportSize() });
  const receiverPage = await other.newPage();
  await signIn(receiverPage, receiver.login, receiver.password);
  await receiverPage.goto("/inventory");
  await expect(receiverPage.getByText("No items yet.")).toBeVisible();
  await receiverPage.goto("/transfers");
  const incoming = receiverPage.getByTestId("transfers").locator("> li").first();
  await incoming.getByRole("button", { name: /^Receive TR-/ }).click();
  await incoming.getByLabel(new RegExp(gloveName)).fill("5");
  await incoming.getByRole("button", { name: "Record receipt" }).click();
  await expect(incoming).toContainText("Partly received");
  await receiverPage.goto("/inventory");
  await expect(receiverPage.getByTestId("inventory").locator("tbody tr", { hasText: gloveName })).toContainText("5 boxes");
  await expect(receiverPage.getByTestId("inventory").locator("tbody tr", { hasText: pcName })).toContainText(pc.item.tag);
  await other.close();

  // The sender closes it, reporting the three boxes that never arrived.
  await page.goto("/transfers");
  await card.getByRole("button", { name: /^Close TR-/ }).click();
  await card.getByLabel(/What did not arrive/).fill("3 boxes not delivered");
  await card.getByRole("button", { name: "Close transfer" }).click();
  await expect(card).toContainText("Closed, with units unaccounted for");
  await expect(card.getByTestId("unresolved-note")).toContainText("3 units are unaccounted for. They are held: not available to either site");
  // Closing put nothing back: the sender still has 12, not 15.
  const held = await owner.query("select i.quantity from items i where i.id = $1", [gloves.item.id]);
  expect(held.rows[0].quantity).toBe(12);

  // The sender finds the three boxes in the store and records that, with how they know.
  await card.getByRole("button", { name: /^Record what happened/ }).click();
  await card.getByRole("radio", { name: /Returned to the sending site/ }).check();
  await card.getByRole("button", { name: "Record this" }).click();
  await expect(card.getByRole("alert")).toContainText("Say how you know");
  await card.getByLabel("How do you know?").fill("Counted back into the store, 3 boxes");
  await card.getByRole("button", { name: "Record this" }).click();
  await expect(card).toContainText("3 returned to the sending site");
  await expect(card.getByTestId("unresolved-note")).toHaveCount(0);
  await expect(card).toContainText("Received");

  const balances = await owner.query(
    "select l.id as lab, i.quantity from items i join item_names n on n.id = i.name_id join labs l on l.id = i.lab_id where n.name = $1 order by i.quantity",
    [gloveName],
  );
  expect(balances.rows).toEqual([{ lab: to.id, quantity: 5 }, { lab: from.id, quantity: 15 }]);
  const drift = await owner.query(
    "select count(*) n from items i where i.tracking = 'stock' and i.quantity <> (select coalesce(sum(delta), 0) from stock_movements m where m.item_id = i.id)",
  );
  expect(Number(drift.rows[0].n)).toBe(0);
});

test("an item is retired with a reason and kept on record; expired stock is disposed of as its own movement", async ({ page, playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const lab = await createLab(admin);
  const tech = await createStaff(playwright.request, baseURL!, admin, "technician", [lab.id]);
  const crt = unique("Old CRT");
  const flux = unique("Flux");
  const item = await mutate<Item>(admin, "item.create", { labId: lab.id, kind: "equipment", name: crt, tracking: "individual" });
  const stock = await mutate<Item>(admin, "item.create", { labId: lab.id, kind: "supply", name: flux, quantity: 9, stockUnit: "bottles" });
  await admin.dispose();
  await signIn(page, tech.login, tech.password);

  await page.goto(`/inventory/${item.item.id}`);
  await page.getByRole("button", { name: "Retire or dispose" }).click();
  await page.getByRole("radio", { name: /Disposed of/ }).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Say why, for example Beyond repair.")).toBeVisible();
  await page.getByLabel("Reason").fill("Beyond repair, sent for e-waste");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("lifecycle-note")).toContainText("Disposed of: Beyond repair, sent for e-waste");
  await expect(page.getByRole("button", { name: "Bring back into use" })).toHaveCount(0); // a technician cannot reverse it

  await page.goto("/inventory");
  const list = page.getByTestId("inventory");
  await expect(list.locator("tbody tr", { hasText: crt })).toHaveCount(0);
  await page.getByLabel("Show archived and retired").check();
  await expect(list.locator("tbody tr", { hasText: crt })).toContainText("Disposed of");

  await list.locator("tbody tr", { hasText: flux }).getByRole("button", { name: /^Use stock/ }).click();
  const panel = page.getByRole("dialog", { name: "Stock" });
  await panel.getByRole("radio", { name: "Dispose of stock" }).check();
  await panel.getByLabel(/^Quantity/).fill("2");
  await expect(panel.getByTestId("balance-preview")).toHaveText("Balance 9 → 7 bottles after disposal");
  await panel.getByLabel("Reason").fill("Expired");
  await panel.getByRole("button", { name: "Dispose", exact: true }).click();
  await expect(list.locator("tbody tr", { hasText: flux })).toContainText("7 bottles");
  const last = await owner.query("select kind, delta, note from stock_movements where item_id = $1 order by created_at desc limit 1", [stock.item.id]);
  expect(last.rows[0]).toEqual({ kind: "dispose", delta: -2, note: "Expired" });
});

test("accessibility: Transfers and the New transfer panel have no WCAG 2.2 AA violations that axe can detect", async ({ page, playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const from = await createLab(admin);
  const to = await createLab(admin);
  const name = unique("Axe Cable");
  const item = await mutate<Item>(admin, "item.create", { labId: from.id, kind: "supply", name, quantity: 4, stockUnit: "rolls" });
  await mutate(admin, "transfer.dispatch", { fromLabId: from.id, toLabId: to.id, lines: [{ itemId: item.item.id, quantity: 2 }] });
  await admin.dispose();
  await signIn(page, ADMIN.login, ADMIN.password);
  const scan = async (label: string) => {
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations.map((v) => `${label}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.html ?? ""}`)).toEqual([]);
  };
  await page.goto("/transfers");
  await expect(page.getByTestId("transfers")).toBeVisible();
  await scan("transfers");
  await expectNoSidewaysScroll(page);
  await page.getByTestId("transfers").locator("> li").first().getByRole("button", { name: /^Receive TR-/ }).click();
  await scan("receive form");
  await page.getByRole("button", { name: "New transfer" }).click();
  const panel = page.getByRole("dialog", { name: "New transfer" });
  await panel.getByLabel("From").selectOption(from.id);
  await panel.getByRole("button", { name: `Add ${name} ${item.item.tag}` }).click();
  await scan("new transfer panel");
});

test("part of a grouped item is sent: 10 screwdrivers become 6 here and 4 there under a new tag", async ({ page, playwright, baseURL, browser }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const from = await createLab(admin);
  const to = await createLab(admin);
  const sender = await createStaff(playwright.request, baseURL!, admin, "technician", [from.id]);
  const receiver = await createStaff(playwright.request, baseURL!, admin, "technician", [to.id]);
  const name = unique("Screwdriver");
  const group = await mutate<Item>(admin, "item.create", { labId: from.id, kind: "tool", name, tracking: "group", quantity: 10 });
  await admin.dispose();

  await signIn(page, sender.login, sender.password);
  await page.goto("/transfers");
  await page.getByRole("button", { name: "Send your first transfer" }).click();
  const panel = page.getByRole("dialog", { name: "New transfer" });
  await panel.getByLabel("To", { exact: true }).selectOption(to.id);
  await panel.getByRole("button", { name: `Add ${name} ${group.item.tag}` }).click();
  await panel.getByLabel(new RegExp(`How many units of ${name}`)).fill("4");
  await panel.getByRole("button", { name: "Send 1 item" }).click();
  await expect(page.getByTestId("toast")).toContainText("in transit");
  await page.goto("/inventory");
  await expect(page.getByTestId("inventory").locator("tbody tr", { hasText: name })).toContainText("6 in group");

  const other = await browser.newContext({ baseURL, viewport: page.viewportSize() });
  const receiverPage = await other.newPage();
  await signIn(receiverPage, receiver.login, receiver.password);
  await receiverPage.goto("/transfers");
  const incoming = receiverPage.getByTestId("transfers").locator("> li").first();
  await incoming.getByRole("button", { name: /^Receive TR-/ }).click();
  await incoming.getByRole("button", { name: "Record receipt" }).click();
  await expect(incoming).toContainText("Received");
  await receiverPage.goto("/inventory");
  const arrived = receiverPage.getByTestId("inventory").locator("tbody tr", { hasText: name });
  await expect(arrived).toContainText("4 in group");
  await expect(arrived).toContainText(`${to.code}-T-001`);
  await other.close();

  const totals = await owner.query("select sum(i.quantity)::int total, count(*)::int records from items i join item_names n on n.id = i.name_id where n.name = $1", [name]);
  expect(totals.rows[0]).toEqual({ total: 10, records: 2 });
});

test("audit 10: a transfer nothing arrived from can be closed, and each person sees only the outcomes they may record", async ({ page, playwright, baseURL, browser }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const from = await createLab(admin);
  const to = await createLab(admin);
  const sender = await createStaff(playwright.request, baseURL!, admin, "technician", [from.id]);
  const receiver = await createStaff(playwright.request, baseURL!, admin, "technician", [to.id]);
  const name = unique("Never Arrived PC");
  const pc = await mutate<Item>(admin, "item.create", { labId: from.id, kind: "equipment", name, tracking: "individual" });
  await mutate(admin, "transfer.dispatch", { fromLabId: from.id, toLabId: to.id, lines: [{ itemId: pc.item.id }] });
  await admin.dispose();

  await signIn(page, sender.login, sender.password);
  await page.goto("/transfers");
  const card = page.getByTestId("transfers").locator("> li").first();
  await expect(card).toContainText("In transit");
  await card.getByRole("button", { name: /^Close TR-/ }).click();
  await card.getByLabel(/What did not arrive/).fill("Courier lost the box");
  await card.getByRole("button", { name: "Close transfer" }).click();
  await expect(card).toContainText("Closed, with units unaccounted for");
  await card.getByRole("button", { name: /^Record what happened/ }).click();
  await expect(card.getByRole("radio")).toHaveCount(3); // returned, never left, report lost; no write-off for a technician
  await expect(card.getByRole("radio", { name: /Write off/ })).toHaveCount(0);

  const other = await browser.newContext({ baseURL, viewport: page.viewportSize() });
  const receiverPage = await other.newPage();
  await signIn(receiverPage, receiver.login, receiver.password);
  await receiverPage.goto("/transfers");
  const incoming = receiverPage.getByTestId("transfers").locator("> li").first();
  await incoming.getByRole("button", { name: /^Record what happened/ }).click();
  await expect(incoming.getByRole("radio")).toHaveCount(1);
  await expect(incoming.getByRole("radio", { name: /Report as lost/ })).toBeChecked();
  await incoming.getByLabel("How do you know?").fill("Never reached our lab");
  await incoming.getByRole("button", { name: "Record this" }).click();
  await expect(incoming).toContainText("1 reported lost");
  await expect(incoming.getByTestId("unresolved-note")).toContainText("1 unit is unaccounted for");
  await other.close();
});
