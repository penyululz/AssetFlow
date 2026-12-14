/**
 * Browser regression tests for failures diagnosed in LabReport 2.6.0.
 * Each runs against the production build, a real PostgreSQL 17 and the
 * restricted application role. Network faults are injected in the browser.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test, type Page, type Request } from "@playwright/test";
import { ADMIN, apiAs, createLab, createPlace, createStaff, fillRequired, ownerPool, SERVER_LOG, signIn, unique } from "./helpers";

const owner = ownerPool();
test.afterAll(async () => owner.end());

const itemCount = async (name: string) =>
  Number((await owner.query("select count(*) n from items i join item_names n on n.id = i.name_id where n.name = $1", [name])).rows[0].n);

async function technicianWithLab(playwright: { request: Parameters<typeof apiAs>[0] }, baseURL: string) {
  const admin = await apiAs(playwright.request, baseURL, ADMIN.login, ADMIN.password);
  const lab = await createLab(admin);
  const tech = await createStaff(playwright.request, baseURL, admin, "technician", [lab.id]);
  // The place exists beforehand, so the only save these tests see is the item's own.
  await createPlace(admin, lab.id, "Room 1");
  await admin.dispose();
  return { lab, tech };
}

function recordWrites(page: Page): Request[] {
  const writes: Request[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/mutate") writes.push(request);
  });
  return writes;
}

test("R1: pressing Enter in Item name saves the item", async ({ page, playwright, baseURL }) => {
  const { lab, tech } = await technicianWithLab(playwright, baseURL!);
  await signIn(page, tech.login, tech.password);
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  const name = unique("Enter Saves");
  await page.getByLabel("Item name").fill(name);
  await fillRequired(page);
  await page.getByLabel("Item name").press("Enter");
  await expect(page.getByTestId("saved-note")).toContainText(`${lab.code}-E-001`);
  expect(await itemCount(name)).toBe(1);
});

test("R2: with every read failing or hanging, Save item still saves, sends one write, and the item appears", async ({ page, playwright, baseURL }) => {
  const { lab, tech } = await technicianWithLab(playwright, baseURL!);
  await signIn(page, tech.login, tech.password);
  await page.goto("/inventory");
  await expect(page.getByText("No items yet.")).toBeVisible();

  // From here on: the change poll answers 500, and every other read never answers.
  await page.route("**/api/changes*", (route) => route.fulfill({ status: 500, contentType: "application/json", body: "{}" }));
  for (const pattern of ["**/api/inventory*", "**/api/names*", "**/api/home*"]) {
    await page.route(pattern, () => new Promise(() => undefined));
  }
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByTestId("poll-status")).toBeVisible();

  const writes = recordWrites(page);
  await page.getByRole("button", { name: "Add your first item" }).click();
  const save = page.getByRole("button", { name: "Save item", exact: true });
  await expect(save).toBeEnabled();
  const name = unique("Saved While Offline-ish");
  await page.getByLabel("Item name").fill(name);
  await fillRequired(page);
  await save.click();

  await expect(page.getByTestId("saved-note")).toContainText(`${lab.code}-E-001`);
  await expect(page.getByTestId("inventory").locator("tbody tr", { hasText: name })).toContainText(`${lab.code}-E-001`);
  expect(writes).toHaveLength(1);
  expect(await itemCount(name)).toBe(1);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("R4: the connection drops after the save committed; the page finds out what happened and one item exists", async ({ page, playwright, baseURL }) => {
  const { lab, tech } = await technicianWithLab(playwright, baseURL!);
  await signIn(page, tech.login, tech.password);
  await page.getByRole("button", { name: "Add item", exact: true }).click();

  let dropped = false;
  await page.route("**/api/mutate", async (route) => {
    if (dropped) return route.continue();
    dropped = true;
    await route.fetch(); // the host receives the request and commits it…
    await route.abort("connectionreset"); // …but the answer never reaches the browser
  });
  const writes = recordWrites(page);
  const name = unique("Reset After Commit");
  await page.getByLabel("Item name").fill(name);
  await fillRequired(page);
  await page.getByRole("button", { name: "Save item", exact: true }).click();

  await expect(page.getByTestId("saved-note")).toContainText(`Saved ${name}`);
  await expect(page.getByTestId("saved-note").locator(".tag")).toHaveText(`${lab.code}-E-001`);
  expect(dropped).toBe(true);
  expect(writes).toHaveLength(1);
  expect(await itemCount(name)).toBe(1);
});

