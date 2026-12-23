import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { api, createLab, expectNoSidewaysScroll, mutate, ownerPool, unique } from "./helpers";

const owner = ownerPool();
test.afterAll(async () => owner.end());

type Item = { item: { id: string; tag: string } };

test("a transfer is sent, partly received at the other site, and closed with a discrepancy; nothing is lost", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const from = await createLab(local);
  const to = await createLab(local);
  const pcName = unique("Transfer PC");
  const gloveName = unique("Transfer Gloves");
  const pc = await mutate<Item>(local, "item.create", { labId: from.id, kind: "equipment", name: pcName, tracking: "individual" });
  const gloves = await mutate<Item>(local, "item.create", { labId: from.id, kind: "supply", name: gloveName, quantity: 20, stockUnit: "boxes" });
  await local.dispose();

  // Dispatch one PC and 8 boxes. Other tests may have made transfers, so the header button is used, not the empty-list one.
  await page.goto("/transfers");
  await page.getByRole("button", { name: "New transfer", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "New transfer" });
  // The local workspace has every site, so the source is chosen, not assumed.
  await panel.getByLabel("From", { exact: true }).selectOption(from.id);
  await panel.getByLabel("To", { exact: true }).selectOption(to.id);
  await panel.getByRole("button", { name: `Add ${pcName} ${pc.item.tag}` }).click();
  await panel.getByRole("button", { name: `Add ${gloveName} ${gloves.item.tag}` }).click();
  await panel.getByLabel(new RegExp(`How many boxes of ${gloveName}`)).fill("8");
  await panel.getByRole("button", { name: "Send 2 items" }).click();
  await expect(page.getByTestId("toast")).toContainText("It is in transit until someone there receives it.");
  const card = page.getByTestId("transfers").locator("> li").first();
  await expect(card).toContainText("In transit");

  // At the source the stock has left the shelf and the PC is marked.
  await page.goto("/inventory");
  await expect(page.getByTestId("inventory").locator("tbody tr", { hasText: gloveName })).toContainText("12 boxes");
  await expect(page.getByTestId("inventory").locator("tbody tr", { hasText: pcName })).toContainText("In transit");

  // Receive what arrived at the other site: the PC and only 5 boxes.
  await page.goto("/transfers");
  const incoming = page.getByTestId("transfers").locator("> li").first();
  await incoming.getByRole("button", { name: /^Receive TR-/ }).click();
  await incoming.getByLabel(new RegExp(gloveName)).fill("5");
  await incoming.getByRole("button", { name: "Record receipt" }).click();
  await expect(incoming).toContainText("Partly received");
  await page.goto(`/inventory?lab=${to.id}`);
  await expect(page.getByTestId("inventory").locator("tbody tr", { hasText: gloveName })).toContainText("5 boxes");
  await expect(page.getByTestId("inventory").locator("tbody tr", { hasText: pcName })).toContainText(pc.item.tag);

  // Close it, reporting the three boxes that never arrived.
  await page.goto("/transfers");
  await card.getByRole("button", { name: /^Close transfer TR-/ }).click();
  await card.getByLabel(/What did not arrive/).fill("3 boxes not delivered");
  await card.getByRole("button", { name: "Close transfer" }).click();
  await expect(card).toContainText("Closed, with units unaccounted for");
  await expect(card.getByTestId("unresolved-note")).toContainText("3 units are unaccounted for. They are held: not available to either site");
  // Closing put nothing back: the sending site still has 12, not 15.
  const held = await owner.query("select i.quantity from items i where i.id = $1", [gloves.item.id]);
  expect(held.rows[0].quantity).toBe(12);

  // The three boxes are found in the store and records that, with how they know.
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
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const crt = unique("Old CRT");
  const flux = unique("Flux");
  const item = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "equipment", name: crt, tracking: "individual" });
  const stock = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "supply", name: flux, quantity: 9, stockUnit: "bottles" });
  await local.dispose();

  await page.goto(`/inventory/${item.item.id}`);
  await page.getByRole("button", { name: "Retire or dispose" }).click();
  await page.getByRole("radio", { name: /Disposed of/ }).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Say why, for example Beyond repair.")).toBeVisible();
  await page.getByLabel("Reason").fill("Beyond repair, sent for e-waste");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("lifecycle-note")).toContainText("Disposed of: Beyond repair, sent for e-waste");
  await expect(page.getByRole("button", { name: "Bring back into use" })).toBeVisible(); // it can be reversed

  await page.goto("/inventory");
  const list = page.getByTestId("inventory");
  await expect(list.locator("tbody tr", { hasText: crt })).toHaveCount(0);
  await page.getByRole("button", { name: "Filters", exact: true }).click();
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
  const local = await api(playwright.request, baseURL!);
  const from = await createLab(local);
  const to = await createLab(local);
  const name = unique("Axe Cable");
  const item = await mutate<Item>(local, "item.create", { labId: from.id, kind: "supply", name, quantity: 4, stockUnit: "rolls" });
  await mutate(local, "transfer.dispatch", { fromLabId: from.id, toLabId: to.id, lines: [{ itemId: item.item.id, quantity: 2 }] });
  await local.dispose();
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

