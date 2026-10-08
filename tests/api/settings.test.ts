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
  expect(await getSettings(t.db)).toEqual({ organisationName: "Test Campus", licenceWarningDays: 60, defaultCurrency: "MYR", checkoutDueDays: null, timeZone: "Asia/Kuala_Lumpur" });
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