test("R4: when even the follow-up check fails, Retry resends the same request and still one item exists", async ({ page, playwright, baseURL }) => {
  const { lab, tech } = await technicianWithLab(playwright, baseURL!);
  await signIn(page, tech.login, tech.password);
  await page.getByRole("button", { name: "Add item", exact: true }).click();

  let dropped = false;
  await page.route("**/api/mutate", async (route) => {
    if (dropped) return route.continue();
    dropped = true;
    await route.fetch();
    await route.abort("connectionreset");
  });
  let lookupFailed = false;
  await page.route("**/api/mutations/*", async (route) => {
    if (lookupFailed) return route.continue();
    lookupFailed = true;
    await route.abort("internetdisconnected");
  });

  const writes = recordWrites(page);
  const name = unique("Manual Retry");
  await page.getByLabel("Item name").fill(name);
  await fillRequired(page);
  await page.getByRole("button", { name: "Save item", exact: true }).click();

  await expect(page.getByTestId("error-summary")).toContainText("AssetFlow did not answer. Your item is not lost.");
  await expect(page.getByTestId("saved-note")).toHaveCount(0);
  await expect(page.getByLabel("Item name")).toHaveValue(name);
  expect(await itemCount(name)).toBe(1); // it was in fact saved; the page must not create a second one

  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByTestId("saved-note").locator(".tag")).toHaveText(`${lab.code}-E-001`);
  expect(writes).toHaveLength(2);
  expect(writes[0]!.postDataJSON().requestId).toBe(writes[1]!.postDataJSON().requestId);
  expect(await itemCount(name)).toBe(1);
});

