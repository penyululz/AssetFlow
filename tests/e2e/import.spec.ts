import ExcelJS from "exceljs";
import { expect, test } from "@playwright/test";
import { ADMIN, apiAs, createLab, signIn, unique } from "./helpers";

/**
 * A workbook is read and imported through the screens, against the built application. This is the check that
 * the worker thread which opens workbooks still works once the application has been compiled.
 */
test("a weekly-report workbook is read, previewed with its problems, and imported as a draft week", async ({ page, playwright, baseURL }) => {
  const admin = await apiAs(playwright.request, baseURL!, ADMIN.login, ADMIN.password);
  const lab = await createLab(admin, unique("Import Lab"));
  await admin.dispose();
  const room = unique("ROOM");
  const item = unique("Imported monitor");
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("WEEK 2026-09-18");
  sheet.getRow(1).values = ["Week ending", new Date("2026-09-18T00:00:00Z"), null, "Prepared by", "faris"];
  sheet.getRow(3).values = ["Room", "Equipment / item", "Quantity", "Availability", "Condition", "Date checked"];
  sheet.getRow(4).values = [room, item, 4, "Available", "Working", new Date("2026-09-18T00:00:00Z")];
  sheet.getRow(5).values = [null, `${item} stand`, 4, "Available", "Not tested", new Date("2026-09-18T00:00:00Z")];
  sheet.mergeCells("A4:A5"); // the room is written once for both rows
  sheet.getRow(6).values = [room, "No condition given", 1, "Available", null];

  await signIn(page, ADMIN.login, ADMIN.password);
  await page.goto("/import");
  await page.getByLabel("Excel workbook (.xlsx)").setInputFiles({ name: "weekly.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from(await book.xlsx.writeBuffer()) });
  await page.getByRole("button", { name: "Read the workbook" }).click();

  const preview = page.getByTestId("import-preview");
  await expect(preview).toBeVisible({ timeout: 30_000 });
  await expect(preview.getByText("1 weekly tab, 2 items in 1 room")).toBeVisible();
  await expect(page.getByTestId("import-problems")).toContainText("no condition is given. It is not assumed to be working");
  await preview.getByLabel(new RegExp(`^${room}`)).selectOption(lab.id);
  await expect(preview.getByLabel("Week ending (a Friday)")).toHaveValue("2026-09-18");
  await preview.getByRole("button", { name: "Import 1 week" }).click();

  const result = page.getByTestId("import-result");
  await expect(result).toBeVisible({ timeout: 30_000 });
  await expect(result.locator("dl")).toContainText("Records made2");
  await expect(result.locator("dl")).toContainText("Weekly results recorded2");
  await expect(result).toContainText("The imported weeks are drafts.");
  // the job is also on the Background work page, finished
  await page.goto("/jobs");
  await expect(page.getByTestId("job").filter({ hasText: "Importing a workbook" }).first()).toContainText("Finished");
});
