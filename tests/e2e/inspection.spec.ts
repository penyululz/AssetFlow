import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { fridayOnOrAfter, previousFriday, todayIn } from "../../lib/domain/weeks";
import { api, createLab, expectNoSidewaysScroll, mutate, ownerPool, unique } from "./helpers";

const owner = ownerPool();
test.afterAll(async () => owner.end());

type Item = { item: { id: string; tag: string } };
type Opened = { inspection: { id: string } };
const thisFriday = fridayOnOrAfter(todayIn());
const lastFriday = previousFriday(thisFriday);

test("scenario J in the browser: 25 workstations recorded as 19 + 2 + 3 + 1, and an overlap is blocked", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const name = unique("Workstation");
  const group = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "equipment", name, tracking: "group", quantity: 25 });
  await mutate(local, "item.create", { labId: lab.id, kind: "equipment", name: unique("Projector"), tracking: "individual" });
  await local.dispose();

  await page.goto("/");
  // Every site has its own weekly report on Home, and other tests have made sites, so this one's link is chosen by its code.
  await page.getByRole("link", { name: new RegExp(`inspection for ${lab.code}$`) }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Weekly inspection" })).toBeVisible();
  await expect(page.getByTestId("progress")).toContainText("0 of 2 items checked (0 of 26 units)");

  const row = page.getByTestId("inspect-list").locator(`> li[data-item="${group.item.tag}"]`);
  await expect(row.getByTestId("result")).toContainText("Not checked this week");
  await row.getByRole("button", { name: /^Record/ }).click();

  const fill = async (index: number, quantity: string, condition: string, note?: string) => {
    const fieldset = row.getByRole("group", { name: `Group ${index}`, exact: true });
    await fieldset.getByLabel("How many units").fill(quantity);
    await fieldset.getByRole("radio", { name: condition, exact: true }).check();
    if (note) await fieldset.getByLabel(/Fault or note/).fill(note);
  };
  await fill(1, "19", "Working");
  await row.getByRole("button", { name: "Add a group in a different condition" }).click();
  await fill(2, "2", "Not working", "No power");
  await row.getByRole("button", { name: "Add a group in a different condition" }).click();
  await fill(3, "3", "Not working", "No display");
  await row.getByRole("button", { name: "Add a group in a different condition" }).click();
  await fill(4, "1", "Needs repair", "CMOS battery");
  await expect(row.getByTestId("group-total")).toHaveText("25 of 25 units accounted for");

  // One too many: the overlap is explained and cannot be saved.
  await fill(1, "20", "Working");
  await expect(row.getByTestId("group-total")).toContainText("These groups add up to 26, but there are only 25.");
  await expect(row.getByRole("button", { name: "Save result" })).toBeDisabled();
  await fill(1, "19", "Working");
  await row.getByRole("button", { name: "Save result" }).click();

  await expect(row.getByTestId("result")).toContainText("19 Working");
  await expect(row.getByTestId("result")).toContainText("2 Not working: No power");
  await expect(row.getByTestId("result")).toContainText("1 Needs repair: CMOS battery");
  await expect(page.getByTestId("progress")).toContainText("1 of 2 items checked (25 of 26 units), 1 with issues");

  const stored = await owner.query("select sum(quantity)::int total, count(*)::int groups from observations where item_id = $1 and superseded_at is null", [group.item.id]);
  expect(stored.rows[0]).toEqual({ total: 25, groups: 4 });
  await expectNoSidewaysScroll(page);
});

