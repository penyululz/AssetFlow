import { afterAll, beforeAll, expect, test } from "vitest";
import { AppError } from "@/lib/server/errors";
import { homeSummary } from "@/lib/server/home";
import { getSettings } from "@/lib/server/settings";
import { addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

let t: TestDb;
beforeAll(async () => {
  t = await openTestDb("lr3_settings");
});
afterAll(async () => t.close());

test("settings start at their defaults, only an administrator changes them, and every change is recorded", async () => {
  expect(await getSettings(t.db)).toEqual({ organisationName: "Test Campus", licenceWarningDays: 60, defaultCurrency: "MYR", checkoutDueDays: null, timeZone: "Asia/Kuala_Lumpur", hiddenParts: [] });
  const tech = await addUser(t, "technician", "Settings Tech");
  const change = { organisationName: "  North   Campus ", licenceWarningDays: 30, defaultCurrency: "sgd", checkoutDueDays: 14 };
  await expect(mutate(t.db, tech, "settings.update", change)).rejects.toMatchObject({ status: 403 });
  const bad = await mutate(t.db, t.admin, "settings.update", { ...change, licenceWarningDays: 0, defaultCurrency: "dollars", organisationName: "" }).catch((error: AppError) => error);
  expect((bad as AppError).issues.map((issue) => issue.path)).toEqual(["organisationName", "licenceWarningDays", "defaultCurrency"]);

  await mutate(t.db, t.admin, "settings.update", change);
  const after = await getSettings(t.db);
  expect(after).toMatchObject({ organisationName: "North Campus", licenceWarningDays: 30, defaultCurrency: "SGD", checkoutDueDays: 14 });
  expect((await homeSummary(t.db, tech)).settings).toEqual(after); // every screen gets them with the page
  await mutate(t.db, t.admin, "settings.update", { ...change, checkoutDueDays: null });
  expect((await getSettings(t.db)).checkoutDueDays).toBeNull();
  const trail = (await t.owner.query("select detail from audit_events where action = 'settings.update' order by id")).rows;
  expect(trail).toHaveLength(2);
  expect(trail[0].detail.before.licenceWarningDays).toBe(60);
  expect(trail[0].detail.after.licenceWarningDays).toBe(30);
});
test("saved views are private to the person, replace by name, and can be deleted", async () => {
  const { listViews } = await import("@/lib/server/views");
  const one = await addUser(t, "technician", "View One");
  const two = await addUser(t, "technician", "View Two");
  type Views = { views: { id: string; name: string; query: string; hiddenColumns: string[] }[] };
  const save = (name: string, query: string, hiddenColumns: string[] = []) => mutate<Views>(t.db, one, "view.save", { screen: "inventory", name, query, hiddenColumns });
  await save("Not working", "cond=abc&lab=1", ["lab"]);
  const again = await save("not WORKING", "cond=xyz");
  expect(again.views).toHaveLength(1);
  expect(again.views[0]).toMatchObject({ name: "not WORKING", query: "cond=xyz", hiddenColumns: [] });
  await save("Supplies", "kind=supply");
  expect((await listViews(t.db, one, "inventory")).map((view) => view.name)).toEqual(["not WORKING", "Supplies"]);
  expect(await listViews(t.db, two, "inventory")).toEqual([]);
  await expect(mutate(t.db, two, "view.delete", { id: again.views[0]!.id })).rejects.toMatchObject({ status: 404 });
  await expect(mutate(t.db, one, "view.save", { screen: "users", name: "x", query: "" })).rejects.toMatchObject({ status: 400 });
  expect((await mutate<Views>(t.db, one, "view.delete", { id: again.views[0]!.id })).views.map((view) => view.name)).toEqual(["Supplies"]);
});
test("parts of the app can be taken out of the menu; leaving the list out keeps it; unknown parts are refused", async () => {
  const base = { organisationName: "North Campus", licenceWarningDays: 30, defaultCurrency: "SGD", checkoutDueDays: null };
  await mutate(t.db, t.admin, "settings.update", { ...base, hiddenParts: ["licences", "procurement"] });
  expect((await getSettings(t.db)).hiddenParts).toEqual(["procurement", "licences"]);
  await mutate(t.db, t.admin, "settings.update", base); // an older screen that does not send it changes nothing
  expect((await getSettings(t.db)).hiddenParts).toEqual(["procurement", "licences"]);
  const bad = await mutate(t.db, t.admin, "settings.update", { ...base, hiddenParts: ["inventory"] }).catch((error: AppError) => error);
  expect((bad as AppError).issues.map((issue) => issue.path)).toEqual(["hiddenParts"]);
  await mutate(t.db, t.admin, "settings.update", { ...base, hiddenParts: [] });
  expect((await getSettings(t.db)).hiddenParts).toEqual([]);
});
