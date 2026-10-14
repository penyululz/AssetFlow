import { expect, test } from "@playwright/test";
import { ADMIN, apiAs, createLab, createStaff, mutate, signIn, unique } from "./helpers";

type Item = { item: { id: string; tag: string } };

test("units are handed out in parts, a recipient confirms receipt, and returns free the units again", async ({ page, playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const lab = await createLab(admin);
  const other = await createLab(admin);
  const tech = await createStaff(playwright.request, baseURL!, admin, "technician", [lab.id]);
  const teacher = await createStaff(playwright.request, baseURL!, admin, "technician", [other.id]);
  const kits = await mutate<Item>(admin, "item.create", { labId: lab.id, kind: "equipment", name: unique("Robot kit"), tracking: "group", quantity: 6 });
  await admin.dispose();

  await signIn(page, tech.login, tech.password);
  await page.goto(`/inventory/${kits.item.id}?tab=custody`);
  await expect(page.getByTestId("custody-summary")).toContainText("All 6 units are at the site.");

  // Four go to a class that has no account.
  await page.getByRole("button", { name: "Hand out" }).click();
  const form = page.getByTestId("handout-form");
  await form.getByLabel(/^How many/).fill("4");
  await form.getByRole("radio", { name: "Someone else" }).check();
  await form.getByRole("button", { name: "Hand out" }).click();
  await expect(form.getByRole("alert")).toContainText("Enter the person's name.");
  await form.getByLabel("Their name, and class or contact").fill("Class 4B, Mr Lim");
  await form.getByRole("button", { name: "Hand out" }).click();
  await expect(page.getByTestId("custody-summary")).toContainText("4 of 6 units checked out; 2 free.");

  // Two go to a staff member, who is asked to confirm.
  await page.getByRole("button", { name: "Hand out" }).click();
  await form.getByLabel(/^How many/).fill("2");
  await form.getByLabel("Staff member", { exact: true }).selectOption({ label: teacher.name });
  await form.getByLabel("Ask them to confirm they have received it").check();
  await form.getByRole("button", { name: "Hand out" }).click();
  await expect(page.getByTestId("custody-summary")).toContainText("6 of 6 units checked out; 0 free.");
  await expect(page.getByRole("button", { name: "Hand out" })).toBeDisabled();
  await expect(page.getByTestId("item-availability")).toContainText("In Use");
  const list = page.getByTestId("checkouts").locator("> li");
  await expect(list.filter({ hasText: teacher.name })).toContainText("Waiting for them to confirm receipt");

  // Part of the first handover comes back.
  const classRow = list.filter({ hasText: "Class 4B" });
  await classRow.getByRole("button", { name: /^Record the return/ }).click();
  await classRow.getByLabel(/^How many came back/).fill("3");
  await classRow.getByRole("button", { name: "Record return" }).click();
  await expect(classRow).toContainText("1 of 4 out");
  await expect(page.getByTestId("custody-summary")).toContainText("3 of 6 units checked out; 3 free.");

  // The staff member, who is not assigned to this lab, sees the handover and confirms it.
  await page.context().clearCookies();
  await signIn(page, teacher.login, teacher.password);
  await page.goto("/checkouts");
  const waiting = page.getByTestId("awaiting-me").locator("> li");
  await expect(waiting).toHaveCount(1);
  await expect(waiting).toContainText(kits.item.tag);
  await waiting.getByRole("button", { name: "I have it" }).click();
  await expect(page.getByTestId("awaiting-me")).toHaveCount(0);
  await expect(page.getByTestId("checkouts").locator("> li").filter({ hasText: teacher.name })).toContainText("Receipt confirmed");
});