test("last week's results are shown as not checked, then confirmed unchanged in one action; a missing unit cannot be marked tested", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const good = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "equipment", name: unique("Good PC"), tracking: "individual" });
  const noisy = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "equipment", name: unique("Noisy PC"), tracking: "individual" });
  const fresh = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "tool", name: unique("New Meter"), tracking: "individual" });
  // Last week's results can only be recorded for equipment the lab had last week, so these two are dated back.
  await owner.query("update item_state_history set valid_from = now() - interval '60 days' where item_id = any($1::uuid[])", [[good.item.id, noisy.item.id]]);
  const earlier = await mutate<Opened>(local, "inspection.open", { labId: lab.id, weekEnding: lastFriday });
  await mutate(local, "inspection.observe", { expectedRevision: 0, inspectionId: earlier.inspection.id, itemId: good.item.id, groups: [{ quantity: 1, presence: "present", condition: "working" }] });
  await mutate(local, "inspection.observe", { expectedRevision: 0, inspectionId: earlier.inspection.id, itemId: noisy.item.id, groups: [{ quantity: 1, presence: "present", condition: "needs_repair", note: "Fan noise" }] });
  await local.dispose();

  await page.goto(`/labs/${lab.id}/week/${thisFriday}`);
  const rowOf = (tag: string) => page.getByTestId("inspect-list").locator(`> li[data-item="${tag}"]`);
  await expect(rowOf(noisy.item.tag).getByTestId("result")).toContainText("Not checked this week");
  await expect(rowOf(noisy.item.tag).getByTestId("result")).toContainText("Needs repair: Fan noise");
  await expect(rowOf(fresh.item.tag).getByTestId("result")).toContainText("No earlier result.");
  await expect(page.getByTestId("progress")).toContainText("0 of 3 items checked");
  // Only items with a complete earlier result can be confirmed.
  await expect(rowOf(fresh.item.tag).getByRole("checkbox")).toHaveCount(0);

  await page.getByRole("button", { name: "Select all 2 that can be confirmed" }).click();
  await page.getByRole("button", { name: "Confirm 2 unchanged" }).click();
  await expect(page.getByTestId("progress")).toContainText("2 of 3 items checked, 1 with issues");
  await expect(rowOf(good.item.tag).getByTestId("result")).toContainText("confirmed unchanged");

  // The new meter is missing: its condition is fixed at Not tested.
  await rowOf(fresh.item.tag).getByRole("button", { name: /^Record/ }).click();
  await rowOf(fresh.item.tag).getByRole("radio", { name: "Missing" }).check();
  await expect(rowOf(fresh.item.tag).getByRole("radio", { name: "Not tested" })).toBeChecked();
  await expect(rowOf(fresh.item.tag).getByRole("radio", { name: "Working", exact: true })).toBeDisabled();
  await rowOf(fresh.item.tag).getByRole("button", { name: "Save result" }).click();
  await expect(rowOf(fresh.item.tag).getByTestId("result")).toContainText("Missing");
  await expect(page.getByTestId("progress")).toContainText("3 of 3 items checked, 2 with issues");

  // Last week is unchanged by this week's confirmations.
  await page.getByRole("link", { name: "Previous week" }).click();
  // The new meter was added this week, so last week's list never included it.
  await expect(page.getByTestId("progress")).toContainText("2 of 2 items checked");
  const weeks = await owner.query(
    "select to_char(ins.week_ending, 'YYYY-MM-DD') w, count(*)::int n from observations o join inspections ins on ins.id = o.inspection_id where ins.lab_id = $1 and o.superseded_at is null group by 1 order by 1",
    [lab.id],
  );
  expect(weeks.rows).toEqual([{ w: lastFriday, n: 2 }, { w: thisFriday, n: 3 }]);
});

test("an item with units out starts with an On loan group, and recording them as present shows a warning", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const group = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "equipment", name: unique("Loan Laptop"), tracking: "group", quantity: 6 });
  await mutate(local, "checkout.create", { itemId: group.item.id, quantity: 2, recipientKind: "person", recipientName: "Class 4B" });
  await local.dispose();

  await page.goto(`/labs/${lab.id}/week/${thisFriday}`);
  const row = page.getByTestId("inspect-list").locator(`> li[data-item="${group.item.tag}"]`);
  await row.getByRole("button", { name: /^Record/ }).click();
  const first = row.getByRole("group", { name: "Group 1", exact: true });
  const second = row.getByRole("group", { name: "Group 2", exact: true });
  await expect(first.getByLabel("How many units")).toHaveValue("4");
  await expect(first.getByRole("radio", { checked: true })).toHaveCount(0);
  await first.getByRole("radio", { name: "Working", exact: true }).check();
  await expect(first.getByRole("radio", { name: "Present", exact: true })).toBeChecked();
  await expect(second.getByLabel("How many units")).toHaveValue("2");
  await expect(second.getByRole("radio", { name: "On loan", exact: true })).toBeChecked();
  await expect(row.getByTestId("group-total")).toHaveText("6 of 6 units accounted for");
  await expect(row.getByTestId("group-loan-warning-present")).toHaveCount(0);
  await expect(row.getByTestId("group-loan-warning-loaned")).toHaveCount(0);

  // Recording the loaned units as present: 6 present, but only 4 are in.
  await second.getByRole("radio", { name: "Present", exact: true }).check();
  await expect(row.getByTestId("group-loan-warning-present")).toContainText("2 checked out. Record them as On loan, or record their return first.");
  await expect(row.getByRole("button", { name: "Save result" })).toBeEnabled();

  // More on loan than were checked out.
  await second.getByRole("radio", { name: "On loan", exact: true }).check();
  await first.getByRole("radio", { name: "On loan", exact: true }).check();
  await expect(row.getByTestId("group-loan-warning-loaned")).toContainText("Only 2 checked out. Record the checkout, or correct this result.");
  await expect(row.getByTestId("group-loan-warning-present")).toHaveCount(0);
  await expect(row.getByRole("button", { name: "Save result" })).toBeEnabled();
});

