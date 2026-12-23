/** Opens every standalone page, with and without data, on a wide screen, a tablet and a phone. See helpers/page-audit.ts. */
import { expect, test } from "@playwright/test";
import { audit } from "../helpers/page-audit";
import { api, createLab, createPlace, mutate, ownerPool } from "./helpers";

test("every standalone page is ready for a customer", async ({ page, playwright, baseURL }, info) => {
  test.skip(info.project.name !== "desktop-1280", "the test sets its own sizes");
  test.setTimeout(420_000);
  const looking = await audit(page, "standalone");
  for (const route of ["/", "/inventory", "/checkouts", "/reports", "/transfers", "/purchases", "/licences", "/maintenance", "/audits"]) await looking.open(route + "?empty=1");
  const client = await api(playwright.request, baseURL!);
  const lab = await createLab(client, "Main office"), other = await createLab(client, "Branch store");
  const room = await createPlace(client, lab.id, "Room A");
  const add = async (name: string, more = {}) => (await mutate<{ item: { id: string; version: number } }>(client, "item.create", { labId: lab.id, name, kind: "equipment", tracking: "individual", ...more })).item;
  const laptop = await add("Dell Latitude 5420", { placeId: room.id }), projector = await add("Epson EB-X49");
  const router = await add("Cisco Catalyst 1000");
  await add("Printer paper", { kind: "supply", quantity: 12, stockUnit: "reams" });
  await mutate(client, "person.create", { name: "Nadia Rahman", department: "Finance" });
  const db = ownerPool();
  const priority = (await db.query("select id from ref_options where seed_key='priority.high'")).rows[0]?.id;
  const active = (await db.query("select id from ref_options where seed_key='lifecycle_status.active'")).rows[0]?.id;
  await mutate(client, "workorder.create", { itemId: projector.id, title: "Lamp needs replacing", priorityId: priority, quantity: 1, maintenanceTypeId: (await db.query("select id from ref_options where seed_key like 'maintenance_type.%' order by seed_key limit 1")).rows[0]?.id });
  await mutate(client, "purchase.request", { labId: lab.id, description: "Projector lamp", quantity: 1 });
  await mutate(client, "licence.create", { name: "Office suite", labId: lab.id, seats: 10, facets: { lifecycle_status: active } });
  await mutate(client, "transfer.dispatch", { fromLabId: lab.id, toLabId: other.id, lines: [{ itemId: router.id }] });
  await mutate(client, "checkout.create", { itemId: laptop.id, quantity: 1, recipientKind: "person", recipientName: "Nadia Rahman" });
  const count = (await mutate<{ audit: { id: string } }>(client, "audit.start", { labId: lab.id })).audit.id;
  await db.end();
  await client.dispose();
  const list = ["/", "/inventory", "/inventory?view=stock", "/inventory?scan=1", "/inventory/" + laptop.id, "/labs", "/labs?view=sites", "/labs?view=inspections", "/labs?view=review", "/labs?view=checklist", "/labs?view=manage",
    "/maintenance", "/checkouts", "/transfers", "/purchases", "/licences", "/reports", "/reports/period", "/audits", "/audits/" + count, "/actions", "/notifications", "/import",
    "/people", "/places", "/reference", "/checklists", "/custom-fields", "/settings", "/settings?view=local", "/settings?view=protection", "/settings?view=defaults", ...["history", "drive", "options", "details", "pause", "disconnect", "change", "upload"].map((part) => "/settings?backups=" + part)];
  for (const route of list) await looking.open(route);
  await page.goto("/inventory/" + laptop.id);
  await page.getByRole("tab").first().waitFor();
  for (const tab of await page.getByRole("tab").allInnerTexts()) {
    looking.at("asset " + tab);
    await page.getByRole("tab", { name: tab, exact: true }).click();
    await looking.look("asset-" + tab.toLowerCase().replace(/\W+/g, "-"));
  }
  for (const [name, button] of [["menu", "All tools"], ["help", "Help centre"], ["search", "Search assets or screens"], ["add", "Add asset"]] as const) {
    await page.goto("/");
    looking.at(name);
    await page.getByRole("button", { name: button }).first().click();
    await looking.look("open-" + name);
  }
  expect(await looking.finish(list.length)).toEqual([]);
});
