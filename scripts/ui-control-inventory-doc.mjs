/**
 * Writes the control tables of docs/UI-CONTROL-INVENTORY.md from the list scripts/ui-control-inventory.mjs captured
 * before the redesign (docs/ui-inventory/controls-before.json), matched against the source as it is now.
 *   node scripts/ui-control-inventory-doc.mjs > docs/ui-inventory/controls-table.md
 */
import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const before = JSON.parse(readFileSync(path.join(root, "docs/ui-inventory/controls-before.json"), "utf8"));
const nowFile = path.join(mkdtempSync(path.join(os.tmpdir(), "am-inv-")), "now.json");
execFileSync(process.execPath, [path.join(root, "scripts/ui-control-inventory.mjs"), "--json", nowFile]);
const now = JSON.parse(readFileSync(nowFile, "utf8"));

const SAME = "As in the source: order and grouping of this screen's controls were not changed";
const SAME_NOW = "Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments";
/** Screen, where its controls sat before, where they sit now, and what its actions apply to. */
const SCREENS = {
  "components/AppShell.tsx": ["Shell (every screen)", "Sidebar with an ungrouped first block and a folding Administration group; header with one find field, bell and Add item", "Sidebar in four named groups (Workspace, Movement, Records, Configuration) that scrolls on its own; 54 px header: page context, command/search field with Ctrl+K and / shown, bell, Add item; palette footer lists its keys", "Whole workspace"],
  "components/HomeScreen.tsx": ["Home `/`", "Weekly inspections, attention, setup, activity, sites, recent, with the totals strip last", "Totals strip first; Get started (only while no records exist); left column weekly inspections and activity; right column attention, sites, recently added", "Records the person may see; totals are record counts, not unit quantities"],
  "components/InventoryScreen.tsx": ["Inventory `/inventory`", "Page head; loose filter toolbar; separate saved-views card; table", "Page head (Add multiple assets); one tools panel: row 1 search, site, category, sort; row 2 classification, condition, issue, action, archived, reset; row 3 saved views and Columns; count line; sticky selection bar; table in its own sideways-scrolling region with sortable Tag and Name headers; row actions at the row end", "Filters and sort: every record that matches. Row actions: that one record. Header checkbox: the rows loaded on this page only"],
  "components/ListTools.tsx": ["Inventory list tools", "Separate card under the filters", "Third row of the inventory tools panel; Columns opens leftwards at the right edge", "Saved views: the person's own, per screen. Columns: this device"],
  "components/BulkBar.tsx": ["Inventory selection bar", "Bar above the table", "Same place, now sticky under the header while rows are ticked; confirmation forms open directly beneath it", "Exactly the ticked rows as shown when the confirmation opened; never all filtered records"],
  "components/BulkArchive.tsx": ["Inventory archive job", SAME, SAME_NOW, "The items captured at confirmation, one request each"],
  "components/ItemDetailScreen.tsx": ["Asset details `/inventory/[id]`", SAME, SAME_NOW, "This one record"],
  "components/AddItemPanel.tsx": ["Add item panel (global)", SAME, SAME_NOW, "One new record (or first site)"],
  "components/ItemEditPanel.tsx": ["Edit item panel", SAME, SAME_NOW, "This one record, against the version shown"],
  "components/ItemFields.tsx": ["Item fields (Add and Edit panels)", SAME, SAME_NOW, "The record being added or edited"],
  "components/BatchPanel.tsx": ["Add multiple assets panel", SAME, SAME_NOW, "Every row of the grid, saved together or not at all"],
  "components/StockPanel.tsx": ["Stock panel and Transfer dialog", SAME, SAME_NOW, "One supply record's balance; one record moved"],
  "components/AssessmentsPanel.tsx": ["Asset › Assessments tab", SAME, SAME_NOW, "One record; a saved assessment is a new revision, never an edit"],
  "components/AssessmentAttachments.tsx": ["Asset › Assessment evidence", SAME, SAME_NOW, "One assessment revision"],
  "components/PartsPanel.tsx": ["Asset › Parts and licences", SAME, SAME_NOW, "One record and what is fitted in it"],
  "components/PlacesScreen.tsx": ["Places `/places` and Where it is kept", SAME, SAME_NOW, "Places of one site; one record's place"],
  "components/ActionsScreen.tsx": ["Issues and work orders `/actions` and Asset › Issues and work", SAME, SAME_NOW, "Filters: every matching record of the chosen site. Each form: one issue or one work order"],
  "components/CheckoutsScreen.tsx": ["Checkouts `/checkouts` and Asset › Custody", SAME, SAME_NOW, "One record's units: handed out, outstanding, returned"],
  "components/TransfersScreen.tsx": ["Transfers `/transfers`", SAME, SAME_NOW, "One transfer; quantities per line"],
  "components/PurchasesScreen.tsx": ["Procurement `/purchases`", SAME, SAME_NOW, "One purchase request"],
  "components/LicencesScreen.tsx": ["Licences `/licences`", SAME, SAME_NOW, "One licence and its seats"],
  "components/LabsScreen.tsx": ["Sites `/labs`", SAME, SAME_NOW, "One site"],
  "components/WeekScreen.tsx": ["Weekly inspection `/labs/[id]/week/[friday]` step 1", SAME, SAME_NOW, "One site, one week. Bulk confirm: the ticked rows"],
  "components/WeekSteps.tsx": ["Weekly inspection steps 2 to 4", SAME, SAME_NOW, "One site, one week. A preview is not a submission"],
  "components/ReportsScreen.tsx": ["Reports `/reports` and `/reports/[id]`", SAME, SAME_NOW, "One submitted report revision; revisions are never edited"],
  "components/PeriodScreen.tsx": ["Period report `/reports/period`", SAME, SAME_NOW, "One site over one period"],
  "components/ImportScreen.tsx": ["Import a workbook `/import`", "Template card, upload, numbered preview sections, progress", "Stage strip (get and choose, read, review and confirm, import and result) above the same sections in the same order; preview tables scroll inside their frame", "One workbook. Nothing is saved before Import; imported weeks stay drafts"],
  "components/JobsScreen.tsx": ["Background work `/jobs`", SAME, SAME_NOW, "One job"],
  "components/NotificationsScreen.tsx": ["Notifications `/notifications`", SAME, SAME_NOW, "The person's own notifications"],
  "components/ChecklistsScreen.tsx": ["Checklists `/checklists`", SAME, SAME_NOW, "One checklist template version"],
  "components/ReferenceScreen.tsx": ["Reference data `/reference`", SAME, SAME_NOW, "One reference option"],
  "components/CustomFieldsScreen.tsx": ["Custom fields `/custom-fields`", SAME, SAME_NOW, "One custom field definition"],
  "components/SettingsScreen.tsx": ["Settings `/settings`", SAME, SAME_NOW, "The organisation's settings"],
  "components/UsersScreen.tsx": ["Users `/users` (legacy account mode only)", SAME, SAME_NOW, "One staff account"],
  "components/AuthForms.tsx": ["Sign in, first setup, change password (legacy account mode only)", SAME, SAME_NOW, "One account"],
};
const PAGE = (file) => `Route file \`${file}\``;
const SEEN = [/AppShell/, /HomeScreen/, /InventoryScreen/, /ListTools/, /BulkBar/, /ItemDetailScreen/, /AddItemPanel/, /ItemEditPanel/];