test("R5: the session expires while typing; sign-in appears over the form, the entry survives and the save completes", async ({ page, playwright, baseURL }) => {
  const { lab, tech } = await technicianWithLab(playwright, baseURL!);
  await signIn(page, tech.login, tech.password);
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  const name = unique("Typed Before Expiry");
  // Let the name-suggestion read finish first, so the save is the request that finds the session gone.
  const suggestions = page.waitForResponse((response) => response.url().includes(`/api/names?q=${encodeURIComponent(name)}`));
  await page.getByLabel("Item name").fill(name);
  await suggestions;
  await fillRequired(page);
  await page.getByText("Optional details").click();
  const duplicateCheck = page.waitForResponse((response) => response.url().includes("/api/duplicates"));
  await page.getByLabel("Serial number").fill("SN-12345");
  await duplicateCheck; // the duplicate-serial hint is a read too; let it finish before the session ends

  // Hold the background poll so that the save itself is what meets the expired session.
  await page.route("**/api/changes*", () => new Promise(() => undefined));
  await owner.query("update sessions set expires_at = now() - interval '1 minute' where user_id = $1", [tech.id]);
  await page.getByRole("button", { name: "Save item", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: "Please sign in again" });
  await expect(dialog).toBeVisible();
  await expect(page.getByLabel("Item name")).toHaveValue(name);
  await expect(page.getByLabel("Serial number")).toHaveValue("SN-12345");
  expect(await itemCount(name)).toBe(0);

  await dialog.getByLabel("Password").fill(tech.password);
  await dialog.getByRole("button", { name: "Sign in" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("saved-note")).toContainText(`${lab.code}-E-001`);
  expect(await itemCount(name)).toBe(1);
  const serial = await owner.query("select serial from items i join item_names n on n.id = i.name_id where n.name = $1", [name]);
  expect(serial.rows[0].serial).toBe("SN-12345");
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("R5: a background refresh meets the expired session; the typed entry is still there after signing in", async ({ page, playwright, baseURL }) => {
  const { lab, tech } = await technicianWithLab(playwright, baseURL!);
  await signIn(page, tech.login, tech.password);
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  const name = unique("Typed Before Refresh");
  await page.getByLabel("Item name").fill(name);
  await fillRequired(page);

  await owner.query("update sessions set expires_at = now() - interval '1 minute' where user_id = $1", [tech.id]);
  await page.evaluate(() => window.dispatchEvent(new Event("focus"))); // the poll runs and gets 401

  const dialog = page.getByRole("dialog", { name: "Please sign in again" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Password").fill(tech.password);
  await dialog.getByRole("button", { name: "Sign in" }).click();
  await expect(dialog).toBeHidden();

  await expect(page.getByLabel("Item name")).toHaveValue(name);
  await page.getByRole("button", { name: "Save item", exact: true }).click();
  await expect(page.getByTestId("saved-note")).toContainText(`${lab.code}-E-001`);
  expect(await itemCount(name)).toBe(1);
});

test("R7: a technician with no labs is told who can fix it, and the administrator sees the flag on Home and Users", async ({ page, playwright, baseURL, browser }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const lab = await createLab(admin);
  const tech = await createStaff(playwright.request, baseURL!, admin, "technician");

  await signIn(page, tech.login, tech.password);
  await expect(page.getByRole("button", { name: "Add item", exact: true })).toBeDisabled();
  await expect(page.getByTestId("add-item-why")).toHaveText(`You have no site assigned. ${ADMIN.name} can assign you.`);

  const adminContext = await browser.newContext({ baseURL, viewport: page.viewportSize() });
  const adminPage = await adminContext.newPage();
  await signIn(adminPage, ADMIN.login, ADMIN.password);
  await expect(adminPage.getByTestId("no-labs-flag")).toContainText(tech.name);
  await adminPage.getByTestId("no-labs-flag").getByRole("link", { name: "Assign sites" }).click();
  const card = adminPage.getByTestId("users").locator("li", { hasText: tech.name });
  await expect(card.getByTestId("needs-labs")).toContainText("Technician has no sites");

  // One click opens the assignment, one tick and one save fix it.
  await card.getByRole("button", { name: "Assign sites" }).click();
  await card.getByLabel(new RegExp(lab.name)).check();
  await card.getByRole("button", { name: "Save sites" }).click();
  await expect(card.getByTestId("needs-labs")).toHaveCount(0);
  await adminContext.close();

  await page.reload();
  await expect(page.getByRole("button", { name: "Add item", exact: true })).toBeEnabled();
  await admin.dispose();
});

test("R7: an approver is told inventory is read-only", async ({ page, playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const approver = await createStaff(playwright.request, baseURL!, admin, "approver");
  await admin.dispose();
  await signIn(page, approver.login, approver.password);
  await expect(page.getByRole("button", { name: "Add item", exact: true })).toBeDisabled();
  await expect(page.getByTestId("add-item-why")).toHaveText(`Inventory is read-only for your role. ${ADMIN.name} can add items.`);
});

test("R8: an unexpected server error is HTTP 500 with a plain message and a reference ID that matches the server log", async ({ playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const lab = await createLab(admin);
  await owner.query("revoke insert on items from labreport_app");
  let response;
  try {
    response = await admin.post("/api/mutate", {
      data: { action: "item.create", requestId: randomUUID(), payload: { labId: lab.id, kind: "tool", name: unique("Fault"), tracking: "individual" } },
    });
  } finally {
    await owner.query("grant insert on items to labreport_app");
  }
  expect(response.status()).toBe(500);
  const raw = await response.text();
  const body = JSON.parse(raw) as { error: string; code: string; refId: string; issues: unknown[] };
  expect(body.code).toBe("INTERNAL");
  expect(body.error).toBe("Something went wrong in AssetFlow. Your entries are kept. Try again.");
  expect(body.refId).toMatch(/^ERR-[0-9A-F]{6}$/);
  expect(raw).not.toMatch(/permission denied|insert into|select |\bat \w+ \(|node_modules|\.ts:|\.js:/i);

  await expect.poll(() => readFileSync(SERVER_LOG, "utf8"), { timeout: 5_000 }).toContain(body.refId);
  const line = readFileSync(SERVER_LOG, "utf8").split("\n").find((entry) => entry.includes(body.refId))!;
  expect(line).toMatch(/permission denied/i);
  await admin.dispose();
});

test("HTTP statuses: 400 validation, 401 no session, 403 not assigned, 404 unknown request, 409 duplicate tag", async ({ playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const lab = await createLab(admin);
  const other = await createLab(admin);
  const tech = await createStaff(playwright.request, baseURL!, admin, "technician", [lab.id]);
  const techApi = await apiAs(playwright.request, baseURL!, tech.login, tech.password);
  const anonymous = await playwright.request.newContext({ baseURL });
  const post = (api: typeof admin, payload: unknown) => api.post("/api/mutate", { data: { action: "item.create", requestId: randomUUID(), payload } });
  const tag = `DUP-${randomUUID().slice(0, 8)}`;

  expect((await post(admin, { labId: lab.id, kind: "tool", name: "", tracking: "individual" })).status()).toBe(400);
  expect((await post(anonymous, { labId: lab.id, kind: "tool", name: "X", tracking: "individual" })).status()).toBe(401);
  expect((await post(techApi, { labId: other.id, kind: "tool", name: "X", tracking: "individual" })).status()).toBe(403);
  expect((await admin.get(`/api/mutations/${randomUUID()}`)).status()).toBe(404);
  expect((await post(admin, { labId: lab.id, kind: "tool", name: "Tagged", tracking: "individual", tag })).status()).toBe(200);
  const duplicate = await post(admin, { labId: lab.id, kind: "tool", name: "Tagged", tracking: "individual", tag: tag.toLowerCase() });
  expect(duplicate.status()).toBe(409);
  expect((await duplicate.json()).code).toBe("DUPLICATE_TAG");

  // a technician cannot read another lab's inventory by URL either
  expect((await techApi.get(`/api/inventory?lab=${other.id}`)).status()).toBe(403);
  expect((await techApi.get("/api/users")).status()).toBe(403);
  // a request from another site's page is refused
  const foreign = await admin.post("/api/mutate", { headers: { Origin: "https://evil.example" }, data: {} });
  expect(foreign.status()).toBe(403);
  await Promise.all([admin.dispose(), techApi.dispose(), anonymous.dispose()]);
});

test("a click on Add item made before the page's scripts have loaded still opens the panel", async ({ page, playwright, baseURL }) => {
  const { tech } = await technicianWithLab(playwright, baseURL!);
  await signIn(page, tech.login, tech.password);

  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/_next/static/**/*.js", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/", { waitUntil: "commit" });
  const button = page.getByRole("button", { name: "Add item", exact: true });
  await expect(button).toBeVisible();
  await button.click(); // the page is drawn but not yet interactive
  await expect(page.getByRole("dialog", { name: "Add item" })).toHaveCount(0);
  release();
  await expect(page.getByRole("dialog", { name: "Add item" })).toBeVisible();
  await expect(page.getByLabel("Item name")).toBeVisible();
});
