import { expect, test } from "@playwright/test";
import { ADMIN, apiAs, createLab, createStaff, mutate, signIn, unique } from "./helpers";

type Item = { item: { id: string; tag: string } };

test("an item starts as not assessed; an assessment is recorded without defaults, amended as a new revision, and turned into a linked work order", async ({ page, playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const lab = await createLab(admin);
  const tech = await createStaff(playwright.request, baseURL!, admin, "technician", [lab.id]);
  const laptop = await mutate<Item>(admin, "item.create", { labId: lab.id, kind: "equipment", name: unique("Laptop"), tracking: "individual" });
  await admin.dispose();

  await signIn(page, tech.login, tech.password);
  await page.goto(`/inventory/${laptop.item.id}?tab=assess`);
  await expect(page.getByTestId("assessment-latest")).toContainText("Not assessed yet");

  await page.getByRole("button", { name: "Record an assessment" }).click();
  const form = page.getByTestId("assessment-form");
  // Nothing is chosen for the person.
  await expect(form.getByLabel("Does it work?")).toHaveValue("");
  await expect(form.getByLabel("Physical condition")).toHaveValue("");
  await form.getByRole("button", { name: "Save assessment" }).click();
  await expect(form.getByRole("alert")).toContainText("Record at least one finding");

  await form.getByLabel("Does it work?").selectOption({ label: "Partially Working" });
  await form.getByLabel("What was inspected or tested").fill("Booted, ran on battery for 10 minutes");
  await form.getByLabel("No Issue").check();
  await form.getByLabel("Battery Issue").check();
  await expect(form.getByRole("status")).toContainText("No Issue was cleared, because Battery Issue was chosen.");
  await expect(form.getByLabel("No Issue")).not.toBeChecked();
  await form.getByLabel("Battery Issue: how sure").selectOption("confirmed");
  await form.getByLabel("Needs Parts Replacement").check();
  await form.getByLabel("Recommendation").selectOption({ label: "Replace Parts" });
  await form.getByRole("button", { name: "Save assessment" }).click();

  const latest = page.getByTestId("assessment-latest");
  await expect(latest).toContainText("Condition: Partially Working");
  await expect(latest).toContainText("Physical condition: Not recorded");
  await expect(latest).toContainText("Battery Issue (confirmed)");
  await expect(latest).toContainText("Replace Parts");

  // Amending keeps the first revision in the history.
  await page.getByRole("button", { name: /^Amend ASM-/ }).click();
  const amend = page.getByTestId("assessment-form");
  await amend.getByLabel("Physical condition").selectOption({ label: "Fair" });
  await amend.getByRole("button", { name: "Save as a new revision" }).click();
  await expect(amend.getByRole("alert")).toContainText("Say why the assessment is being amended.");
  await amend.getByLabel("Why is it being amended?").fill("Casing checked afterwards");
  await amend.getByRole("button", { name: "Save as a new revision" }).click();
  await expect(latest).toContainText("revision 2");
  await expect(latest).toContainText("Physical condition: Fair");
  const all = page.getByTestId("assessments").locator("> li");
  await expect(all).toHaveCount(2);
  await expect(all.nth(1)).toContainText("replaced by a later revision");

  // The findings open a filled-in work order form; saving it links the work to the assessment.
  await page.getByRole("button", { name: "Create a work order from these findings" }).click();
  await expect(page.getByLabel("What needs doing?")).toHaveValue("Needs Parts Replacement");
  await expect(page.getByLabel("Needs Parts Replacement")).toBeChecked();
  await page.getByRole("button", { name: "Create work order" }).click();
  await expect(page.getByTestId("work-orders")).toContainText("Needs Parts Replacement");
  await page.getByRole("tab", { name: "Assessments" }).click();
  await expect(page.getByTestId("assessments").locator("> li").first()).toContainText("Work raised from this assessment: WO-");
});