/**
 * Makes the blank AssetFlow workbook that is kept with the documentation, with the lists the system
 * starts with. A running system makes its own, with its lists as they are now and a site's assets filled in:
 * Import a workbook > Get a workbook to fill in.
 *
 *   npx tsx scripts/make-inventory-workbook.ts [week-ending YYYY-MM-DD] [output.xlsx]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import manifest from "../lib/db/seed/reference.json";
import { buildWorkbook } from "../lib/server/workbooks/workbook-template";

const friday = (() => {
  const day = new Date();
  day.setUTCDate(day.getUTCDate() + ((5 - day.getUTCDay() + 7) % 7));
  return day.toISOString().slice(0, 10);
})();
const week = process.argv[2] ?? friday;
const output = path.resolve(process.argv[3] ?? "docs/templates/Asset-Inventory-Workbook.xlsx");
const field = (key: string) => manifest.assessmentFields.find((entry) => entry.key === key)!.options.map((option) => option.label);

const bytes = await buildWorkbook({
  week,
  labs: [],
  productTypes: manifest.productGroups.flatMap((group) => group.categories.flatMap((category) => category.types.map((type) => type.label))),
  issueTypes: field("issue_types"),
  actions: field("required_actions"),
  priorities: field("priority"),
  people: [],
  assets: [],
});
mkdirSync(path.dirname(output), { recursive: true });
writeFileSync(output, bytes);
console.log(`Written: ${output} (week ending ${week})`);
