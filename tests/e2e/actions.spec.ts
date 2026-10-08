import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { ADMIN, apiAs, createLab, createStaff, expectNoSidewaysScroll, mutate, ownerPool, signIn, unique } from "./helpers";

const owner = ownerPool();
test.afterAll(async () => owner.end());
type Item = { item: { id: string; tag: string } };

test("an issue is reported, work is ordered, blocked, tested and completed; the issue stays open until it is resolved separately", async ({ page, playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const lab = await createLab(admin);
  const tech = await createStaff(playwright.request, baseURL!, admin, "technician", [lab.id]);
  const name = unique("Faulty Laptop");
  const pc = await mutate<Item>(admin, "item.create", { labId: lab.id, kind: "equipment", name, tracking: "individual" });
  await admin.dispose();

  await signIn(page, tech.login, tech.password);
  await page.goto(`/inventory/${pc.item.id}`);
  await page.getByRole("tab", { name: "Issues and work" }).click();
  await expect(page.getByText("No issues recorded for this item.")).toBeVisible();

  // Report the issue: two types can apply at once.
  await page.getByRole("button", { name: "Report an issue" }).click();
  await page.getByLabel("What is wrong?").fill("Battery will not charge");
  await page.getByRole("checkbox", { name: "Battery Issue" }).check();
  await page.getByRole("checkbox", { name: "Power Issue" }).check();
  await expect(page.getByRole("checkbox", { name: "No Issue" })).toHaveCount(0);
  await page.getByRole("button", { name: "Record issue" }).click();
  const issue = page.getByTestId("issues").locator("> li").first();
  await expect(issue).toContainText("Battery will not charge");
  await expect(issue).toContainText("Power Issue, Battery Issue");
  await expect(issue).toContainText("Open");

  // Order the work from the issue.
  await issue.getByRole("button", { name: /^Create a work order for ISS-/ }).click();
  await page.getByLabel("What needs doing?").fill("Replace the battery");
  await page.getByRole("checkbox", { name: "Needs Parts Replacement" }).check();
  await page.getByLabel("Priority").selectOption({ label: "High" });
  await page.getByLabel("A test result is needed before this can be completed").check();
  await page.getByRole("button", { name: "Create work order" }).click();
  const order = page.getByTestId("work-orders").locator("> li").first();
  await expect(order).toContainText("Replace the battery");
  await expect(order).toContainText("High priority");
  await expect(order).toContainText("Pending");
  // Completing straight from Pending is not offered.
  await expect(order.getByRole("button", { name: "Complete" })).toHaveCount(0);

  // Waiting for parts needs to say which parts.
  await order.getByRole("button", { name: "Waiting for Parts" }).click();
  await order.getByRole("button", { name: "Set to Waiting for Parts" }).click();
  await expect(order.getByRole("alert")).toContainText("Say which parts it is waiting for.");
  await order.getByLabel("Which parts is it waiting for").fill("Battery on order, PO 4471");
  await order.getByRole("button", { name: "Set to Waiting for Parts" }).click();
  await expect(order).toContainText("Waiting for Parts: Battery on order, PO 4471");

  await order.getByRole("button", { name: "In Progress" }).click();
  await order.getByRole("button", { name: "Set to In Progress" }).click();
  await expect(order.getByRole("button", { name: "Complete" })).toBeVisible();

  // Completion needs what was done, the outcome and, for this order, a test result.
  await order.getByRole("button", { name: "Complete" }).click();
  await order.getByLabel("What was done").fill("New battery fitted");
  await order.getByLabel("Outcome").fill("Repaired");
  await order.getByRole("button", { name: "Complete work order" }).click();
  await expect(order.getByRole("alert")).toContainText("This work needs a test result before it can be completed.");
  await order.getByLabel(/^Test result/).fill("Charges to 100% and holds for 3 hours");
  await order.getByRole("button", { name: "Complete work order" }).click();
  await expect(order).toContainText("Completed");
  await expect(order).toContainText("Outcome: Repaired");

  // The job is done; the issue is still open until someone records that it is resolved.
  await expect(issue).toContainText("Open");
  const state = await owner.query("select s.status, i.lifecycle from issues s join items i on i.id = s.item_id where s.item_id = $1", [pc.item.id]);
  expect(state.rows[0]).toEqual({ status: "open", lifecycle: "active" });
  await issue.getByRole("button", { name: /^Record a resolution for ISS-/ }).click();
  await issue.getByLabel("What was done, and how it was checked").fill("Battery replaced and retested");
  await issue.getByRole("button", { name: "Record resolution" }).click();
  await expect(issue).toContainText("Resolved");

  // The Actions screen lists the same work; a finished order appears when "Open only" is off.
  await page.goto("/actions");
  await expect(page.getByTestId("issue-summary")).toContainText("open");
  await expect(page.getByTestId("work-orders").locator("> li", { hasText: "Replace the battery" })).toHaveCount(0);
  await page.getByLabel("Open only").uncheck();
  const listed = page.getByTestId("work-orders").locator("> li", { hasText: "Replace the battery" });
  await expect(listed).toContainText(name);
  await listed.getByRole("button", { name: "Reopen" }).click();
  await listed.getByLabel("Why is it being reopened?").fill("Battery failing again");
  await listed.getByRole("button", { name: "Reopen work order" }).click();
  await expect(listed).toContainText("In Progress");
});

test("accessibility: Actions and an item's Issues and work tab have no WCAG 2.2 AA violations that axe can detect", async ({ page, playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const lab = await createLab(admin);
  const pc = await mutate<Item>(admin, "item.create", { labId: lab.id, kind: "equipment", name: unique("Axe Issue PC"), tracking: "individual" });
  const reference = await (await admin.get("/api/reference?field=issue_types,required_actions,priority")).json();
  const opt = (key: string) => reference.options.find((option: { seedKey: string; id: string }) => option.seedKey === key).id;
  const made = await mutate<{ issue: { id: string } }>(admin, "issue.create", { itemId: pc.item.id, summary: "No display", issueTypeIds: [opt("issue_types.display_issue")], affectedQuantity: 1 });
  await mutate(admin, "workorder.create", { itemId: pc.item.id, issueId: made.issue.id, title: "Check the panel cable", actionIds: [opt("required_actions.needs_inspection")], priorityId: opt("priority.critical"), dueDate: "2026-01-02" });
  await admin.dispose();
  await signIn(page, ADMIN.login, ADMIN.password);
  const scan = async (label: string) => {
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations.map((v) => `${label}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.html ?? ""}`)).toEqual([]);
  };
  await page.goto("/actions");
  await expect(page.getByTestId("work-orders")).toBeVisible();
  await expect(page.getByTestId("work-orders")).toContainText("Overdue");
  await scan("actions");
  await expectNoSidewaysScroll(page);
  await page.goto(`/inventory/${pc.item.id}?tab=work`);
  await expect(page.getByTestId("issues")).toBeVisible();
  await page.getByRole("button", { name: "Report an issue" }).click();
  await scan("item issues and work with the report form");
  await page.locator("form", { hasText: "Report an issue with" }).getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "New work order" }).click();
  await scan("new work order form");
});
