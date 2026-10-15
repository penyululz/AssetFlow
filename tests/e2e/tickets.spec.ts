import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, apiAs, createLab, createStaff, expectNoSidewaysScroll, mutate, unique } from "./helpers";

type Item = { item: { id: string; tag: string; version: number } };

/** Signs in through the form. A requester lands on Tickets, not on Home, so the shared helper does not fit. */
async function signInTo(page: Page, login: string, password: string, heading: RegExp) {
  await page.goto("/sign-in");
  await page.getByLabel("Login").fill(login);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
}

test("a requester raises a ticket about an asset, a technician handles it, and the requester confirms it; internal notes stay internal", async ({ page, browser, playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const lab = await createLab(admin);
  const tech = await createStaff(playwright.request, baseURL!, admin, "technician", [lab.id]);
  const asker = await createStaff(playwright.request, baseURL!, admin, "requester", [lab.id]);
  const printer = await mutate<Item>(admin, "item.create", { labId: lab.id, kind: "equipment", name: unique("Ticket printer"), tracking: "individual" });
  const subject = unique("Paper jam");

  // The requester: tickets only, on the screen and at the server.
  await signInTo(page, asker.login, asker.password, /^Tickets$/);
  await expect(page.getByRole("button", { name: "Add item", exact: true })).toHaveCount(0);
  await page.goto("/inventory");
  await expect(page).toHaveURL(/\/tickets$/);
  await page.goto(`/inventory/${printer.item.id}`);
  await expect(page).toHaveURL(/\/tickets$/);
  for (const path of ["/api/inventory", `/api/items/${printer.item.id}`, "/api/labs", "/api/issues", "/api/users", "/api/reference"]) {
    expect((await page.request.get(path)).status(), path).toBe(403);
  }
  const refused = await page.request.post("/api/mutate", { data: { action: "item.archive", requestId: crypto.randomUUID(), payload: { id: printer.item.id, expectedVersion: printer.item.version } } });
  expect(refused.status()).toBe(403);

  // An invalid ticket is refused and what was typed is kept.
  await page.getByTestId("new-ticket").click();
  const panel = page.getByTestId("new-ticket-panel");
  await panel.getByLabel("Subject").fill(subject);
  await panel.getByRole("button", { name: "Submit ticket" }).click();
  await expect(panel.getByTestId("error-summary")).toBeVisible();
  await expect(panel.getByLabel("Subject")).toHaveValue(subject);
  // A requester is not offered "Raised for": that is for staff entering a ticket on someone's behalf.
  await expect(panel.getByLabel(/Raised for/)).toHaveCount(0);
  await panel.getByLabel("Description").fill("No paper is stuck. It started after the tray was refilled.");
  await panel.getByLabel("Category").selectOption({ label: "Hardware" });
  await panel.getByLabel("Asset").fill(printer.item.tag);
  await panel.getByRole("button", { name: "Find asset" }).click();
  await panel.getByRole("button", { name: new RegExp(`^Choose ${printer.item.tag}`) }).click();
  await expect(panel.getByTestId("ticket-asset")).toContainText(printer.item.tag);
  await panel.getByRole("button", { name: "Submit ticket" }).click();
  await expect(page.getByTestId("toast")).toContainText(/Submitted TKT-\d{6}/);
  await page.getByRole("link", { name: subject }).click();
  await expect(page.getByRole("heading", { level: 1, name: subject })).toBeVisible();
  await expect(page.getByTestId("ticket-status").first()).toHaveText("New");
  // No support controls for the requester, and no link into the inventory.
  await expect(page.getByTestId("ticket-actions")).toHaveCount(0);
  await expect(page.getByTestId("ticket-assign")).toHaveCount(0);
  await expect(page.getByTestId("ticket-links")).toHaveCount(0);
  await expect(page.getByRole("link", { name: new RegExp(printer.item.tag) })).toHaveCount(0);
  const ticketUrl = page.url();

  // The technician, in their own browser.
  const staff = await browser.newContext({ baseURL, viewport: page.viewportSize() });
  const desk = await staff.newPage();
  await signInTo(desk, tech.login, tech.password, /Welcome/);
  await desk.goto("/tickets?view=unassigned");
  await desk.getByRole("link", { name: subject }).click();
  const actions = desk.getByTestId("ticket-actions");
  await actions.getByRole("button", { name: "Mark as triaged" }).click();
  await desk.getByTestId("ticket-step").getByRole("button", { name: "Mark as triaged" }).click();
  await expect(desk.getByTestId("ticket-status").first()).toHaveText("Triaged");
  await desk.getByTestId("ticket-assign").getByLabel("Assigned to").selectOption({ label: tech.name });
  await desk.getByTestId("ticket-assign").getByRole("button", { name: "Save assignment" }).click();
  await expect(desk.getByTestId("ticket-timeline")).toContainText(`Given to ${tech.name}`);
  await actions.getByRole("button", { name: "Start work" }).click();
  await desk.getByTestId("ticket-step").getByRole("button", { name: "Start work" }).click();
  await expect(desk.getByTestId("ticket-status").first()).toHaveText("In progress");

  const reply = desk.getByTestId("ticket-reply");
  await reply.getByRole("radio", { name: "Internal note" }).check();
  await reply.getByRole("textbox").fill("Likely the tray sensor again. Do not mention the recall.");
  await reply.getByRole("button", { name: "Save internal note" }).click();
  await expect(desk.getByTestId("ticket-comments")).toContainText("not shown to the requester");
  await reply.getByRole("radio", { name: "Reply to requester" }).check();
  await reply.getByRole("textbox").fill("Someone will look at the tray this afternoon.");
  await reply.getByRole("button", { name: "Send reply" }).click();
  await expect(desk.getByTestId("ticket-comments")).toContainText("this afternoon");

  // Resolving needs a summary.
  await actions.getByRole("button", { name: "Resolve" }).click();
  await desk.getByTestId("ticket-step").getByRole("button", { name: "Resolve" }).click();
  await expect(desk.getByTestId("ticket-step").getByRole("alert")).toBeVisible();
  await desk.getByTestId("ticket-step").getByLabel("What was done").fill("Sensor replaced and test pages printed.");
  await desk.getByTestId("ticket-step").getByRole("button", { name: "Resolve" }).click();
  await expect(desk.getByTestId("resolution")).toContainText("Sensor replaced");
  // Support waits for the requester: it cannot confirm for them.
  await expect(actions.getByRole("button", { name: /Confirm|Close ticket/ })).toHaveCount(0);
  await staff.close();

  // Back with the requester: the reply and the resolution, never the note; then they confirm.
  await page.goto(ticketUrl);
  await expect(page.getByTestId("ticket-comments")).toContainText("this afternoon");
  await expect(page.locator("main")).not.toContainText("recall");
  await expect(page.locator("main")).not.toContainText("Internal note");
  await expect(page.getByTestId("resolution")).toContainText("Sensor replaced");
  await page.goto("/notifications");
  await expect(page.getByTestId("notifications")).toContainText("New reply on TKT-");
  await expect(page.getByTestId("notifications")).toContainText("was resolved");
  await expect(page.locator("main")).not.toContainText("recall");
  await page.goto(ticketUrl);
  await page.getByTestId("ticket-actions").getByRole("button", { name: "Confirm it is resolved" }).click();
  await page.getByTestId("ticket-close").getByRole("button", { name: "Confirm and close" }).click();
  await expect(page.getByTestId("ticket-status").first()).toHaveText("Closed");
  await expectNoSidewaysScroll(page);

  // None of it touched the asset.
  const after = await admin.get(`/api/items/${printer.item.id}`);
  expect(((await after.json()) as { version: number }).version).toBe(printer.item.version);
  await admin.dispose();
});

test("accessibility: the ticket list, the New ticket panel and a ticket have no WCAG 2.2 AA violations that axe can detect", async ({ page, playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const lab = await createLab(admin);
  const tech = await createStaff(playwright.request, baseURL!, admin, "technician", [lab.id]);
  const categories = (await (await admin.get("/api/tickets/options")).json()) as { categories: { id: string }[] };
  const made = await mutate<{ ticket: { id: string } }>(admin, "ticket.create", { subject: unique("Axe ticket"), description: "For the accessibility scan.", categoryId: categories.categories[0]!.id, labId: lab.id });
  await mutate(admin, "ticket.comment", { ticketId: made.ticket.id, body: "A note for staff.", internal: true });
  await admin.dispose();
  const scan = async (label: string) => {
    // The New ticket panel fades in over 160 ms. Scanning mid-fade measures blended colours (the Submit button read
    // 4.34:1 instead of its real 4.67:1), so wait for every finite animation to finish first.
    await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished)));
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations.map((v) => `${label}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.html ?? ""}`)).toEqual([]);
  };
  await signInTo(page, tech.login, tech.password, /Welcome/);
  await page.goto("/tickets");
  await expect(page.getByTestId("tickets")).toBeVisible();
  await scan("ticket list");
  await expectNoSidewaysScroll(page);
  await page.getByTestId("new-ticket").click();
  await expect(page.getByTestId("new-ticket-panel").getByLabel("Subject")).toBeVisible();
  await scan("new ticket panel");
  await page.keyboard.press("Escape");
  await page.goto(`/tickets/${made.ticket.id}`);
  await expect(page.getByTestId("ticket-comments")).toContainText("not shown to the requester");
  await scan("ticket");
  await page.getByTestId("ticket-reply").getByRole("radio", { name: "Internal note" }).check();
  await scan("internal note form");
  await expectNoSidewaysScroll(page);
});
