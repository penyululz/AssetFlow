/**
 * Browser regression tests for failures diagnosed in LabReport 2.6.0.
 * Each runs against the production build, a real PostgreSQL 17 and the
 * restricted application role. Network faults are injected in the browser.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test, type Page, type Request } from "@playwright/test";
import { api, createLab, createPlace, fillRequired, ownerPool, SERVER_LOG, unique } from "./helpers";

const owner = ownerPool();
test.afterAll(async () => owner.end());

const itemCount = async (name: string) =>
  Number((await owner.query("select count(*) n from items i join item_names n on n.id = i.name_id where n.name = $1", [name])).rows[0].n);

async function siteWithPlace(playwright: { request: Parameters<typeof api>[0] }, baseURL: string) {
  const local = await api(playwright.request, baseURL);
  const lab = await createLab(local);
  // The place exists beforehand, so the only save these tests see is the item's own.
  await createPlace(local, lab.id, "Room 1");
  await local.dispose();
  return { lab };
}

function recordWrites(page: Page): Request[] {
  const writes: Request[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/mutate") writes.push(request);
  });
  return writes;
}

test("R1: pressing Enter in Item name saves the item", async ({ page, playwright, baseURL }) => {
  const { lab } = await siteWithPlace(playwright, baseURL!);
  await page.goto("/");
  await page.getByRole("button", { name: "Add asset", exact: true }).click();
  const name = unique("Enter Saves");
  await page.getByLabel("Item name").fill(name);
  await fillRequired(page, "Room 1", undefined, lab.id);
  await page.getByLabel("Item name").press("Enter");
  await expect(page.getByTestId("saved-note")).toContainText(`${lab.code}-E-001`);
  expect(await itemCount(name)).toBe(1);
});

test("R2: with every read failing or hanging, Save item still saves, sends one write, and the item appears", async ({ page, playwright, baseURL }) => {
  const { lab } = await siteWithPlace(playwright, baseURL!);
  await page.goto("/inventory");
  await expect(page.getByTestId("inventory")).toBeVisible(); // the list is already drawn; the reads below fail after this

  // From here on: the change poll answers 500, and every other read never answers.
  await page.route("**/api/changes*", (route) => route.fulfill({ status: 500, contentType: "application/json", body: "{}" }));
  for (const pattern of ["**/api/inventory*", "**/api/names*", "**/api/home*"]) {
    await page.route(pattern, () => new Promise(() => undefined));
  }
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByTestId("poll-status")).toBeVisible();

  const writes = recordWrites(page);
  await page.getByRole("button", { name: "Add asset", exact: true }).click();
  const save = page.getByRole("button", { name: "Save asset", exact: true });
  await expect(save).toBeEnabled();
  const name = unique("Saved While Offline-ish");
  await page.getByLabel("Item name").fill(name);
  await fillRequired(page, "Room 1", undefined, lab.id);
  await save.click();

  await expect(page.getByTestId("saved-note")).toContainText(`${lab.code}-E-001`);
  await expect(page.getByTestId("inventory").locator("tbody tr", { hasText: name })).toContainText(`${lab.code}-E-001`);
  expect(writes).toHaveLength(1);
  expect(await itemCount(name)).toBe(1);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("R4: the connection drops after the save committed; the page finds out what happened and one item exists", async ({ page, playwright, baseURL }) => {
  const { lab } = await siteWithPlace(playwright, baseURL!);
  await page.goto("/");
  await page.getByRole("button", { name: "Add asset", exact: true }).click();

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
  await fillRequired(page, "Room 1", undefined, lab.id);
  await page.getByRole("button", { name: "Save asset", exact: true }).click();

  await expect(page.getByTestId("saved-note")).toContainText(`Saved ${name}`);
  await expect(page.getByTestId("saved-note").locator(".tag")).toHaveText(`${lab.code}-E-001`);
  expect(dropped).toBe(true);
  expect(writes).toHaveLength(1);
  expect(await itemCount(name)).toBe(1);
});

test("R4: when even the follow-up check fails, Retry resends the same request and still one item exists", async ({ page, playwright, baseURL }) => {
  const { lab } = await siteWithPlace(playwright, baseURL!);
  await page.goto("/");
  await page.getByRole("button", { name: "Add asset", exact: true }).click();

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
  await fillRequired(page, "Room 1", undefined, lab.id);
  await page.getByRole("button", { name: "Save asset", exact: true }).click();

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

test("R8: an unexpected server error is HTTP 500 with a plain message and a reference ID that matches the server log", async ({ playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  await owner.query("revoke insert on items from labreport_app");
  let response;
  try {
    response = await local.post("/api/mutate", {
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
  await local.dispose();
});

test("HTTP statuses: 400 validation, 404 unknown request, 409 duplicate tag, 403 a request from another site's page", async ({ playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local);
  const post = (context: typeof local, payload: unknown) => context.post("/api/mutate", { data: { action: "item.create", requestId: randomUUID(), payload } });
  const tag = `DUP-${randomUUID().slice(0, 8)}`;

  expect((await post(local, { labId: lab.id, kind: "tool", name: "", tracking: "individual" })).status()).toBe(400);
  expect((await local.get(`/api/mutations/${randomUUID()}`)).status()).toBe(404);
  expect((await post(local, { labId: lab.id, kind: "tool", name: "Tagged", tracking: "individual", tag })).status()).toBe(200);
  const duplicate = await post(local, { labId: lab.id, kind: "tool", name: "Tagged", tracking: "individual", tag: tag.toLowerCase() });
  expect(duplicate.status()).toBe(409);
  expect((await duplicate.json()).code).toBe("DUPLICATE_TAG");

  // a request from another site's page is refused
  const foreign = await local.post("/api/mutate", { headers: { Origin: "https://evil.example" }, data: {} });
  expect(foreign.status()).toBe(403);
  await local.dispose();
});

test("a click on Add item made before the page's scripts have loaded still opens the panel", async ({ page }) => {
  await page.goto("/");

  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/_next/static/**/*.js", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/", { waitUntil: "commit" });
  const button = page.getByRole("button", { name: "Add asset", exact: true });
  await expect(button).toBeVisible();
  await button.click(); // the page is drawn but not yet interactive
  await expect(page.getByRole("dialog", { name: "Add asset" })).toHaveCount(0);
  release();
  await expect(page.getByRole("dialog", { name: "Add asset" })).toBeVisible();
  await expect(page.getByLabel("Item name")).toBeVisible();
});