test("a single asset that is checked out and recorded as present shows the warning", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const single = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "equipment", name: unique("Loan Scope"), tracking: "individual" });
  await mutate(local, "checkout.create", { itemId: single.item.id, quantity: 1, recipientKind: "person", recipientName: "Class 4B" });
  await local.dispose();

  await page.goto(`/labs/${lab.id}/week/${thisFriday}`);
  const row = page.getByTestId("inspect-list").locator(`> li[data-item="${single.item.tag}"]`);
  await row.getByRole("button", { name: /^Record/ }).click();
  await expect(row.getByRole("radio", { name: "On loan", exact: true })).toBeChecked();
  await expect(row.getByTestId("group-loan-warning-present")).toHaveCount(0);
  await row.getByRole("radio", { name: "Present", exact: true }).check();
  await expect(row.getByTestId("group-loan-warning-present")).toContainText("1 checked out. Record it as On loan, or record its return first.");
  await expect(row.getByRole("button", { name: "Save result" })).toBeEnabled();
});

test("an item with an earlier result and a new checkout starts unanswered, and can copy that result with the units out On loan", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const group = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "equipment", name: unique("Lent Tablet"), tracking: "group", quantity: 6 });
  await owner.query("update item_state_history set valid_from = now() - interval '60 days' where item_id = $1", [group.item.id]);
  const earlier = await mutate<Opened>(local, "inspection.open", { labId: lab.id, weekEnding: lastFriday });
  await mutate(local, "inspection.observe", { expectedRevision: 0, inspectionId: earlier.inspection.id, itemId: group.item.id, groups: [{ quantity: 6, presence: "present", condition: "working" }] });
  await mutate(local, "checkout.create", { itemId: group.item.id, quantity: 2, recipientKind: "person", recipientName: "Class 4B" });
  await local.dispose();

  await page.goto(`/labs/${lab.id}/week/${thisFriday}`);
  const row = page.getByTestId("inspect-list").locator(`> li[data-item="${group.item.tag}"]`);
  // Last week's result no longer matches the checkouts, so it cannot be confirmed unchanged.
  await expect(row.getByTestId("result")).toContainText("The number checked out has changed since this result. Record what you find now.");
  await expect(row.getByRole("checkbox")).toHaveCount(0);
  await row.getByRole("button", { name: /^Record/ }).click();
  const first = row.getByRole("group", { name: "Group 1", exact: true });
  const second = row.getByRole("group", { name: "Group 2", exact: true });
  await expect(first.getByLabel("How many units")).toHaveValue("4");
  await expect(first.getByRole("radio", { checked: true })).toHaveCount(0);
  await row.getByRole("button", { name: "Same as last time" }).click();
  await expect(first.getByRole("radio", { name: "Present", exact: true })).toBeChecked();
  await expect(first.getByRole("radio", { name: "Working", exact: true })).toBeChecked();
  await expect(second.getByLabel("How many units")).toHaveValue("2");
  await expect(second.getByRole("radio", { name: "On loan", exact: true })).toBeChecked();
  await expect(second.getByRole("radio", { name: "Not tested", exact: true })).toBeChecked();
  await expect(row.getByTestId("group-total")).toHaveText("6 of 6 units accounted for");
  await expect(row.getByTestId("group-loan-warning-present")).toHaveCount(0);
  await expect(row.getByTestId("group-loan-warning-loaned")).toHaveCount(0);
});

test("accessibility: the weekly inspection screen has no WCAG 2.2 AA violations that axe can detect", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const group = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "tool", name: unique("Axe Screwdriver"), tracking: "group", quantity: 6 });
  const pc = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "equipment", name: unique("Axe PC"), tracking: "individual" });
  const opened = await mutate<Opened>(local, "inspection.open", { labId: lab.id, weekEnding: thisFriday });
  await mutate(local, "inspection.observe", { expectedRevision: 0, inspectionId: opened.inspection.id, itemId: pc.item.id, groups: [{ quantity: 1, presence: "present", condition: "not_working", note: "No power" }] });
  await local.dispose();
  await page.goto(`/labs/${lab.id}/week/${thisFriday}`);
  await page.getByTestId("inspect-list").locator(`> li[data-item="${group.item.tag}"]`).getByRole("button", { name: /^Record/ }).click();
  await expect(page.getByTestId("group-total")).toBeVisible();
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(results.violations.map((v) => `${v.id} (${v.nodes.length}) ${v.nodes[0]?.html ?? ""}`)).toEqual([]);
  await expectNoSidewaysScroll(page);
});
