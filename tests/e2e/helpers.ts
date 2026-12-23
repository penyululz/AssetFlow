import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import pg from "pg";

const root = path.resolve(import.meta.dirname, "../..");
const STATE_FILE = path.join(root, "test-results", `e2e-state-${process.env.E2E_PORT ?? "4410"}.json`);
export const SERVER_LOG = path.join(root, "test-results", `e2e-server-${process.env.E2E_PORT ?? "4410"}.log`);

export const unique = (prefix: string) => `${prefix} ${randomBytes(3).toString("hex")}`;

/** Owner connection to the test database: for assertions and fault injection only. */
export function ownerPool(): pg.Pool {
  const state = JSON.parse(readFileSync(STATE_FILE, "utf8")) as { ownerUrl: string };
  return new pg.Pool({ connectionString: state.ownerUrl, max: 1 });
}

type Requests = { newContext: (options: { baseURL: string }) => Promise<APIRequestContext> };

/** A request context for the one local workspace: there is no sign-in, so a context is all it takes. */
export async function api(requests: Requests, baseURL: string): Promise<APIRequestContext> {
  return requests.newContext({ baseURL });
}

export async function mutate<T>(api: APIRequestContext, action: string, payload: unknown): Promise<T> {
  // A transfer line carries the version of the item as the sender saw it. A fixture that leaves it out sends
  // the item's current version, as a freshly loaded screen would.
  if (action === "transfer.dispatch") {
    const body = payload as { lines?: { itemId: string; expectedVersion?: number }[] };
    for (const line of body.lines ?? []) {
      if (line.expectedVersion !== undefined) continue;
      const item = await api.get(`/api/items/${line.itemId}`);
      expect(item.status(), await item.text()).toBe(200);
      line.expectedVersion = ((await item.json()) as { version: number }).version;
    }
  }
  const response = await api.post("/api/mutate", { data: { action, requestId: randomUUID(), payload } });
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()) as T;
}

export type Lab = { id: string; code: string; name: string };

export async function createLab(local: APIRequestContext, name = unique("Lab")): Promise<Lab> {
  return (await mutate<{ lab: Lab }>(local, "lab.create", { name })).lab;
}

export async function createPlace(local: APIRequestContext, labId: string, name = unique("Room")): Promise<{ id: string; path: string }> {
  return (await mutate<{ place: { id: string; path: string } }>(local, "place.create", { labId, name })).place;
}

/**
 * Fills the fields Add item and Add multiple require besides the name: a product type, and the site's first
 * place, or a new place made with Add a place when the site has none. Pass labId when the workspace has several sites. The default type, RAM module, has no
 * tag prefix, so the item keeps the kind letter in its tag (L1-E-001) as tests written before types were required expect.
 */
/** An IT product type, for tests that need the IP address and AnyDesk fields. Its tags read L1-PC-001. */
export const DESKTOP = { group: "IT assets", category: "Computing", type: "Desktop computer" };

export async function fillRequired(
  page: Page | Locator,
  placeName = "Room 1",
  type = { group: "Parts and supplies", category: "Computer components", type: "RAM module" },
  labId?: string,
) {
  // On a whole page, fill the open form: the Inventory page has filters with the same labels.
  const scope = "goto" in page ? page.getByRole("dialog").filter({ has: page.getByRole("button", { name: /^(Save asset|Next)/ }) }) : page;
  // The local workspace sees every site, so with more than one the form asks which. With one site it is shown, not asked.
  if (labId) await scope.getByRole("combobox", { name: "Site", exact: true }).selectOption(labId);
  await scope.getByLabel("Product group", { exact: true }).selectOption({ label: type.group });
  await scope.getByLabel("Category", { exact: true }).selectOption({ label: type.category });
  await scope.getByRole("combobox", { name: "Product type", exact: true }).selectOption({ label: type.type });
  await choosePlace(scope, placeName);
}

/** Chooses the site's first place in the Place field, or makes one with Add a place when the site has none. */
export async function choosePlace(scope: Page | Locator, placeName = "Room 1") {
  const place = scope.getByRole("combobox", { name: "Place", exact: true });
  const none = scope.getByText("This site has no places yet. Add one here, or choose Anywhere in the site.");
  // The first two choices are "Choose a place" and "Anywhere in the site"; real places follow.
  await expect.poll(async () => (await place.locator("option").count()) > 2 || (await none.count()) > 0).toBe(true);
  if ((await place.locator("option").count()) > 2) {
    await place.selectOption({ index: 2 });
  } else {
    await scope.getByRole("button", { name: "Add a place" }).click();
    await scope.getByLabel("Place name").fill(placeName);
    await scope.getByRole("button", { name: "Save place" }).click();
    await expect(place).not.toHaveValue("");
  }
}

export async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "page must not scroll sideways").toBeLessThanOrEqual(0);
}
