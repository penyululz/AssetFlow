import { writeFileSync } from "node:fs";
import { labelsPdf, type LabelData } from "../lib/server/assets/labels";

/** Writes a sheet of six test labels to the path given as the first argument, for scanning with a phone. */
const out = process.argv[2];
if (!out) {
  console.error("Usage: npx tsx scripts/labels-test-sheet.ts <output.pdf>");
  process.exit(1);
}
const padded = (length: number) => "TTC-ICT-STORE-CABINET-2-SHELF-3-BOX-12-0042-SPARE-KEYBOARD-A1".slice(0, length).replace(/-$/, "X");
// 14 and 42 and 60 characters; the 26-character tag is replaced by a non-ASCII one to see whether scanners read UTF-8.
const tags = ["TTC-ICT001", "SITE-PC-0042", padded(14), "Zoë-01", padded(42), padded(60)];
const labels: LabelData[] = tags.map((tag) => ({ tag, name: `Test label, ${tag.length} characters`, assetNumber: null, siteCode: "TEST", placePath: "Scan test" }));
const pdf = await labelsPdf(labels, 1);
writeFileSync(out, pdf);
console.log(`Wrote ${labels.length} labels to ${out}`);