test("part of a grouped item is sent: 10 screwdrivers become 6 here and 4 there under a new tag", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const from = await createLab(local);
  const to = await createLab(local);
  const name = unique("Screwdriver");
  const group = await mutate<Item>(local, "item.create", { labId: from.id, kind: "tool", name, tracking: "group", quantity: 10 });
  await local.dispose();

  await page.goto("/transfers");
  await page.getByRole("button", { name: "New transfer", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "New transfer" });
  // The local workspace has every site, so the source is chosen, not assumed.
  await panel.getByLabel("From", { exact: true }).selectOption(from.id);
  await panel.getByLabel("To", { exact: true }).selectOption(to.id);
  await panel.getByRole("button", { name: `Add ${name} ${group.item.tag}` }).click();
  await panel.getByLabel(new RegExp(`How many units of ${name}`)).fill("4");
  await panel.getByRole("button", { name: "Send 1 item" }).click();
  await expect(page.getByTestId("toast")).toContainText("in transit");
  await page.goto("/inventory");
  await expect(page.getByTestId("inventory").locator("tbody tr", { hasText: name })).toContainText("6 in group");

  await page.goto("/transfers");
  const incoming = page.getByTestId("transfers").locator("> li").first();
  await incoming.getByRole("button", { name: /^Receive TR-/ }).click();
  await incoming.getByRole("button", { name: "Record receipt" }).click();
  await expect(incoming).toContainText("Received");
  await page.goto(`/inventory?lab=${to.id}`);
  const arrived = page.getByTestId("inventory").locator("tbody tr", { hasText: name });
  await expect(arrived).toContainText("4 in group");
  await expect(arrived).toContainText(`${to.code}-T-001`);

  const totals = await owner.query("select sum(i.quantity)::int total, count(*)::int records from items i join item_names n on n.id = i.name_id where n.name = $1", [name]);
  expect(totals.rows[0]).toEqual({ total: 10, records: 2 });
});

test("audit 10: a transfer nothing arrived from can be closed, and every way of accounting for the missing unit is offered", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const from = await createLab(local);
  const to = await createLab(local);
  const name = unique("Never Arrived PC");
  const pc = await mutate<Item>(local, "item.create", { labId: from.id, kind: "equipment", name, tracking: "individual" });
  await mutate(local, "transfer.dispatch", { fromLabId: from.id, toLabId: to.id, lines: [{ itemId: pc.item.id }] });
  await local.dispose();

  await page.goto("/transfers");
  const card = page.getByTestId("transfers").locator("> li").first();
  await expect(card).toContainText("In transit");
  await card.getByRole("button", { name: /^Close transfer TR-/ }).click();
  await card.getByLabel(/What did not arrive/).fill("Courier lost the box");
  await card.getByRole("button", { name: "Close transfer" }).click();
  await expect(card).toContainText("Closed, with units unaccounted for");
  await card.getByRole("button", { name: /^Record what happened/ }).click();
  await expect(card.getByRole("radio")).toHaveCount(4); // returned, never left, report lost, write off
  await expect(card.getByRole("radio", { name: /Write off/ })).toHaveCount(1);
  await card.getByRole("radio", { name: /Report as lost/ }).check();
  await card.getByLabel("How do you know?").fill("Never reached the other site");
  await card.getByRole("button", { name: "Record this" }).click();
  await expect(card).toContainText("1 reported lost");
  await expect(card.getByTestId("unresolved-note")).toContainText("1 unit is unaccounted for");
});
