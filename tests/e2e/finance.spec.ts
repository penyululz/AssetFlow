import {expect,test} from "@playwright/test";
import {api,createLab,mutate,unique} from "./helpers";

test("local valuation has a monthly schedule and revision history",async({page,playwright,baseURL})=>{
  const local=await api(playwright.request,baseURL!);
  const lab=await createLab(local);
  const {item}=await mutate<{item:{id:string}}>(local,"item.create",{labId:lab.id,kind:"equipment",tracking:"individual",name:unique("Meter")});
  await local.dispose();
  await page.goto("/inventory/"+item.id);
  await page.getByRole("tab",{name:"Finance"}).click();
  await page.getByRole("button",{name:"Edit finance"}).click();
  await page.getByLabel("Original cost").fill("1200");
  await page.getByLabel("In service on").fill("2020-01-01");
  await page.getByLabel("Effective from").fill("2020-01-01");
  await page.getByLabel("Depreciation method").selectOption("straight_line");
  await page.getByLabel("Useful life in months").fill("12");
  await page.getByLabel("Residual value").fill("120");
  await page.getByRole("button",{name:"Save revision"}).click();
  await expect(page.getByText(/Book value.*120.00/)).toBeVisible();
  await page.getByLabel("As of").fill("2020-02-01");
  await expect(page.getByText(/Book value.*1110.00/)).toBeVisible();
});
