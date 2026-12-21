import {test,expect} from "@playwright/test";
import path from "node:path";
test("local history, preview and schedule persist after reopening Settings",async({page})=>{
  await page.goto("/settings#settings-google");
  const card=page.getByTestId("settings-google");
  await card.getByRole("button",{name:"Backup history"}).click();
  await expect(card.getByText("No copies recorded yet.")).toBeVisible();
  await card.getByRole("button",{name:"Schedule and retention"}).click();
  await card.getByLabel("Local copies to keep").fill("3");
  await card.getByRole("button",{name:"Review changes"}).click();
  await expect(card.getByText(/0 local copies/)).toBeVisible();
  await card.getByRole("button",{name:"Save schedule"}).click();
  await expect(card.getByText("Schedule saved.")).toBeVisible();
  await page.reload();
  await card.getByRole("button",{name:"Schedule and retention"}).click();
  await expect(card.getByLabel("Local copies to keep")).toHaveValue("3");
  for(const width of [1280,390]){
    await page.setViewportSize({width,height:1300});
    await card.evaluate(node=>node.scrollIntoView({block:"center"}));
    await card.screenshot({path:path.join(process.env.CHECK_DIR ?? "test-results","history-"+width+".png")});
  }
});
