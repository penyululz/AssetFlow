import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import pg from "pg";

const root = path.resolve(import.meta.dirname, "../..");
const STATE_FILE = path.join(root, "test-results", "e2e-state.json");
export const SERVER_LOG = path.join(root, "test-results", "e2e-server.log");

export const ADMIN = { name: "Aisyah Admin", login: "admin@labreport.local", password: "correct horse battery 42" };
export const STAFF_PASSWORD = "staff password number 7";
const TEMP_PASSWORD = "temporary password 1";

export const unique = (prefix: string) => `${prefix} ${randomBytes(3).toString("hex")}`;

/** Owner connection to the test database: for assertions and fault injection only. */
export function ownerPool(): pg.Pool {
  const state = JSON.parse(readFileSync(STATE_FILE, "utf8")) as { ownerUrl: string };
  return new pg.Pool({ connectionString: state.ownerUrl, max: 1 });
}

type Requests = { newContext: (options: { baseURL: string }) => Promise<APIRequestContext> };

export async function apiAs(requests: Requests, baseURL: string, login: string, password: string): Promise<APIRequestContext> {
  const api = await requests.newContext({ baseURL });
  const response = await api.post("/api/auth/sign-in", { data: { login, password } });
  expect(response.status(), await response.text()).toBe(200);
  return api;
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

export async function createLab(admin: APIRequestContext, name = unique("Lab")): Promise<Lab> {
  return (await mutate<{ lab: Lab }>(admin, "lab.create", { name })).lab;
}

export async function createPlace(admin: APIRequestContext, labId: string, name = unique("Room")): Promise<{ id: string; path: string }> {
  return (await mutate<{ place: { id: string; path: string } }>(admin, "place.create", { labId, name })).place;
}

/**
 * Fills the fields Add item and Add multiple require besides the name: a product type, and the site's first
 * place, or a new place made with Add a place when the site has none. The default type, RAM module, has no
 * tag prefix, so the item keeps the kind letter in its tag (L1-E-001) as tests written before types were required expect.
 */
/** An IT product type, for tests that need the IP address and AnyDesk fields. Its tags read L1-PC-001. */
export const DESKTOP = { group: "IT assets", category: "Computing", type: "Desktop computer" };

export async function fillRequired(page: Page | Locator, placeName = "Room 1", type = { group: "Parts and supplies", category: "Computer components", type: "RAM module" }) {
  // On a whole page, fill the open form: the Inventory page has filters with the same labels.
  const scope = "goto" in page ? page.getByRole("dialog").filter({ has: page.getByRole("button", { name: /^(Save item|Next)/ }) }) : page;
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

/** Creates a staff account that has already replaced its temporary password. */
export async function createStaff(
  requests: Requests,
  baseURL: string,
  admin: APIRequestContext,
  role: "technician" | "approver" | "requester",
  labIds: string[] = [],
) {
  const name = unique(role === "technician" ? "Tariq Tech" : role === "requester" ? "Rina Requester" : "Aaron Approver");
  const login = `${name.toLowerCase().replace(/\s+/g, ".")}@labreport.local`;
  const created = await mutate<{ user: { id: string } }>(admin, "user.create", { name, login, role, temporaryPassword: TEMP_PASSWORD });
  if (labIds.length) await mutate(admin, "assignment.set", { userId: created.user.id, labIds });
  const own = await apiAs(requests, baseURL, login, TEMP_PASSWORD);
  const changed = await own.post("/api/auth/password", { data: { current: TEMP_PASSWORD, next: STAFF_PASSWORD } });
  expect(changed.status(), await changed.text()).toBe(200);
  await own.dispose();
  return { id: created.user.id, name, login, password: STAFF_PASSWORD };
}

export async function signIn(page: Page, login: string, password: string) {
  await page.goto("/sign-in");
  await page.getByLabel("Login").fill(login);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Welcome/ })).toBeVisible();
}

export async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "page must not scroll sideways").toBeLessThanOrEqual(0);
}
