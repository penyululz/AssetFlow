import { expect, test } from "@playwright/test";
import { fridayOnOrAfter, previousFriday, todayIn } from "../../lib/domain/weeks";
import { ADMIN, apiAs, createLab, createStaff, mutate, ownerPool, signIn, unique } from "./helpers";

type Item = { item: { id: string; tag: string } };
const friday = fridayOnOrAfter(todayIn());

test("the weekly report is completed step by step, unsaved answers survive moving between steps, and it is submitted, approved, exported and rolled into a period report", async ({ page, playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const lab = await createLab(admin);
  const tech = await createStaff(playwright.request, baseURL!, admin, "technician", [lab.id]);
  const projector = await mutate<Item>(admin, "item.create", { labId: lab.id, kind: "equipment", name: unique("Projector"), tracking: "individual" });
  await mutate(admin, "checklist.saveTemplate", { name: "Weekly lab checklist", labId: lab.id, items: [{ text: "Gas taps closed" }, { text: "Benches clear" }] });

  await signIn(page, tech.login, tech.password);
  await page.goto(`/labs/${lab.id}/week/${friday}`);
  const steps = page.getByRole("navigation", { name: "Steps of the weekly report" });
  const step = (name: string) => steps.getByRole("button", { name });

  // Step 1: record the one item.
  const row = page.getByTestId("inspect-list").locator(`> li[data-item="${projector.item.tag}"]`);
  await row.getByRole("button", { name: /^Record/ }).click();
  await row.getByRole("button", { name: "Save result" }).click();
  await expect(page.getByTestId("progress")).toContainText("1 of 1 items checked");

  // Step 3: an answer that is typed but not saved is still there after visiting another step.
  await step("Checklists").click();
  const checks = page.getByTestId("checklist").locator("> li");
  await checks.nth(0).getByRole("radio", { name: "Fail" }).check();
  await checks.nth(0).getByLabel("What failed").fill("Tap 4 left open");
  await expect(checks.nth(0)).toContainText("Not saved yet");
  await step("Maintenance and incidents").click();
  await expect(page.getByRole("heading", { name: "Maintenance and incidents" })).toBeVisible();
  await step("Checklists").click();
  await expect(checks.nth(0).getByLabel("What failed")).toHaveValue("Tap 4 left open");
  await expect(checks.nth(0)).toContainText("Not saved yet");
  await checks.nth(0).getByRole("button", { name: "Save answer" }).click();
  await expect(checks.nth(0)).toContainText("Saved.");
  await checks.nth(1).getByRole("radio", { name: "Pass" }).check();
  await expect(checks.nth(1)).toContainText("Saved.");
  await expect(page.getByTestId("checklist-progress")).toContainText("2 of 2 answered");

  // Step 2: nothing happened this week, and that is said explicitly.
  await step("Maintenance and incidents").click();
  // The box shows what the host has stored, so it is ticked once the save has come back.
  const nothing = page.getByLabel("I confirm there was no maintenance and no incident to report this week");
  await nothing.click();
  await expect(nothing).toBeChecked();

  // Step 4: preview and submit.
  await step("Preview and submit").click();
  await expect(page.getByText("Everything needed is in place.")).toBeVisible();
  await page.getByRole("button", { name: "Submit for review" }).click();
  await expect(page.getByTestId("week-status")).toContainText("Waiting for review");

  // An administrator approves it; the stored report can be downloaded in both formats.
  const current = (await (await admin.get(`/api/labs/${lab.id}/week/${friday}/report`)).json()) as { report: { inspection: { id: string; version: number } } };
  await mutate(admin, "inspection.review", { inspectionId: current.report.inspection.id, expectedVersion: current.report.inspection.version, decision: "approved", comment: "Thanks" });
  await page.goto(`/reports/${current.report.inspection.id}`);
  await expect(page.getByTestId("report")).toContainText("Gas taps closed");
  for (const [label, type] of [["Download PDF", "application/pdf"], ["Download Excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]] as const) {
    const href = await page.getByRole("link", { name: label }).getAttribute("href");
    const file = await page.request.get(href!);
    expect(file.status()).toBe(200);
    expect(file.headers()["content-type"]).toBe(type);
    expect((await file.body()).length).toBeGreaterThan(1500);
  }

  // The period report for this month counts the approved week and reconciles to nothing open.
  await page.goto("/reports");
  const form = page.getByTestId("period-form");
  await form.getByLabel("Site").selectOption(lab.id);
  await form.getByLabel("First day").fill(`${friday.slice(0, 8)}01`);
  await form.getByLabel("Last day").fill(friday);
  await form.getByRole("button", { name: "Show period report" }).click();
  await expect(page.getByTestId("period-report")).toBeVisible();
  await expect(page.getByTestId("period-weeks-table")).toContainText("Approved");
  await expect(page.getByTestId("issue-balance")).toContainText("open at the end 0");
  const excel = await page.request.get(`/api/reports/period/export?lab=${lab.id}&from=${friday.slice(0, 8)}01&to=${friday}&format=xlsx`);
  expect(excel.status()).toBe(200);

  // A technician cannot read checklist administration through the API.
  const own = await apiAs(playwright.request, baseURL!, tech.login, tech.password);
  expect((await own.get("/api/checklists")).status()).toBe(403);
  await own.dispose();
  await admin.dispose();
});

test("a work order's status is moved on from step 2 of the weekly report, with the same rules as Issues and work orders", async ({ page, playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const lab = await createLab(admin);
  const tech = await createStaff(playwright.request, baseURL!, admin, "technician", [lab.id]);
  const pc = await mutate<Item>(admin, "item.create", { labId: lab.id, kind: "equipment", name: unique("Panel PC"), tracking: "individual" });
  const owner = ownerPool();
  const opt = Object.fromEntries((await owner.query("select seed_key, id from ref_options where seed_key in ('required_actions.needs_inspection', 'priority.high')")).rows.map((row) => [row.seed_key, row.id]));
  const title = unique("Check the panel cable");
  await mutate(admin, "workorder.create", { itemId: pc.item.id, title, actionIds: [opt["required_actions.needs_inspection"]], priorityId: opt["priority.high"] });
  await admin.dispose();

  await signIn(page, tech.login, tech.password);
  await page.goto(`/labs/${lab.id}/week/${friday}`);
  await page.getByRole("navigation", { name: "Steps of the weekly report" }).getByRole("button", { name: "Maintenance and incidents" }).click();
  const order = page.getByTestId("step2-work-orders").locator("> li", { hasText: title });
  await expect(order).toContainText("High priority, Pending");
  // Completing straight from Pending is not offered here either.
  await expect(order.getByRole("button", { name: "Complete" })).toHaveCount(0);

  await order.getByRole("button", { name: "In Progress" }).click();
  await order.getByRole("button", { name: "Set to In Progress" }).click();
  await expect(page.getByTestId("toast")).toContainText("is now In Progress");
  await expect(order).toContainText("High priority, In Progress");

  // Waiting for approval needs to say whose.
  await order.getByRole("button", { name: "Waiting for Approval" }).click();
  await order.getByRole("button", { name: "Set to Waiting for Approval" }).click();
  await expect(order.getByRole("alert")).toContainText("Say whose approval it is waiting for.");
  await order.getByLabel("Whose approval is it waiting for").fill("Head of department");
  await order.getByRole("button", { name: "Set to Waiting for Approval" }).click();
  await expect(order).toContainText("High priority, Waiting for Approval");
  // Still on the weekly report, and the change is the real one.
  await expect(page.getByRole("heading", { name: "Maintenance and incidents" })).toBeVisible();
  const stored = await owner.query("select s.seed_key, w.hold_reason from work_orders w join ref_options s on s.id = w.status_id where w.title = $1", [title]);
  await owner.end();
  expect(stored.rows[0]).toEqual({ seed_key: "work_status.waiting_for_approval", hold_reason: "Head of department" });
});

test("a week where nothing was touched is submitted with last week's results carried over and marked as not re-checked", async ({ page, playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const lab = await createLab(admin);
  const tech = await createStaff(playwright.request, baseURL!, admin, "technician", [lab.id]);
  const pc = await mutate<Item>(admin, "item.create", { labId: lab.id, kind: "equipment", name: unique("Faulty PC"), tracking: "individual" });
  // Last week's result can only be recorded for equipment the site had last week, so the PC is dated back.
  const owner = ownerPool();
  await owner.query("update item_state_history set valid_from = now() - interval '60 days' where item_id = $1", [pc.item.id]);
  const powerIssue = (await owner.query("select id from ref_options where seed_key = 'issue_types.power_issue'")).rows[0].id as string;
  await owner.end();
  const lastFriday = previousFriday(friday);
  const earlier = await mutate<{ inspection: { id: string } }>(admin, "inspection.open", { labId: lab.id, weekEnding: lastFriday });
  await mutate(admin, "inspection.observe", { expectedRevision: 0, inspectionId: earlier.inspection.id, itemId: pc.item.id, groups: [{ quantity: 1, presence: "present", condition: "needs_repair", note: "Fan noise" }] });
  await mutate(admin, "issue.create", { itemId: pc.item.id, summary: "Fan noise", issueTypeIds: [powerIssue], affectedQuantity: 1, firstIdentified: lastFriday });
  // This week: only the checklist is answered; the PC is not touched.
  await mutate(admin, "checklist.saveTemplate", { name: "Carry checklist", labId: lab.id, items: [{ text: "Room locked" }] });
  const week = await mutate<{ inspection: { id: string } }>(admin, "inspection.open", { labId: lab.id, weekEnding: friday });
  const shown = (await (await admin.get(`/api/labs/${lab.id}/week/${friday}/report`)).json()) as { report: { checklist: { templateId: string } } };
  await mutate(admin, "inspection.answer", { inspectionId: week.inspection.id, templateId: shown.report.checklist.templateId, itemKey: "c1", expectedVersion: 0, result: "pass", note: null });
  await admin.dispose();

  await signIn(page, tech.login, tech.password);
  await page.goto(`/labs/${lab.id}/week/${friday}`);
  const row = page.getByTestId("inspect-list").locator(`> li[data-item="${pc.item.tag}"]`);
  await expect(row.getByTestId("result")).toContainText("Not checked this week");
  await expect(row.getByTestId("result")).toContainText("If it is not checked before the week is submitted, this result is carried over and marked as not re-checked.");

  await page.getByRole("navigation", { name: "Steps of the weekly report" }).getByRole("button", { name: "Preview and submit" }).click();
  await expect(page.getByText("Everything needed is in place.")).toBeVisible();
  const report = page.getByTestId("report");
  await expect(report).toContainText("Carried over from the last check, not re-checked this week.");
  await expect(report).toContainText("(carried over, not re-checked)");
  await expect(page.getByText("1 item was not checked this week. Its last result is carried over and marked as not re-checked.")).toBeVisible();
  await page.getByRole("button", { name: "Submit for review" }).click();
  await expect(page.getByTestId("week-status")).toContainText("Waiting for review");

  await page.getByRole("navigation", { name: "Steps of the weekly report" }).getByRole("button", { name: /Inspect/ }).click();
  await expect(row.getByTestId("result")).toContainText("carried over when the week was submitted, not re-checked");
});