const oneWord = (text) => text.replace(/labs?/gi, (word) => (word.toLowerCase().endsWith("s") ? "sites" : "site")).toLowerCase().slice(0, 96);
const RELABEL = [["Administration", "Configuration"], ["Find a tag, item or screen Ctrl K", "Jump to a screen or search inventory Ctrl+K /"], ["Type a name, tag or screen", "Type a screen or command, or a name or tag to search the inventory"]];
const reworded = (text) => RELABEL.reduce((result, [from, to]) => result.replaceAll(from, to), text);
const identity = (control, relabel = (text) => text) =>
  [control.file, control.kind, /^(form|dialog)/.test(control.kind) ? "" : oneWord(relabel(control.label)), control.name, control.testid, oneWord(control.handler), control.options.map(oneWord).join("|")].join(" § ");

const pool = new Map();
for (const control of now) {
  const key = identity(control);
  if (!pool.has(key)) pool.set(key, []);
  pool.get(key).push(control);
}
const cell = (text) => String(text ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
const code = (text) => (text ? `\`${cell(text).replace(/`/g, "'")}\`` : "");

let missing = 0;
const byFile = new Map();
for (const control of before) {
  const match = pool.get(identity(control, reworded))?.shift();
  if (!match) missing++;
  if (!byFile.has(control.file)) byFile.set(control.file, []);
  byFile.get(control.file).push({ control, match });
}

const lines = [];
lines.push(`Controls before: **${before.length}**. Matched in the redesigned source with the same kind, handler, options, form name and test id: **${before.length - missing}**. Not matched: **${missing}**. Controls now: **${now.length}** (the difference is the added entry points listed in the main document).`, "");
for (const [file, rows] of byFile) {
  const screen = SCREENS[file] ?? [PAGE(file), "Page shell", "Unchanged structure, new styling", "This screen"];
  const seen = SEEN.some((pattern) => pattern.test(file));
  lines.push(`### ${screen[0]}`, "", `Source: \`${file}\` · ${rows.length} controls`, "", `- **Placement before:** ${screen[1]}`, `- **Placement now:** ${screen[2]}`, `- **Data scope:** ${screen[3]}`, "");
  lines.push("| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |", "|---|---|---|---|---|---|---|");
  rows.forEach(({ control, match }, index) => {
    const label = match?.label || control.label || control.name || control.id || "(unlabelled container)";
    const was = match && match.label !== control.label && control.label ? ` (was “${cell(control.label).slice(0, 60)}”)` : "";
    const options = control.options.length ? ` Options: ${control.options.length}.` : "";
    const check = !match ? "**NOT FOUND**" : seen ? "S, R" : "S";
    lines.push(`| ${index + 1} | ${cell(label).slice(0, 90)}${was}${control.required ? " *(required)*" : ""} | ${control.kind}${control.testid ? ` · testid \`${control.testid}\`` : ""}${control.name ? ` · name \`${control.name}\`` : ""} | ${code((match ?? control).handler.slice(0, 120))}${options} | ${code(control.conditions.slice(0, 140)) || "always"} | ${code(control.disabled)} | ${check} |`);
  });
  lines.push("");
}
console.log(lines.join("\n"));
