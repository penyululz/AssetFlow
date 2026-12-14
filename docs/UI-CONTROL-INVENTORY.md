# UI control inventory and redesign audit

Prepared 12 October 2026 for the interface redesign described in `BRAND_GUIDELINES.md` and `UI_REDESIGN_RESEARCH.md`.

This document is the before/after parity checklist. It records every interactive control in the interface source, where it was, where it is now, what it calls, when it is drawn, and how it was checked.

## 1. How the inventory was made, and what it does and does not prove

The list is extracted from the source, not written from memory, so controls that an empty database never shows are included.

- `scripts/ui-control-inventory.mjs` parses every `.tsx` file under `app/` and `components/` and records each `button`, `a`, `Link`, `input`, `select` (with its options), `textarea`, `summary`, `form`, `dialog`, and anything with `role="tab" | "option" | "menuitem"`. For each it keeps the label or accessible name, kind, handler or destination, `name`, `id`, `data-testid`, `disabled` expression, `required`, and the chain of conditions it is drawn under.
- `docs/ui-inventory/controls-before.json` is that list as it was **before any interface file was changed** (630 controls in 35 files).
- `node scripts/ui-control-inventory.mjs --compare docs/ui-inventory/controls-before.json` compares the source as it is now against that list. A control's identity is its file, kind, label, form name, test id, handler text and option list. Position is deliberately not part of the identity: moving a control is not reported, losing one is.
- `scripts/ui-control-inventory-doc.mjs` writes the per-screen tables in section 8.

**Result of the comparison after the redesign: 630 of 630 earlier controls matched; 0 missing; 7 added** (section 5).

Limits, stated plainly:

- The comparison proves that each control still exists in the source with the same handler text, options, form name and test id. It does not by itself prove the control is visible and reachable on screen. That is what the browser tests and the screenshots are for; see section 7 for what was and was not run.
- Handler text is compared on its first 96 characters. A change deep inside a long inline handler would not be caught by this script. No handler body was edited in this work other than the ones listed in section 4.
- Controls drawn by a shared helper (for example a `field(...)` function) are recorded once, where the helper is written.

Check column in the tables: **S** = present in the source with the same handler, options, name and test id (script). **R** = also exercised by hand in the running redesigned application against a disposable database (navigation, shortcut, opening, typing or pressing). No row is marked as verified by the browser test suite, because that suite was not re-run after the redesign (section 7).

## 2. Audit of the interface before the redesign

| Area | Finding | Decision |
|---|---|---|
| Visual system | One accreted stylesheet (752 lines, eight rounds of overrides), blue accent, 16 px base type, 44 px controls everywhere, yellow sticker asset tags, zebra-striped tables, 28 px page titles. | Replace with one ordered stylesheet built on the `--am-*` semantic tokens in `BRAND_GUIDELINES.md`. Same class names, so every screen changes together. 14 px body, 36 px controls with a mouse, 44 px below 1024 px. |
| Shell | Sidebar 256 px with an unlabelled first group; the lower entries could be cut off in a short window because the whole sidebar scrolled as one; header had no page context; the find field did not say it also runs commands. | 240 px sidebar in four named groups; only the list scrolls, so the name and the workspace note stay put; 60 px folded rail with tooltips; 54 px header with group and page; the field names both jobs and shows `Ctrl+K` and `/`. |
| Home | The counts were the last thing on the page; an empty installation showed four near-empty cards. | Counts first, labelled as record counts; a Get started panel while nothing is recorded; next task (weekly inspection) and activity on the left, attention and sites on the right. No chart: the data contract supplies counts and lists, and nothing that could be drawn as a rate or trend without inventing a definition. |
| Inventory | Filters, saved views and the column chooser were three separate blocks; the table could only be reordered from a select; a closed Columns list widened the page. | One tools panel in three labelled rows; Tag and Name headers sort (the same two orders the select offers); the table scrolls sideways in its own frame. |
| Asset details | Sound structure (title, availability, conditional tabs). | Kept. Restyled: compact ID label, underline tabs, quiet fact grid. |
| Import | Already a numbered sequence, but nothing showed which stage a workbook had reached. | A four-stage strip derived from the existing state. It reports; it starts and saves nothing. |
| Weekly inspection | One green Record button per row competed with the page's next step. | Row buttons drawn quietly; the stage strip and the Next button lead. The progress bar is neutral, because "checked" is not "working". |
| Wording | "Lab" in 124 visible strings; examples naming a particular kind of facility. | "Site" on screen; neutral examples. Internals unchanged (section 3). |

Placement, before and after, for the five areas the brief names:

- **Shell.** Before: brand, ungrouped Home/Inventory/Weekly/Issues, Movement, Records, folding Administration, user block; header with find field, status, bell, Add item. After: brand row with fold button; Workspace, Movement, Records, folding Configuration; workspace note fixed at the foot; header with `group / page`, the command and search field, status, bell, Add item.
- **Inventory.** Before: title and Add multiple assets; toolbar of search, site, category, classification, three multi-filters, sort, archived; a second card with saved views and Columns; count; table. After: title and Add multiple assets; tools panel (row 1 search, site, category, sort; row 2 classification, condition, issue type, action needed, archived, Reset all filters; row 3 saved view, save view, Columns); count with a one-line hint; selection bar that stays in view; table.
- **Asset details.** Before and after: back link, ID and name with Edit and Retire or dispose (or Bring back into use), lifecycle and transit notes, availability, tabs (Details, then Assessments, Issues and work, Custody for equipment and tools, or Stock movements for supplies, then History), Where it is kept, Parts. Order unchanged; presentation changed.
- **Import.** Before: template card, choose and read, then numbered sections 2 to 6 and Import. After: the same, under a stage strip; the two wide preview tables scroll inside their own frame.
- **Reporting.** Before and after: order and grouping of the report, print, Excel, PDF, review and history controls are unchanged; they take the shared button, table and status treatments.

## 3. Label mapping

Only words on screen changed. Stored names, `lab` and `labId` fields, `/labs` addresses, action names such as `lab.create`, workbook headers, export schemas, CSS hooks and test ids are untouched, and no record was renamed.

| Before | Now | Where |
|---|---|---|
| Lab, Labs, My Labs, lab, labs | Site, Sites, My sites, site, sites | 124 visible strings in 26 components and the first-setup page |
| Administration | Configuration | Folding sidebar group and its drawer heading |
| Find a tag, item or screen `Ctrl K` | Jump to a screen or search inventory `Ctrl+K` `/` | Header field (same handler, same dialog, accessible dialog name unchanged: "Find or jump") |
| Type a name, tag or screen | Type a screen or command, or a name or tag to search the inventory | Palette placeholder |
| For example Electronics Lab | For example Main workshop | Site name hint (two places) |
| How many students it holds | How many people it holds | Seats hint |
| For example Year 2 networking practicals | For example staff training sessions | Teaching use hint |
| …UPS or instructor PC | …UPS or file server | Core-system role hint |
| Not working, Lab 2 | Not working, main site | Saved-view name placeholder |

Not changed, and why: messages composed by the server (for example a refusal that says "this lab's inspection") still say "lab", because server and domain code are outside this work. Field labels that are part of the data model ("Teaching use", "Core-system role", "AnyDesk ID", "Seats") keep their names; only their example hints were made neutral.

Tests updated for the wording only (no assertion removed or weakened): `tests/e2e/first-run.setup.ts`, `manage.spec.ts`, `regressions.spec.ts`, `stock.spec.ts`, `transfers.spec.ts`, `weekly.spec.ts`, and `scripts/desktop-smoke.mjs`.

### Product name and logo: AssetFlow

The product is named **AssetFlow** (capital A and F). The earlier name was replaced wherever a person reads it: the interface, the messages the server composes, workbook and PDF author fields, the workbook's instructions tab, the desktop window titles, dialogs and File menu ("Close AssetFlow"), the splash window, the installer's product name, shortcut name and file name (`AssetFlow-Setup-<version>.exe`), the program file (`AssetFlow.exe`), and the documentation. Tests that quote those words were updated to match.

The supplied artwork is used unaltered: the app icon in the sidebar, the phone menu and the account screens (the icon rather than a shrunken wordmark, as the asset README asks), the `.ico` as the browser-tab icon (`app/favicon.ico`) and the installer and program icon (`desktop/build/icon.ico`), and the empty-inventory illustration at 150 px, shown only when the inventory holds nothing and no filter is set. Small renditions (`app-icon-96.png`, `app-icon-256.png`, `logo-light-600.png`, `logo-dark-panel-600.png`, `empty-inventory-360.png`) sit beside the masters in `public/branding/assetflow-v1/`.

Deliberately **not** renamed, because each one is an identity that existing installations and records depend on:

| Kept | Why |
|---|---|
| Records folder `%LOCALAPPDATA%\AssetManagement` | Renaming it would make an existing installation open with no records. |
| Installer identity `org.assetmanagement.desktop` | It is how the installer recognises and upgrades the copy already installed. |
| Backups folder `Documents\Asset Management backups` and the `Asset Management backup <date>` folder names | "Open the backups folder" would otherwise open an empty folder and earlier backups would look lost. |
| Internal login `local-workspace@assetmanagement.invalid`, database roles `labreport_*`, package names | Stored or internal; never shown. |

## 4. Controls that moved, and source changes to behaviour

| Control | Before | Now | Handler |
|---|---|---|---|
| Sort by (inventory) | End of the filter toolbar | First row, beside Category | Unchanged |
| Saved view, Delete this view, Save view | Separate card below the filters | Third row of the tools panel | Unchanged |
| Columns | Right of the saved-views card | Right end of the tools panel's third row; list opens leftwards | Unchanged |
| Show archived and retired | End of the toolbar | Second row, with the other narrowing filters | Unchanged |
| Home totals links | Last block on Home | First block | Unchanged |
| Needs attention | Full width, above activity | Right column | Unchanged |
| Weekly inspections | Full width | Left column, first | Unchanged |
| Fold the menu | Brand row | Brand row (same) | Unchanged |
| Add item (header) | Header right | Header right (same) | Unchanged |

Changes that are more than placement or styling:

1. `AppShell.tsx`: the test for "is this the current destination" became one function used by both the sidebar and the new header context. Same rules.
2. `InventoryScreen.tsx`: table cells carry `data-col` so that hiding a column no longer depends on the visible column label; rows carry `data-selected`.
3. `globals.css`: a closed multi-choice list is `display: none`. Before, the closed Columns list still took layout room and made the inventory page 27 px wider than the window.
4. The weekly progress bar is neutral rather than green.

Nothing under `app/api`, `lib/server`, `lib/domain`, `lib/db`, `drizzle`, `engine`, `desktop` or `scripts/package.ts` was edited.

## 5. Added entry points

Eight controls were added. Each calls something that already existed.

| Screen | Control | Calls | Drawn when |
|---|---|---|---|
| Home | Add your first item | `shell.openAddItem` (the header's Add item) | No records yet; disabled under the same rule as Add item |
| Home | Create a site | `/labs?new=1` (the palette's Create a site) | No records, no site, administrator |
| Home | 1 site ready / n sites ready | `/labs` | No records, a site exists |
| Home | Import a workbook | `/import` | No records, administrator |
| Inventory | Or import a workbook | `/import` | Inventory is empty (no filter set), administrator |
| Inventory | Reset all filters | The existing Clear filters action | Any filter is set |
| Inventory | Tag (column header) | `setFilter({ sort })`, the Sort by select's "Tag" | Always |
| Inventory | Name (column header) | `setFilter({ sort })`, the Sort by select's "Name" | Always |

## 5a. Place and required fields (14 December 2026, owner's request)

The owner asked for an item's place to be chosen in Add item and Edit item, and for Add item to refuse to save until its required fields are filled in. No control was removed, and no handler was taken away.

| Control | Before | Now |
|---|---|---|
| Product group, Category, Product type (Add item) | Inside "Optional details" | Main section, after the name and count, before "Optional details". Product type is required (" *", `aria-required`) |
| Product group, Category, Product type (Edit item) | First fields of the details | Same place, now drawn by `PlacementFields`. Not required |
| Custom fields of the type | Inside "Optional details" (Add) / details (Edit) | Directly under the product type, in all three forms |
| Location (Add item, Edit item, Add multiple) | Free text "Location" / "Location (optional)" | Same field (`location`, same Excel column), renamed **Spot (optional)**, under Place |
| Model (optional) (Add multiple) | Side by side with Location | On its own row |

| Added control | Screen | Calls | Drawn when |
|---|---|---|---|
| Place (select) | Add item, Edit item, Add multiple step 1 | Sent as `placeId` with `item.create`, `item.update` or `item.batchCreate` | Always; disabled until a site is chosen |
| Add a place, Place name, Save place, Cancel | Same three | `place.create` (the Places screen's action), then selects the new place | The person may add items, and a site is chosen |
| Product group, Category, Product type, custom fields | Add multiple step 1 | Sent with `item.batchCreate` | Always |
| Summary of what is missing (links to each field) | Add item, Add multiple step 1 | Focuses the field | Save or Next is pressed with Site, Item name, Product type or Place empty |

The item page's own "Where it is kept" control (`item.place`) is unchanged.

### Anywhere in the site (14 December 2026, owner's request)

The Place drop-down of Add item, Edit item and Add multiple, and the item page's "Place at the site", have a new choice: **Anywhere in the site (no fixed place)**, value `site`. It counts as filling the required Place. It is stored as `items.whole_site` with no place (migration 0029), so it stays distinct from a place nobody recorded. Inventory, the Maintenance list and the weekly Excel show it as "Anywhere in the site"; the audit trail records it as `site`.

## 5b. Menu order and the Maintenance page (14 December 2026, owner's request)

Every menu entry is kept with the same address; the groups were reordered so the menu follows the work: set up sites and places, record items, keep them working, move them, then the records.

| Entry | Group before | Group now |
|---|---|---|
| Home | Workspace | First, with no heading |
| Sites (My sites), Places | Records | Sites and places (second) |
| Inventory | Workspace | Inventory |
| Weekly inspection, Issues and work orders, Tickets | Workspace | Maintenance |
| Transfers, Checkouts, Procurement | Movement | Movement (same) |
| Reports, Licences, Background work, Team workspace, Paired computers | Records | Records (same) |

The phone's bottom bar keeps the same four entries (Home, Inventory, Issues, Sites). The Issues and work orders page heading changed from "Actions" to "Issues and work orders", the name the menu already used.

| Added control | Screen | Calls | Drawn when |
|---|---|---|---|
| Needs maintenance (menu; the page heading is Maintenance, its list Items needing maintenance) | Every screen | `/maintenance` | Staff (not requesters) |
| Weekly inspection, Issues and work orders, Tickets (links) | Maintenance | The same addresses as the menu entries | Always |
| Open in Inventory | Maintenance | `/inventory?needs=1` | At least one item needs maintenance |
| Try again | Maintenance | Reloads the list | The list failed to load |
| Needs maintenance only (checkbox) | Inventory | `setFilter({ needs })`, sent as `needs=1` | Always |

### Numbered steps (14 December 2026, owner's request)

The group headings now read as numbered steps: 1 Set up where things are, 2 Add your items, 3 Keep them working, 4 Move and lend, 5 Records. Configuration stays unnumbered. No entry was renamed, moved or removed. The page header keeps the short names (Sites and places, Inventory, Maintenance, Movement, Records). Numbers are given after hidden parts are left out, so they never skip.

### Background work and the local footer (14 December 2026, owner's request)

The owner asked for these two to leave the sidebar. This is a removal from the menu at the owner's explicit request, not a move.
- **Background work.** The menu entry (and so its command-palette entry) is gone. The `/jobs` page, its route and every control on it are kept, because the finished monthly Excel is downloaded there. It is reached from the "Open it" link of the export notice on the Reports period screen, from the Import page's note (its "Background work" words are now a link, added for this), or by address.
- **Local workspace footer.** On this computer's own workspace the footer showed only "Local workspace" and "Local — this computer", with no control in it. It is no longer drawn there. With accounts, the name, role and Sign out are unchanged.

### Short names on the tablet rail (14 December 2026, owner's request)

At tablet width the menu is a narrow rail, and four names were cut off there. Only the rail (and the phone's bottom bar, where an entry is on it) shows a shorter word; the full name stays everywhere else and stays each link's accessible name:
- Needs maintenance → Repairs;
- Procurement → Buying;
- Team workspace → Team;
- Configuration → Setup.

Nothing was renamed, moved or removed. The wrench icon (Needs maintenance, Tools, Needs repair, the work order buttons) was redrawn because its outline was broken.

## 5g. Shorter wording (14 December 2026, owner's request)

The owner asked for plain, short wording ("just say delete"). Explanations under page titles and fields were cut down across the screens, keeping what each says the program does. Only labels changed; every control stays where it was and does the same thing. Renamed button labels:

| Screen | Before | Now |
|---|---|---|
| Delete confirmation | Delete for good | Delete |
| Inventory, item page, Sites, Places, Licences, Custom fields, Reference data | Delete… | Delete |
| Asset › Assessments | Create a work order from these findings | Create work order |
| Asset › Assessments | I have read the current revision. Continue my amendment on it | Continue on the current revision |
| Asset › Assessments | Close and keep what I entered | Keep and close |
| Asset › Assessments | Check whether my amendment was saved | Check if it was saved |
| Archive selected (unknown outcome) | Check again and carry on | Check again |
| Paired computers | Approve this computer | Approve |
| Import | Start with another workbook | Use another workbook |
| Import, assessment attachments (while busy) | Sending the workbook… / Sending the file… | Sending… |

## 5f. Delete for archived things (14 December 2026, owner's request)

The owner asked for Delete as well as Archive, on these terms:
- Delete is offered only on something already archived, and only to administrators.
- It removes the thing with its own history. It is refused, with the reason, while something else still depends on it.
- Submitted weekly reports stay as filed.

Nothing existing was removed or changed. Added:

| Control | Screen | Does | Shown when |
|---|---|---|---|
| Delete (per row) | Inventory | Opens the delete confirmation for the item | The row is archived, administrator |
| Delete | Item page header | The same, then goes to Inventory with archived items shown | The item is archived, administrator |
| Delete (per row) | Sites | The same for a site | The site is archived, administrator |
| Show archived places (checkbox) | Places | Lists archived places too (`/api/places?archived=1`) | Always |
| Delete (per row) | Places | The same for a place | Archived places shown, the place is archived, administrator |
| Delete (per card) | Licences | The same for a licence | The licence is archived, administrator |
| Delete (per field) | Custom fields | The same for a field and the answers stored under it | The field is archived, administrator |
| Delete (per row) | Reference data | The same for a value (built-in values and values in use are refused with the reason) | The value is archived |
| Delete, Cancel / Close | Delete confirmation (`components/DeleteDialog.tsx`) | `<kind>.delete` with the version shown; Cancel has the focus | Delete onlyd only when nothing refuses it |

On an archived place the Edit button is not shown; archived places are no longer offered as the place another sits inside. On Home, an activity entry about a deleted item names it as text instead of linking to a page that no longer exists.

## 5c. IT-only fields (14 December 2026, owner's request)

IP address, AnyDesk ID and the computer specifications (and Add computer specifications) are still in Add item and Edit item, and IP address and AnyDesk ID are still columns in Add multiple. They are now drawn only for IT equipment (`showsItFields` in `lib/client/item-kind.ts`):
- the product type is in the IT assets group;
- or, with no type yet, the name reads like a computer.

They are never drawn for a supply. They are always drawn when the item already has a value in any of them, so nothing stored is hidden. The server, the Excel register and the import are unchanged.

## 5d. Parts of the app shown in the menu (14 December 2026, owner's request)

Settings has a new group of checkboxes, **Parts of the app shown in the menu**: Tickets, Transfers, Checkouts, Procurement and Licences (`OPTIONAL_PARTS` in `lib/domain/parts.ts`). All are ticked by default. An unticked part is left out of:
- the menu;
- the command palette's Go to entries (and New ticket, for Tickets);
- the Maintenance page's links.

Nothing else changes:
- every page still opens from its address and from links in other screens;
- records are kept;
- the Needs attention counts still report anything overdue in a hidden part.

A requester's account always sees Tickets. The choice is stored as the `hiddenParts` setting and recorded in the audit trail like every other setting.

## 5e. Shared error summary (14 December 2026, code tidy-up)

The problem links in the error summaries of Add item, Edit item and Add multiple (both its first-step and its grid summary) moved into one component, `components/ErrorSummary.tsx`. The markup, ids, test ids and the focus-on-click behaviour are unchanged. The control comparison therefore lists them once, under `ErrorSummary.tsx`, instead of under each panel.

## 5h. Team workspace removed; Google Drive backups and time zone added (14 December 2026, owner's request)

The owner asked to remove the team workspace completely ("Remove it completely", then "Everything team-related"). This is the one place controls were **removed** rather than moved; each was removed on purpose and is listed here.

**Removed**

| Where | Control | Why |
|---|---|---|
| Sidebar, Records group | Team workspace (`/team`, local workspace) | Owner's request: no team workspace exists or is planned |
| Sidebar, Records group | Paired computers (`/devices`, account mode) | Same |
| Settings | Team workspace card and its link "Connect to a team workspace" | Same |
| `/team` screen | Every control: the workspace address field and Link, Approve-code steps, Sync now, Send again / Discard for refused changes, New ticket and Reply on the team copy, Unlink | The screen is gone |
| `/devices` screen | Approve (a pairing code), Revoke (a paired computer) | The screen is gone |
| Help menu | "Works offline. It connects to a team workspace only if you link one under Settings." | Now "Works offline. Only a linked Google Drive receives backups." |

**Added**

| Where | Control | What it does |
|---|---|---|
| Settings, main form | Time zone for dates and reporting weeks (select) | Was the fixed fact "Time zone … This is fixed in this version."; now chosen from the computer's list and saved with Save settings |
| Settings, Google Drive backups | Client ID, Client secret, Save the sign-in key | Stores the Google sign-in key made once in Google Cloud |
| Settings, Google Drive backups | Backup password, Backup password again, Sign in with Google | Opens Google's sign-in in the computer's browser; the password locks the Drive copies |
| Settings, Google Drive backups | Change the sign-in key | Forgets the stored key (only when not linked) |
| Settings, Google Drive backups | Back up now, Unlink | Asks for a backup within a minute; forgets the link and cancels it at Google |
| File menu (window) | Unlock a Drive backup… | Unlocks a downloaded `.afbackup` file into a folder for Put a backup back… |
| Password window (window) | Backup password, Cancel, Unlock | Asked by Unlock a Drive backup… |

## 6. Preservation boundaries outside the screens

**Desktop File menu** (`desktop/standalone.mjs`, not edited): File › Back up the records…, Put a backup back…, Open the backups folder, Open the records folder, Close AssetFlow (Alt+F4); View › reload, reset zoom, zoom in, zoom out, full screen; Help › version line and the offline note.

**Keyboard:** `Ctrl+K` (and `Cmd+K`) and `/` outside a field open the palette; Up, Down, Enter and Esc inside it; Left and Right move between asset tabs; Enter submits forms; Esc closes dialogs. All unchanged.

**Palette commands** (all kept, same conditions): Add item (if items may be added); Create a site (administrator); Create a staff account (administrator, account mode only); Go to each navigation destination; Inventory of each site; Find "…" in inventory when something is typed.

**Legacy account screens:** `/sign-in`, `/setup`, `/change-password`, `/users` and the session-expired dialog are styled with the same system and remain conditional on `AM_REQUIRE_LOGIN=1`. In the local desktop workspace they are not in the navigation and no sign-in, profile or sign-out control is drawn.

## 7. Verification status

| Check | Before the redesign | After the redesign |
|---|---|---|
| `npm run typecheck` | Passed | Passed |
| `npm run check:forms` | Passed | Passed |
| `npm test` | Passed, 341 of 341 in 44 files | Passed, 362 of 362 in 45 files (13 October, after the redesign, the AssetFlow rename and ticketing; the 21 new tests are ticketing) |
| `npm run build` | Not run | Passed (13 October), including the two ticket routes |
| `npm run test:e2e` | 101 passed (recorded run of 10 October 2026) | 101 passed, 0 failed (13 October), on desktop 1280, tablet 768 and phone 360, including the axe accessibility checks. A first run had one test failing on two sizes: an assertion still quoting "in the lab". The wording was corrected to "at the site" in the screen and the test, and the whole suite was run again |
| Control comparison | 630 controls | After the redesign and rename: 630 matched, 0 missing, 8 added. After ticketing: 713 controls; the 3 earlier controls that no longer match exactly are the two Role selects (a Requester option was added) and the header search field (its words now depend on the account) |
| Sideways scroll, every screen | Inventory 27 px too wide (found during this work) | None at 360, 1024, 1366, 1920 and 2560 px wide |

The interface was driven by hand through the development server against a new, empty, disposable database in the project's own throwaway cluster, first empty and then with nine records named "Fixture …" in two sites. Seen working there: every sidebar destination, folding the sidebar, `Ctrl+K`, the palette, Add item opening and an invalid save keeping the panel open, inventory filters, the condition multi-filter, row selection, the selection bar and its Assess form, asset tabs for equipment and for a supply, the Edit panel, and every remaining screen rendering in light and dark.

Not exercised in the redesigned interface, and therefore resting on the unchanged handlers and the earlier passing tests alone: submitting and reviewing a weekly report, a transfer with a discrepancy, a part return, procurement stages, a real workbook import, report print and export, the legacy account screens, Windows forced-colour mode, and 125 to 200 percent scaling.

## 8. The controls

Controls before: **630**. Matched in the redesigned source with the same kind, handler, options, form name and test id: **630**. Not matched: **0**. Controls now: **637** (the difference is the added entry points listed in the main document).

### Issues and work orders `/actions` and Asset › Issues and work

Source: `components/ActionsScreen.tsx` · 45 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** Filters: every matching record of the chosen site. Each form: one issue or one work order

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Refresh | button:button | `onClick={() => void load()}` | `loadError` |  | S |
| 2 | Site (was “Lab”) | select | `onChange={(event) => setFilter({ ...filter, lab: event.target.value })}` Options: 2. | `!item && lists AND shell.summary.labs.length > 1` |  | S |
| 3 | Priority | select | `onChange={(event) => setFilter({ ...filter, priority: event.target.value })}` Options: 2. | `!item && lists` |  | S |
| 4 | Work status | select | `onChange={(event) => setFilter({ ...filter, status: event.target.value })}` Options: 2. | `!item && lists` |  | S |
| 5 | Open only | input:checkbox | `onChange={(event) => setFilter({ ...filter, open: event.target.checked })}` | `!item && lists` |  | S |
| 6 | New work order | button:button | `onClick={() => setOpen({ kind: "order" })}` | `item && canWrite && lists` |  | S |
| 7 | {order.itemName} | Link | `href=/inventory/${order.itemId}` | `not (orders === null) AND not (orders.length === 0) AND each of orders AND !item` |  | S |
| 8 | Complete \| {labelOf(to)} | button:button | `onClick={() => setOpen({ kind: "step", id: order.id, to })}` | `not (orders === null) AND not (orders.length === 0) AND each of orders AND not (open?.id === order.id && open.kind === "step" && open.to) AN` |  | S |
| 9 | Reopen | button:button | `onClick={() => setOpen({ kind: "reopenOrder", id: order.id })}` | `not (orders === null) AND not (orders.length === 0) AND each of orders AND not (open?.id === order.id && open.kind === "step" && open.to) AN` |  | S |
| 10 | Show more work orders | button:button | `onClick={() => void showMore("orders")}` | `more.orders` |  | S |
| 11 | Report an issue | button:button | `onClick={() => setOpen({ kind: "issue" })}` | `item && canWrite && lists` |  | S |
| 12 | {issue.itemName} | Link | `href=/inventory/${issue.itemId}` | `not (issues === null) AND not (issues.length === 0) AND each of issues AND !item` |  | S |
| 13 | Record a resolution for ${issue.ref} | button:button | `onClick={() => setOpen({ kind: "resolve", id: issue.id })}` | `not (issues === null) AND not (issues.length === 0) AND each of issues AND not (open?.id === issue.id && open.kind === "resolve") AND not (o` |  | S |
| 14 | Reopen ${issue.ref} | button:button | `onClick={() => setOpen({ kind: "reopenIssue", id: issue.id })}` | `not (issues === null) AND not (issues.length === 0) AND each of issues AND not (open?.id === issue.id && open.kind === "resolve") AND not (o` |  | S |
| 15 | Create a work order for ${issue.ref} | button:button | `onClick={() => setOpen({ kind: "order", issueId: issue.id })}` | `not (issues === null) AND not (issues.length === 0) AND each of issues AND not (open?.id === issue.id && open.kind === "resolve") AND not (o` |  | S |
| 16 | Show more issues | button:button | `onClick={() => void showMore("issues")}` | `more.issues` |  | S |
| 17 | {option.label} | input:checkbox | `onChange={(event) => onChange(event.target.checked ? [...chosen, option.id] : chosen.filter((id) => id !== option.id))}` | `each of options` |  | S |
| 18 | Report an issue with {item.name} What is wrong? How many of the {item.quantity} are affec… | form | `onSubmit={(event) => { event.preventDefault(); void save<{ issue: TrackedIssue }>("issue.create", { itemId: item.id, sum` | always |  | S |
| 19 | What is wrong? | input:text | `onChange={(event) => setSummary(event.target.value)}` | always |  | S |
| 20 | First noticed | input:date | `onChange={(event) => setFirst(event.target.value)}` | always |  | S |
| 21 | Saving… \| Record issue | button:submit |  | always | `{busy}` | S |
| 22 | Cancel | button:button | `onClick={cancel}` | always |  | S |
| 23 | New work order for {item.name} Filled in from an assessment. Check it, then create the wo… | form | `onSubmit={(event) => { event.preventDefault(); void save<{ workOrder: WorkOrder }>("workorder.create", { itemId: item.id` | always |  | S |
| 24 | What needs doing? | input:text | `onChange={(event) => setForm({ ...form, title: event.target.value })}` | always |  | S |
| 25 | Priority | select | `onChange={(event) => setForm({ ...form, priorityId: event.target.value })}` Options: 1. | always |  | S |
| 26 | Owner | select | `onChange={(event) => setForm({ ...form, ownerId: event.target.value })}` Options: 2. | always |  | S |
| 27 | Due date | input:date | `onChange={(event) => setForm({ ...form, dueDate: event.target.value })}` | always |  | S |
| 28 | For which issue | select | `onChange={(event) => setForm({ ...form, issueId: event.target.value })}` Options: 2. | `issues.length > 0` |  | S |
| 29 | A test result is needed before this can be completed | input:checkbox | `onChange={(event) => setForm({ ...form, requiresTest: event.target.checked })}` | always |  | S |
| 30 | Saving… \| Create work order | button:submit |  | always | `{busy}` | S |
| 31 | Cancel | button:button | `onClick={cancel}` | always |  | S |
| 32 | Complete ${order.ref} \| ${order.ref}: ${toLabel} Completing records that this job is done | form | `onSubmit={(event) => { event.preventDefault(); void save<{ workOrder: WorkOrder }>("workorder.transition", { id: order.i` | always |  | S |
| 33 | What was done, and how it was checked | input:text | `onChange={(event) => setNote(event.target.value)}` | always |  | S |
| 34 | Outcome | input:text | `onChange={(event) => setOutcome(event.target.value)}` | `completing` |  | S |
| 35 | Test result (needed to complete) \| (optional) | input:text | `onChange={(event) => setTestResult(event.target.value)}` | `completing \|\| to.endsWith("under_testing")` |  | S |
| 36 | Saving… \| Complete work order \| Set to ${toLabel} | button:submit |  | always | `{busy}` | S |
| 37 | Cancel | button:button | `onClick={cancel}` | always |  | S |
| 38 | Record a resolution for {issue.ref} How many units are now resolved, of {issue.outstandin… | form | `onSubmit={(event) => { event.preventDefault(); void save<{ issue: TrackedIssue }>("issue.resolve", { id: issue.id, expec` | always |  | S |
| 39 | What was done, and how it was checked | input:text | `onChange={(event) => setNote(event.target.value)}` | always |  | S |
| 40 | Saving… \| Record resolution | button:submit |  | always | `{busy}` | S |
| 41 | Cancel | button:button | `onClick={cancel}` | always |  | S |
| 42 | {title} {label} {problem} Saving… \| {button} Cancel | form | `onSubmit={(event) => { event.preventDefault(); void save(action, { id, expectedVersion: version, note }, onSaved, onStal` | always |  | S |
| 43 | {label} | input:text | `onChange={(event) => setNote(event.target.value)}` | always |  | S |
| 44 | Saving… \| {button} | button:submit |  | always | `{busy}` | S |
| 45 | Cancel | button:button | `onClick={cancel}` | always |  | S |

### Add item panel (global)

Source: `components/AddItemPanel.tsx` · 24 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** One new record (or first site)

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Reopen | button:button | `onClick={() => { setDraftKept(false); shell.openAddItem(); }}` | `!open && draftKept` |  | S, R |
| 2 | Discard draft | button:button | `onClick={() => { clearDraft(user.id, FORM); setDraftKept(false); }}` | `!open && draftKept` |  | S, R |
| 3 | Close Add item | button:button | `onClick={close}` | `open` |  | S, R |
| 4 | Saved {saved.item.name} , tag {saved.item.tag} View in list Undoing… \| Undo Add another i | form | `onSubmit={submit}` | `open AND not (summary.addItemBlock) AND not (labs.length === 0)` |  | S, R |
| 5 | View in list | Link | `onClick={onClose} ; href=/inventory?highlight=${saved.item.id}` | `open AND not (summary.addItemBlock) AND not (labs.length === 0) AND saved && !saved.undone` |  | S, R |
| 6 | Undoing… \| Undo | button:button | `onClick={undo}` | `open AND not (summary.addItemBlock) AND not (labs.length === 0) AND saved && !saved.undone AND canUndo` | `{undoBusy}` | S, R |
| 7 | Add another item | button:button | `onClick={() => setShowForm(true)}` | `open AND not (summary.addItemBlock) AND not (labs.length === 0) AND saved && !saved.undone AND !showForm` |  | S, R |
| 8 | Add another item | button:button | `onClick={() => setShowForm(true)}` | `open AND not (summary.addItemBlock) AND not (labs.length === 0) AND saved?.undone AND !showForm` |  | S, R |
| 9 | {issue.message} | a | `onClick={(event) => { event.preventDefault(); document.getElementById(fieldId(issue.path))?.focus(); }} ; href=#${fieldI` | `open AND not (summary.addItemBlock) AND not (labs.length === 0) AND failure AND failure.issues.length > 0 AND each of failure.issues` |  | S, R |
| 10 | {card.label} {index + 1} {card.examples} | input:radio · name `kind` | `onChange={() => update({ kind: card.kind })}` | `open AND not (summary.addItemBlock) AND not (labs.length === 0) AND showForm AND each of KIND_CARDS` |  | S, R |
| 11 | Site (was “Lab”) | select | `onChange={(event) => update({ labId: event.target.value })}` Options: 2. | `open AND not (summary.addItemBlock) AND not (labs.length === 0) AND showForm AND not (labs.length === 1)` |  | S, R |
| 12 | Item name | input:text | `onChange={(event) => update({ name: event.target.value })}` | `open AND not (summary.addItemBlock) AND not (labs.length === 0) AND showForm` |  | S, R |
| 13 | {name} | button:button | `onClick={() => update({ name })}` | `open AND not (summary.addItemBlock) AND not (labs.length === 0) AND showForm AND !typed && recent.length > 0 AND each of recent` |  | S, R |
| 14 | Stock unit | select | `onChange={(event) => update({ stockUnit: event.target.value })}` Options: 1. | `open AND not (summary.addItemBlock) AND not (labs.length === 0) AND showForm AND supply` |  | S, R |
| 15 | One individual asset | input:radio · name `tracking` | `onChange={() => update({ tracking: "individual" })}` | `open AND not (summary.addItemBlock) AND not (labs.length === 0) AND showForm AND not (supply)` |  | S, R |
| 16 | Grouped quantity | input:radio · name `tracking` | `onChange={() => update({ tracking: "group" })}` | `open AND not (summary.addItemBlock) AND not (labs.length === 0) AND showForm AND not (supply)` |  | S, R |
| 17 | Optional details | summary |  | `open AND not (summary.addItemBlock) AND not (labs.length === 0) AND showForm` |  | S, R |
| 18 | Saving… \| Retry \| Save item | button:submit · name `intent` |  | `open AND not (summary.addItemBlock) AND not (labs.length === 0) AND showForm` | `{busy}` | S, R |
| 19 | Save & add another | button:submit · name `intent` |  | `open AND not (summary.addItemBlock) AND not (labs.length === 0) AND showForm` | `{busy}` | S, R |
| 20 | Cancel | button:button | `onClick={close}` | `open AND not (summary.addItemBlock) AND not (labs.length === 0) AND showForm` |  | S, R |
| 21 | Create your first site Items live in a site. Name it now; you can add the rest later. Sit… (was “Create your first lab Items live in a lab. Name it now; you ”) | form | `onSubmit={submit}` | always |  | S, R |
| 22 | Site name (was “Lab name”) | input:text | `onChange={(event) => setName(event.target.value)}` | always |  | S, R |
| 23 | Location (optional) | input:text | `onChange={(event) => setLocation(event.target.value)}` | always |  | S, R |
| 24 | Creating… \| Create site and continue (was “Creating… \| Create lab and continue”) | button:submit |  | always | `{busy}` | S, R |

### Shell (every screen)

Source: `components/AppShell.tsx` · 24 controls

- **Placement before:** Sidebar with an ungrouped first block and a folding Administration group; header with one find field, bell and Add item
- **Placement now:** Sidebar in four named groups (Workspace, Movement, Records, Configuration) that scrolls on its own; 54 px header: page context, command/search field with Ctrl+K and / shown, bell, Add item; palette footer lists its keys
- **Data scope:** Whole workspace

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | {entry.label} | Link | `onClick={inDrawer ? () => drawerRef.current?.close() : undefined} ; href={entry.href}` | always |  | S, R |
| 2 | Skip to content | a | `href=#main` | always |  | S, R |
| 3 | {collapsed ? "Show the menu names" : "Fold the menu to icons"} | button:button | `onClick={toggleCollapsed}` | always |  | S, R |
| 4 | Configuration (was “Administration”) | button:button | `onClick={toggleAdmin}` | `adminEntries.length > 0` |  | S, R |
| 5 | Menu | button:button · testid `nav-menu` | `onClick={openDrawer}` | always |  | S, R |
| 6 | Sign out | button:button | `onClick={signOut}` | `!user.localWorkspace` |  | S, R |
| 7 | Menu | dialog · testid `drawer` | `onClick={(event) => event.target === event.currentTarget && drawerRef.current?.close()}` | always |  | S, R |
| 8 | Close | button:button | `onClick={() => drawerRef.current?.close()}` | always |  | S, R |
| 9 | Sign out | button:button | `onClick={signOut}` | `!user.localWorkspace` |  | S, R |
| 10 | Jump to a screen or search inventory Ctrl+K / (was “Find a tag, item or screen Ctrl K”) | button:button | `onClick={openPalette}` | always |  | S, R |
| 11 | {unread > 0 ? `Notifications, ${unread} unread` : "Notifications"} | Link · testid `bell` | `href=/notifications` | always |  | S, R |
| 12 | Add item | button:button | `onClick={() => setAddItemOpen(true)}` | always | `{!summary.canAddItems}` | S, R |
| 13 | {toast.actionLabel} | button:button | `onClick={() => { toast.onAction?.(); setToast(null); }}` | `toast AND toast.actionLabel` |  | S, R |
| 14 | Dismiss message | button:button | `onClick={() => setToast(null)}` | `toast` |  | S, R |
| 15 | Find or jump | dialog |  | always |  | S, R |
| 16 | Find an item or jump to a screen {commands.map((command, index) => ( <li key={command.lab… | form | `onSubmit={(event) => { event.preventDefault(); runCommand(active); }}` | always |  | S, R |
| 17 | Find an item or jump to a screen | input:search | `onChange={(event) => { setQuery(event.target.value); setActive(0); }} ; onKeyDown={(event) => { if (event.key === "Arrow` | always |  | S, R |
| 18 | {command.label} {command.hint} | li[role=option] | `onClick={() => runCommand(index)}` | `each of commands` |  | S, R |
| 19 | Go | button:submit |  | always |  | S, R |
| 20 | Please sign in again Your session ended. Your unsaved entries are kept and your save cont… | dialog | `onCancel={(event) => event.preventDefault()}` | `!user.localWorkspace` |  | S, R |
| 21 | Please sign in again Your session ended. Your unsaved entries are kept and your save cont… | form | `onSubmit={submitSignIn}` | `!user.localWorkspace` |  | S, R |
| 22 | Login *(required)* | input:text · name `login` |  | `!user.localWorkspace` |  | S, R |
| 23 | Password *(required)* | input:password · name `password` |  | `!user.localWorkspace` |  | S, R |
| 24 | Signing in… \| Sign in | button:submit |  | `!user.localWorkspace` | `{signingIn}` | S, R |

### Asset › Assessment evidence

Source: `components/AssessmentAttachments.tsx` · 13 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** One assessment revision

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | (unlabelled container) | a | `href=/api/files/${attachment.fileId}?view=1` | `each of assessment.attachments AND attachment.mime.startsWith("image/")` |  | S |
| 2 | Download {attachment.name} | a | `href=/api/files/${attachment.fileId}` | `each of assessment.attachments AND not (attachment.mime.startsWith("image/"))` |  | S |
| 3 | Remove ${attachment.name} | button:button | `onClick={() => setRemoving(attachment.id)}` | `each of assessment.attachments AND canWrite AND not (removing === attachment.id)` |  | S |
| 4 | Why is it being removed? {issue} {form.problem} Removing… \| Remove attachment Cancel | form | `onSubmit={(event) => { event.preventDefault(); setIssue(null); void form.save("assessment.detach", { id: attachment.id,` | always |  | S |
| 5 | Why is it being removed? | input:text | `onChange={(event) => form.set(event.target.value)}` | always |  | S |
| 6 | Removing… \| Remove attachment | button:submit |  | always | `{form.busy}` | S |
| 7 | Cancel | button:button | `onClick={() => { form.abandon(); onCancel(); }}` | always | `{form.busy}` | S |
| 8 | Photo or PDF Sending {pending.fileName} … \| {value.fileName} has been sent and is waiting | form · testid `attach-form` | `onSubmit={(event) => { event.preventDefault(); void submit(); }}` | always |  | S |
| 9 | Choose a different file | button:button | `onClick={() => { setPicked(null); form.set({ ...value, fileId: null, fileName: null }); }}` | `not (sending) AND value.fileId` | `{form.busy}` | S |
| 10 | Photo or PDF | input:file | `onChange={(event) => { setPicked(event.target.files?.[0] ?? null); if (pending?.phase === "failed") releaseUpload(userId` | `not (sending) AND not (value.fileId)` | `{form.busy}` | S |
| 11 | What it shows (optional) | input:text | `onChange={(event) => form.set({ ...(form.raw() ?? value), caption: event.target.value })}` | always |  | S |
| 12 | Sending the file… \| Attaching… \| Attach | button:submit |  | always | `{form.busy \|\| sending}` | S |
| 13 | Stop waiting and choose again | button:button | `onClick={() => { // The file that was being sent is forgotten here too: the empty picker that replaces it must not still` | `sending` |  | S |

### Asset › Assessments tab

Source: `components/AssessmentsPanel.tsx` · 24 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** One record; a saved assessment is a new revision, never an edit

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Record an assessment | button:button | `onClick={() => { setSaved(null); openKept.set({}); }}` | `canWrite && lists && !open` |  | S |
| 2 | Try again | button:button | `onClick={() => { void load(); loadLists(); }}` | `error` |  | S |
| 3 | Create a work order from these findings | button:button | `onClick={() => createWork(saved)}` | `saved && saved.actions.some((action) => action.key !== NO_ACTION)` |  | S |
| 4 | I have read the current revision. Continue my amendment on it | button:button | `onClick={() => resumeOn(replacement)}` | `open?.amend && staleAmendment AND replacement` | `{unsettled}` | S |
| 5 | Discard my amendment | button:button | `onClick={discardAmendment}` | `open?.amend && staleAmendment` | `{unsettled}` | S |
| 6 | Amend ${entry.ref} | button:button | `onClick={() => { setSaved(null); openKept.set({ amend: entry.id }); }}` | `list && list.length > 0 AND each of list AND entry.current && canWrite && lists && !open` |  | S |
| 7 | Create a work order from ${entry.ref} | button:button | `onClick={() => createWork(entry)}` | `list && list.length > 0 AND each of list AND entry.current && canWrite && lists && !open AND entry.actions.some((action) => action.key !== N` |  | S |
| 8 | Amend ${amending.ref} \| Assess ${item.name} {item.tag} {item.name} , ${item.quantity} uni | form · testid `assessment-form` | `onSubmit={submit}` | always |  | S |
| 9 | Why is it being amended? | input:text | `onChange={(event) => set({ reason: event.target.value })}` | `amending` |  | S |
| 10 | When it was assessed | input:datetime-local | `onChange={(event) => set({ assessedAt: event.target.value })}` | always |  | S |
| 11 | What was inspected or tested | input:text | `onChange={(event) => set({ scope: event.target.value })}` | always |  | S |
| 12 | Does it work? | select | `onChange={(event) => patchGroup(index, { functionalConditionId: event.target.value })}` Options: 2. | `each of draft.groups` |  | S |
| 13 | Physical condition | select | `onChange={(event) => patchGroup(index, { physicalConditionId: event.target.value })}` Options: 2. | `each of draft.groups` |  | S |
| 14 | Note (optional) | input:text | `onChange={(event) => patchGroup(index, { note: event.target.value })}` | `each of draft.groups` |  | S |
| 15 | Remove this group | button:button | `onClick={() => set({ groups: draft.groups.filter((_, i) => i !== index) })}` | `each of draft.groups AND isGroup && draft.groups.length > 1` |  | S |
| 16 | Add a group in a different condition | button:button | `onClick={() => set({ groups: [...draft.groups, { quantity: Math.max(1, item.quantity - total), functionalConditionId: ""` | `isGroup` | `{total >= item.quantity \|\| draft.groups.length >= 20}` | S |
| 17 | {option.label} | input:checkbox | `onChange={(event) => toggle("issueTypes", option, event.target.checked)}` | `each of usable(lists.issueTypes, draft.issueTypes.map((type) => typ…` |  | S |
| 18 | {lists.issueTypes.find((option) => option.id === type.id)?.label} : how sure | select | `onChange={(event) => set({ issueTypes: draft.issueTypes.map((entry) => (entry.id === type.id ? { ...entry, evidence: eve` Options: 3. | `each of draft.issueTypes.filter((type) => keyOf(lists.issueTypes, t…` |  | S |
| 19 | {option.label} | input:checkbox | `onChange={(event) => toggle("actions", option, event.target.checked)}` | `each of usable(lists.actions, draft.actionIds)` |  | S |
| 20 | Recommendation | select | `onChange={(event) => set({ recommendationId: event.target.value })}` Options: 2. | always |  | S |
| 21 | Evidence and notes | input:text | `onChange={(event) => set({ notes: event.target.value })}` | always |  | S |
| 22 | Saving… \| Save as a new revision \| Save assessment | button:submit |  | always | `{saver.busy \|\| over}` | S |
| 23 | Cancel \| Discard and close \| Close and keep what I entered | button:button | `onClick={cancel}` | always | `{saver.busy}` | S |
| 24 | Checking… \| Check whether my amendment was saved | button:button | `onClick={() => void check()}` | `not (saver.state === "earlier")` | `{saver.busy}` | S |

### Sign in, first setup, change password (legacy account mode only)

Source: `components/AuthForms.tsx` · 10 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** One account

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | {label} | input:{shown ? "text" : "password"} · name `{name}` |  | always |  | S |
| 2 | Hide \| Show | button:button | `onClick={() => setShown(!shown)}` | always |  | S |
| 3 | {error} Login Signing in… \| Sign in | form | `onSubmit={submit}` | always |  | S |
| 4 | Login | input:text · name `login` |  | always |  | S |
| 5 | Signing in… \| Sign in | button:submit |  | always | `{busy}` | S |
| 6 | {label} | input:text · name `{name}` |  | always |  | S |
| 7 | {error} {text("organisationName", "Organisation or campus")} {text("name", "Your name")} … | form | `onSubmit={submit}` | always |  | S |
| 8 | Setting up… \| Create administrator | button:submit |  | always | `{busy}` | S |
| 9 | {error} Saving… \| Save password | form | `onSubmit={submit}` | always |  | S |
| 10 | Saving… \| Save password | button:submit |  | always | `{busy}` | S |

### Add multiple assets panel

Source: `components/BatchPanel.tsx` · 15 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** Every row of the grid, saved together or not at all

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Close Add multiple assets | button:button | `onClick={onClose}` | always |  | S |
| 2 | Kind {(["equipment", "tool"] as const).map((kind) => ( <label key={kind}> <input type="ra… | form | `onSubmit={next}` | `draft.step === 1` |  | S |
| 3 | Equipment \| Tool | input:radio · name `kind` | `onChange={() => update({ kind })}` | `draft.step === 1 AND each of ["equipment", "tool"] as const` |  | S |
| 4 | Site (was “Lab”) | select | `onChange={(event) => update({ labId: event.target.value })}` Options: 2. | `draft.step === 1 AND labs.length > 1` |  | S |
| 5 | Item name | input:text | `onChange={(event) => update({ name: event.target.value })}` | `draft.step === 1` |  | S |
| 6 | Model (optional) | input:text | `onChange={(event) => update({ model: event.target.value })}` | `draft.step === 1` |  | S |
| 7 | Location (optional) | input:text | `onChange={(event) => update({ location: event.target.value })}` | `draft.step === 1` |  | S |
| 8 | Next: tags and serials | button:submit |  | `draft.step === 1` |  | S |
| 9 | Cancel | button:button | `onClick={onClose}` | `draft.step === 1` |  | S |
| 10 | Leave Tag blank to get the next tag. Leave Serial blank if you do not know it: none is ma… | form | `onSubmit={save}` | `not (draft.step === 1)` |  | S |
| 11 | Row {issue.row! + 1} : {issue.message} | a | `onClick={(event) => { event.preventDefault(); document.getElementById(cellId(issue.row!, issue.path as Column))?.focus()` | `not (draft.step === 1) AND message AND each of issues .filter((issue) => issue.row !== undefined)` |  | S |
| 12 | ${label}, row ${index + 1} | input:text | `onChange={(event) => setCell(index, key, event.target.value)}` | `not (draft.step === 1) AND each of draft.rows.slice(0, draft.count) AND each of COLUMNS` |  | S |
| 13 | Saving… \| Save ${draft.count} assets | button:submit |  | `not (draft.step === 1)` | `{busy}` | S |
| 14 | Back to shared details | button:button | `onClick={() => update({ step: 1 })}` | `not (draft.step === 1)` |  | S |
| 15 | Cancel | button:button | `onClick={onClose}` | `not (draft.step === 1)` |  | S |

### Inventory archive job

Source: `components/BulkArchive.tsx` · 4 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** The items captured at confirmation, one request each

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Check again and carry on | button:button | `onClick={() => void run(userId)}` | `unknown` | `{job.running}` | S |
| 2 | Carry on | button:button | `onClick={() => void run(userId)}` | `!job.running && !unknown && waiting > 0` |  | S |
| 3 | Leave the other {waiting} as they are | button:button | `onClick={stop}` | `!job.running && !unknown && waiting > 0` |  | S |
| 4 | Done | button:button | `onClick={() => clearDraft(userId, KEY)}` | `!job.running && !unknown && waiting === 0` |  | S |

### Inventory selection bar

Source: `components/BulkBar.tsx` · 18 controls

- **Placement before:** Bar above the table
- **Placement now:** Same place, now sticky under the header while rows are ticked; confirmation forms open directly beneath it
- **Data scope:** Exactly the ticked rows as shown when the confirmation opened; never all filtered records

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Archive selected | button:button | `onClick={() => setMode("archive")}` | always | `{busy}` | S, R |
| 2 | Send selected to another site (was “Send selected to another lab”) | button:button | `onClick={() => setMode("send")}` | always | `{busy \|\| labs.length < 1}` | S, R |
| 3 | Assess selected | button:button | `onClick={() => setMode("assess")}` | always | `{busy}` | S, R |
| 4 | Clear selection | button:button | `onClick={onClear}` | always | `{busy}` | S, R |
| 5 | Archiving… \| Archive ${count} | button:button | `onClick={archiveAll}` | `mode === "archive"` | `{busy}` | S, R |
| 6 | Cancel | button:button | `onClick={() => setMode("idle")}` | `mode === "archive"` | `{busy}` | S, R |
| 7 | Send {items.length} item \| items to another site {items.map((item) => ( <li key={item.id} (was “Send {items.length} item \| items to another lab {items.map(”) | form · testid `bulk-send` | `onSubmit={(event) => { event.preventDefault(); // One transfer with one line per item: whole groups and single assets go` | always |  | S, R |
| 8 | Send to | select | `onChange={(event) => form.set({ ...form.value, toLabId: event.target.value })}` Options: 2. | always |  | S, R |
| 9 | Note (optional) | input:text | `onChange={(event) => form.set({ ...form.value, note: event.target.value })}` | always |  | S, R |
| 10 | Sending… \| Send | button:submit |  | always | `{form.busy \|\| !form.value.toLabId}` | S, R |
| 11 | Cancel | button:button | `onClick={() => { form.abandon(); onCancel(); }}` | always | `{form.busy}` | S, R |
| 12 | Close | button:button | `onClick={onCancel}` | `supplies.length > 0` |  | S, R |
| 13 | {label} | select | `onChange={(event) => form.set({ ...value, [key]: event.target.value })}` Options: 2. | always |  | S, R |
| 14 | Assess {items.length} item \| items ( {units} unit \| units ) as found alike Use this only | form · testid `bulk-assess` | `onSubmit={(event) => { event.preventDefault(); setIssue(null); void form.save<{ assessed: number }>( "assessment.bulk",` | always |  | S, R |
| 15 | What was checked (optional) | input:text | `onChange={(event) => form.set({ ...value, scope: event.target.value })}` | always |  | S, R |
| 16 | Notes (optional) | input:text | `onChange={(event) => form.set({ ...value, notes: event.target.value })}` | always |  | S, R |
| 17 | Saving… \| Record for ${items.length} ${items.length === 1 ? "item" : "items"} | button:submit |  | always | `{form.busy \|\| options === null}` | S, R |
| 18 | Cancel | button:button | `onClick={() => { form.abandon(); onCancel(); }}` | always | `{form.busy}` | S, R |

### Checklists `/checklists`

Source: `components/ChecklistsScreen.tsx` · 11 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** One checklist template version

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | New checklist | button:button | `onClick={() => setEditing({ labId: "" })}` | always |  | S |
| 2 | Edit ${template.name} | button:button | `onClick={() => setEditing({ labId: template.labId ?? "", from: template })}` | `not (templates === null) AND not (templates.length === 0) AND each of templates` |  | S |
| 3 | New version of ${from.name} \| New checklist Name Used by Every site without its own check (was “New version of ${from.name} \| New checklist Name Used by Ev”) | form | `onSubmit={submit}` | always |  | S |
| 4 | Name | input:text | `onChange={(event) => setName(event.target.value)}` | always |  | S |
| 5 | Used by | select | `onChange={(event) => setLab(event.target.value)}` Options: 2. | always | `{Boolean(from)}` | S |
| 6 | Check {index + 1} | input:text | `onChange={(event) => patch(index, { text: event.target.value })}` | `each of lines` |  | S |
| 7 | Must be answered | input:checkbox | `onChange={(event) => patch(index, { required: event.target.checked })}` | `each of lines` |  | S |
| 8 | Remove check ${index + 1} | button:button | `onClick={() => setLines(lines.filter((_, i) => i !== index))}` | `each of lines` | `{lines.length === 1}` | S |
| 9 | Add a check | button:button | `onClick={() => setLines([...lines, { text: "", required: true }])}` | always | `{lines.length >= 100}` | S |
| 10 | Saving… \| Save as a new version | button:submit |  | always | `{busy}` | S |
| 11 | Cancel | button:button | `onClick={cancel}` | always |  | S |

### Checkouts `/checkouts` and Asset › Custody

Source: `components/CheckoutsScreen.tsx` · 43 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** One record's units: handed out, outstanding, returned

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Refresh | button:button | `onClick={() => void load()}` | `error` |  | S |
| 2 | Hand out | button:button | `onClick={() => setOpen({ kind: "handout" })}` | `item && canWrite && canHandOut && !open` | `{free < 1}` | S |
| 3 | Show returned as well | input:checkbox | `onChange={(event) => setShowReturned(event.target.checked)}` | `!item` |  | S |
| 4 | Close | button:button | `onClick={() => setOpen(null)}` | `open?.kind === "handout" && open.requestId && data && !openRequests.some((entry) => entry.id === open.request…` |  | S |
| 5 | {entry.itemName} | Link | `href=/inventory/${entry.itemId}?tab=custody` | `not (data === null) AND not (data.checkouts.length === 0) AND each of data.checkouts AND !item` |  | S |
| 6 | Record the return of ${entry.ref} | button:button | `onClick={() => setOpen({ kind: "return", id: entry.id })}` | `not (data === null) AND not (data.checkouts.length === 0) AND each of data.checkouts AND not (open?.id === entry.id && open.kind === "return` |  | S |
| 7 | Close ${entry.ref}: found or lost | button:button | `onClick={() => setOpen({ kind: "recover", id: entry.id })}` | `not (data === null) AND not (data.checkouts.length === 0) AND each of data.checkouts AND not (open?.id === entry.id && open.kind === "return` |  | S |
| 8 | Show more | button:button | `onClick={() => void showMore()}` | `data?.nextCursor` |  | S |
| 9 | Request this item | button:button | `onClick={() => setOpen({ kind: "request" })}` | `item && !open` |  | S |
| 10 | {entry.itemName} | Link | `href=/inventory/${entry.itemId}?tab=custody` | `not (data && (item ? data.requests : openRequests).length === 0) AND each of item ? (data?.requests ?? []) : openRequests AND !item` |  | S |
| 11 | Hand out for ${entry.ref} | button:button | `onClick={() => setOpen({ kind: "handout", requestId: entry.id })}` | `not (data && (item ? data.requests : openRequests).length === 0) AND each of item ? (data?.requests ?? []) : openRequests AND not (open?.kin` | `{free < 1}` | S |
| 12 | ${own ? "Withdraw" : "Decline"} ${entry.ref} | button:button | `onClick={() => setOpen({ kind: "declineRequest", id: entry.id })}` | `not (data && (item ? data.requests : openRequests).length === 0) AND each of item ? (data?.requests ?? []) : openRequests AND not (open?.kin` |  | S |
| 13 | {form.problem} Saving… \| I have it I do not have it, or it is wrong | form | `onSubmit={(event) => { event.preventDefault(); void form.save("checkout.respond", { id: entry.id, expectedVersion: entry` | always |  | S |
| 14 | Saving… \| I have it | button:submit |  | always | `{form.busy}` | S |
| 15 | I do not have it, or it is wrong | button:button | `onClick={onDecline}` | always |  | S |
| 16 | Hand out {item.name} for ${request.ref} \| How many, of {most} that can go Who or where is | form · testid `handout-form` | `onSubmit={(event) => { event.preventDefault(); void form.save<{ checkout: Checkout }>("checkout.create", { itemId: item.` | always |  | S |
| 17 | {label} | input:radio · name `handout-kind` | `onChange={() => set({ recipientKind: kind, requireAcceptance: kind === "user" ? value.requireAcceptance : false })}` | `each of [ ...(!shell.user.localWorkspace ? [["user", "A staff membe…` |  | S |
| 18 | Staff member | select | `onChange={(event) => set({ recipientUserId: event.target.value })}` Options: 2. | `value.recipientKind === "user"` |  | S |
| 19 | Their name, and class or contact \| The place | input:text | `onChange={(event) => set({ recipientName: event.target.value })}` | `not (value.recipientKind === "user")` |  | S |
| 20 | What for (optional) | input:text | `onChange={(event) => set({ purpose: event.target.value })}` | always |  | S |
| 21 | Due back (optional) | input:date | `onChange={(event) => set({ dueDate: event.target.value })}` | always |  | S |
| 22 | Ask them to confirm they have received it | input:checkbox | `onChange={(event) => set({ requireAcceptance: event.target.checked })}` | `value.recipientKind === "user" && !shell.user.localWorkspace` |  | S |
| 23 | Saving… \| Hand out | button:submit |  | always | `{form.busy}` | S |
| 24 | Cancel | button:button | `onClick={() => { form.abandon(); onCancel(); }}` | always |  | S |
| 25 | Record the return of {entry.ref} How many came back, of {entry.outstanding} still out Not… | form | `onSubmit={(event) => { event.preventDefault(); void form.save<{ checkout: Checkout }>("checkout.return", { id: entry.id,` | always |  | S |
| 26 | What is known about the loss \| Where they were found, and who checked | input:text | `onChange={(event) => form.set({ ...form.value, note: event.target.value })}` | always |  | S |
| 27 | Saving… \| Record return | button:submit |  | always | `{form.busy}` | S |
| 28 | Cancel | button:button | `onClick={() => { form.abandon(); onCancel(); }}` | always |  | S |
| 29 | Request {item.name} A request asks the site's staff for the item. It does not set anythin… (was “Request {item.name} A request asks the lab's staff for the i”) | form | `onSubmit={(event) => { event.preventDefault(); void form.save<{ request: CheckoutRequest }>("request.create", { itemId:` | always |  | S |
| 30 | What for | input:text | `onChange={(event) => form.set({ ...value, purpose: event.target.value })}` | always |  | S |
| 31 | Needed by (optional) | input:date | `onChange={(event) => form.set({ ...value, neededBy: event.target.value })}` | always |  | S |
| 32 | Saving… \| Send request | button:submit |  | always | `{form.busy}` | S |
| 33 | Cancel | button:button | `onClick={() => { form.abandon(); onCancel(); }}` | always |  | S |
| 34 | {title} {label} {hint} {form.problem} Saving… \| {button} Cancel | form | `onSubmit={(event) => { event.preventDefault(); void form.save(action, payload(form.value), onSaved, onStale); }}` | always |  | S |
| 35 | {label} | input:text | `onChange={(event) => form.set(event.target.value)}` | always |  | S |
| 36 | Saving… \| {button} | button:submit |  | always | `{form.busy}` | S |
| 37 | Cancel | button:button | `onClick={() => { form.abandon(); onCancel(); }}` | always |  | S |
| 38 | {entry.ref} cannot be returned by {entry.recipient} What is true of the ${entry.outstandi… | form · testid `recover-form` | `onSubmit={(event) => { event.preventDefault(); void form.save<{ checkout: Checkout }>("checkout.recover", { id: entry.id` | always |  | S |
| 39 | Found: physically back in the site (was “Found: physically back in the lab”) | input:radio · name `{id}` | `onChange={() => form.set({ ...value, disposition: "found" })}` | always |  | S |
| 40 | Lost: cannot be found | input:radio · name `{id}` | `onChange={() => form.set({ ...value, disposition: "lost" })}` | always |  | S |
| 41 | What is known about the loss \| Where they were found, and who checked | input:text | `onChange={(event) => form.set({ ...value, note: event.target.value })}` | always |  | S |
| 42 | Saving… \| Write off as lost \| Record as found | button:submit |  | always | `{form.busy \|\| !value.disposition}` | S |
| 43 | Cancel | button:button | `onClick={() => { form.abandon(); onCancel(); }}` | always | `{form.busy}` | S |

### Custom fields `/custom-fields`

Source: `components/CustomFieldsScreen.tsx` · 13 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** One custom field definition

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Add a field | button:button | `onClick={() => openKept.set({})}` | `admin && !open && fields !== null` |  | S |
| 2 | Refresh | button:button | `onClick={() => void load()}` | `error` |  | S |
| 3 | Edit ${field.label} | button:button | `onClick={() => openKept.set({ id: field.id })}` | `not (fields === null) AND not (fields.length === 0) AND each of fields AND not (open?.id === field.id) AND admin && !open` |  | S |
| 4 | What the field is called {errorFor("label")} Asked for items classified as Choose a group… | form · testid `custom-field-form` | `onSubmit={(event) => { event.preventDefault(); setIssues([]); const body = { label: value.label, choices: value.choices,` | always |  | S |
| 5 | What the field is called | input:text | `onChange={(event) => form.set({ ...value, label: event.target.value })}` | always |  | S |
| 6 | Asked for items classified as | select | `onChange={(event) => form.set({ ...value, scopeId: event.target.value })}` Options: 2. | `!field` |  | S |
| 7 | Kind of answer | select | `onChange={(event) => form.set({ ...value, kind: event.target.value as Kind })}` Options: 1. | `!field` |  | S |
| 8 | Answers, one on each line | textarea | `onChange={(event) => form.set({ ...value, choices: event.target.value })}` | `value.kind === "choice"` |  | S |
| 9 | Must be answered when an item is added or edited | input:checkbox | `onChange={(event) => form.set({ ...value, required: event.target.checked })}` | always |  | S |
| 10 | Saving… \| Save field \| Add field | button:submit |  | always | `{form.busy}` | S |
| 11 | Cancel | button:button | `onClick={() => { form.abandon(); onCancel(); }}` | always | `{form.busy}` | S |
| 12 | Restore this field \| Archive this field {archive.problem} | form | `onSubmit={(event) => { event.preventDefault(); void archive.save<{ field: Field }>("customField.archive", { id: field.id` | `field` |  | S |
| 13 | Restore this field \| Archive this field | button:submit |  | `field` | `{archive.busy}` | S |

### Home `/`

Source: `components/HomeScreen.tsx` · 6 controls

- **Placement before:** Weekly inspections, attention, setup, activity, sites, recent, with the totals strip last
- **Placement now:** Totals strip first; Get started (only while no records exist); left column weekly inspections and activity; right column attention, sites, recently added
- **Data scope:** Records the person may see; totals are record counts, not unit quantities

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | {state.verb} weekly report for {lab.code} | Link | `href=/labs/${lab.id}/week/${friday}` | `summary.labs.length > 0 AND each of summary.labs` |  | S, R |
| 2 | Assign sites (was “Assign labs”) | Link | `href=/users` | `isAdmin && (summary.labs.length === 0 \|\| summary.techniciansWithoutLabs.length > 0) AND summary.techniciansWithoutLabs.length > 0` |  | S, R |
| 3 | {entry.name} | Link | `href=/inventory/${entry.itemId}` | `not (summary.activity.length === 0) AND each of summary.activity AND entry.itemId` |  | S, R |
| 4 | {lab.name} | Link | `href=/inventory?lab=${lab.id}` | `not (summary.labs.length === 0) AND each of summary.labs` |  | S, R |
| 5 | {item.name} | Link | `href=/inventory/${item.id}` | `not (recent.length === 0) AND each of recent` |  | S, R |
| 6 | ${total.value} ${total.label}. View all | Link | `href={total.href}` | `each of totals` |  | S, R |

### Import a workbook `/import`

Source: `components/ImportScreen.tsx` · 17 controls

- **Placement before:** Template card, upload, numbered preview sections, progress
- **Placement now:** Stage strip (get and choose, read, review and confirm, import and result) above the same sections in the same order; preview tables scroll inside their frame
- **Data scope:** One workbook. Nothing is saved before Import; imported weeks stay drafts

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Start with another workbook | button:button | `onClick={() => stage.clear()}` | `(stage.value.readJob \|\| stage.value.importJob) && !(importing.job && jobOpen(importing.job))` |  | S |
| 2 | Site (was “Lab”) | select | `onChange={(event) => setLabId(event.target.value)}` Options: 2. | always |  | S |
| 3 | Week ending (a Friday) | input:date | `onChange={(event) => setWeek(event.target.value)}` | always |  | S |
| 4 | Download the workbook | a | `href=/api/workbook-template?week=${week}${labId ? '&lab=${labId}' : ""}` | `valid` |  | S |
| 5 | Download the workbook | button:button |  | `not (valid)` | `true` | S |
| 6 | 1. Choose the filled-in workbook Excel workbook (.xlsx) {form.value.fileName} has been se… | form · testid `import-upload` | `onSubmit={(event) => { event.preventDefault(); void submit(); }}` | always |  | S |
| 7 | Excel workbook (.xlsx) | input:file | `onChange={(event) => setPicked(event.target.files?.[0] ?? null)}` | `not (form.value.fileId)` |  | S |
| 8 | Sending the workbook… \| Starting… \| Read the workbook | button:submit |  | always | `{form.busy \|\| sending}` | S |
| 9 | 2. What was found in {preview.fileName} {preview.weeks.length} weekly tab \| tabs , {previ | form · testid `import-preview` | `onSubmit={(event) => { event.preventDefault(); setIssue(null); if (Object.keys(rooms).length === 0) return setIssue("Say` | always |  | S |
| 10 | {preview.problemCount} thing \| things in the workbook cannot be used as they are | summary |  | `preview.problemCount > 0` |  | S |
| 11 | {room.room} ( {room.items} item \| items ) | select | `onChange={(event) => form.set({ ...value, rooms: { ...value.rooms, [room.room]: event.target.value } })}` Options: 2. | `each of preview.rooms` |  | S |
| 12 | {week.sheet} {week.rows} row \| rows , ${week.skipped} left out \| , prepared by ${week.pr | input:checkbox | `onChange={(event) => set({ use: event.target.checked })}` | `each of preview.weeks` |  | S |
| 13 | Week ending (a Friday) | input:date | `onChange={(event) => set({ date: event.target.value, use: true })}` | `each of preview.weeks` |  | S |
| 14 | Raise these as issues and work orders | input:checkbox | `onChange={(event) => form.set({ ...value, raise: event.target.checked })}` | always | `{stale}` | S |
| 15 | Starting… \| Import ${Object.keys(weeks).length} ${Object.keys(weeks).length === 1 ? "week | button:submit |  | always | `{form.busy}` | S |
| 16 | Week ending {formatDate(week.weekEnding)} | Link | `href=/labs/${labId}/week/${week.weekEnding}` | `result.weeks.length > 0 && labIds.length > 0 AND each of result.weeks` |  | S |
| 17 | What was left out, and why ( {result.skipped.length} ) | summary |  | `result.skipped.length > 0` |  | S |

### Inventory `/inventory`

Source: `components/InventoryScreen.tsx` · 24 controls

- **Placement before:** Page head; loose filter toolbar; separate saved-views card; table
- **Placement now:** Page head (Add multiple assets); one tools panel: row 1 search, site, category, sort; row 2 classification, condition, issue, action, archived, reset; row 3 saved views and Columns; count line; sticky selection bar; table in its own sideways-scrolling region with sortable Tag and Name headers; row actions at the row end
- **Data scope:** Filters and sort: every record that matches. Row actions: that one record. Header checkbox: the rows loaded on this page only

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Add multiple assets | button:button | `onClick={() => setBatch(true)}` | always | `{!canWrite}` | S, R |
| 2 | Search Search Site All sites {summary.labs.map((entry) => ( <option key={entry.id} value=… (was “Search Search Lab All labs {summary.labs.map((entry) => ( <o”) | form[role=search] | `onSubmit={(event) => { event.preventDefault(); setFilter({ q: search.trim() }); }}` | always |  | S, R |
| 3 | Search | input:search | `onChange={(event) => setSearch(event.target.value)}` | always |  | S, R |
| 4 | Search | button:submit |  | always |  | S, R |
| 5 | Site (was “Lab”) | select | `onChange={(event) => setFilter({ lab: event.target.value })}` Options: 2. | `summary.labs.length > 1` |  | S, R |
| 6 | Category | select | `onChange={(event) => setFilter({ kind: event.target.value })}` Options: 4. | always |  | S, R |
| 7 | Product group | select | `onChange={(event) => setFilter({ pgroup: event.target.value, pcat: "", ptype: "" })}` Options: 3. | `reference` |  | S, R |
| 8 | Product category | select | `onChange={(event) => setFilter({ pcat: event.target.value, ptype: "" })}` Options: 2. | `reference AND filter.pgroup && filter.pgroup !== "none"` |  | S, R |
| 9 | Product type | select | `onChange={(event) => setFilter({ ptype: event.target.value })}` Options: 2. | `reference AND filter.pcat` |  | S, R |
| 10 | Sort by | select | `onChange={(event) => setFilter({ sort: event.target.value })}` Options: 4. | always |  | S, R |
| 11 | Show archived and retired | input:checkbox | `onChange={(event) => setFilter({ archived: event.target.checked ? "1" : "" })}` | always |  | S, R |
| 12 | Refresh | button:button | `onClick={() => void load()}` | `loadError` |  | S, R |
| 13 | Clear filters | button:button | `onClick={() => { setSearch(""); router.replace(pathname); }}` | `not (items === null) AND items.length === 0 AND filtered` |  | S, R |
| 14 | Add your first item | button:button | `onClick={shell.openAddItem}` | `not (items === null) AND items.length === 0 AND not (filtered) AND canWrite` |  | S, R |
| 15 | Select all ${items.length} items shown on this page | input:checkbox | `onChange={(event) => setSelected(event.target.checked ? new Set(items.map((item) => item.id)) : new Set())}` | `not (items === null) AND not (items.length === 0) AND canWrite` |  | S, R |
| 16 | Select ${item.name} ${item.tag} | input:checkbox | `onChange={(event) => { const next = new Set(selected); if (event.target.checked) next.add(item.id); else next.delete(ite` | `not (items === null) AND not (items.length === 0) AND each of items AND canWrite` |  | S, R |
| 17 | {item.name} | Link | `href=/inventory/${item.id}` | `not (items === null) AND not (items.length === 0) AND each of items` |  | S, R |
| 18 | Receive stock of ${item.name} ${item.tag} | button:button | `onClick={() => setStock({ item, mode: "receive" })}` | `not (items === null) AND not (items.length === 0) AND each of items AND canWrite AND item.tracking === "stock" && !item.archived && item.lif` |  | S, R |
| 19 | Use stock of ${item.name} ${item.tag} | button:button | `onClick={() => setStock({ item, mode: "use" })}` | `not (items === null) AND not (items.length === 0) AND each of items AND canWrite AND item.tracking === "stock" && !item.archived && item.lif` |  | S, R |
| 20 | Edit ${item.name} ${item.tag} | button:button | `onClick={() => setEditing(item.id)}` | `not (items === null) AND not (items.length === 0) AND each of items AND canWrite` | `{item.archived}` | S, R |
| 21 | Transfer ${item.name} ${item.tag} | button:button | `onClick={() => setMoving(item)}` | `not (items === null) AND not (items.length === 0) AND each of items AND canWrite AND summary.labs.length > 1` | `{item.archived \|\| item.inTransit \|\| item.lifecycle !== "active"}` | S, R |
| 22 | Restore ${item.name} ${item.tag} | button:button | `onClick={() => void setArchived(item, false)}` | `not (items === null) AND not (items.length === 0) AND each of items AND canWrite AND item.archived` |  | S, R |
| 23 | Archive ${item.name} ${item.tag} | button:button | `onClick={() => void setArchived(item, true)}` | `not (items === null) AND not (items.length === 0) AND each of items AND canWrite AND not (item.archived)` | `{item.inTransit}` | S, R |
| 24 | Loading… \| Show more items | button:button | `onClick={loadMore}` | `not (items === null) AND not (items.length === 0) AND nextCursor` | `{loadingMore}` | S, R |

### Asset details `/inventory/[id]`

Source: `components/ItemDetailScreen.tsx` · 13 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** This one record

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Try again | button:button | `onClick={() => void load()}` | `error && !item` |  | S, R |
| 2 | Back to Inventory | Link | `href=/inventory` | `error && !item` |  | S, R |
| 3 | Inventory | Link | `href=/inventory` | always |  | S, R |
| 4 | Edit | button:button | `onClick={() => setEditing(true)}` | `summary.canAddItems && !item.archived` |  | S, R |
| 5 | Retire or dispose | button:button | `onClick={() => setRetiring(!retiring)}` | `summary.canAddItems && !item.archived AND item.lifecycle === "active"` | `{item.inTransit}` | S, R |
| 6 | Bring back into use | button:button | `onClick={() => setRetiring(!retiring)}` | `summary.canAddItems && !item.archived AND not (item.lifecycle === "active") AND shell.user.role === "administrator"` |  | S, R |
| 7 | {label} | tab | `onClick={() => setTab(key)} ; onKeyDown={(event) => { if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") retur` | `each of [["details", "Details"], ...(item.tracking === "stock" ? ([…` |  | S, R |
| 8 | Try again | button:button | `onClick={() => { setMovementsError(false); setMovements(null); setTab("details"); setTimeout(() => setTab("stock"), 0);` | `not (movements === null) AND movementsError` |  | S, R |
| 9 | Bring back into use \| Retire or dispose What happened to it? Retired: kept but no longer  | form | `onSubmit={submit}` | always |  | S, R |
| 10 | Retired: kept but no longer used | input:radio · name `lifecycle` | `onChange={() => setLifecycle("retired")}` | `!restoring` |  | S, R |
| 11 | Disposed of: no longer here | input:radio · name `lifecycle` | `onChange={() => setLifecycle("disposed")}` | `!restoring` |  | S, R |
| 12 | Reason | input:text | `onChange={(event) => setReason(event.target.value)}` | always |  | S, R |
| 13 | Saving… \| Bring back into use \| Save | button:submit |  | always | `{busy}` | S, R |

### Edit item panel

Source: `components/ItemEditPanel.tsx` · 10 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** This one record, against the version shown

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Close Edit item | button:button | `onClick={close}` | always |  | S, R |
| 2 | {detail.tag} {detail.labCode} – {detail.labName} {message} {issues.map((issue) => ( <li k… | form | `onSubmit={submit}` | `not (!values \|\| !detail)` |  | S, R |
| 3 | {issue.message} | a | `onClick={(event) => { event.preventDefault(); document.getElementById(fieldId(issue.path))?.focus(); }} ; href=#${fieldI` | `not (!values \|\| !detail) AND message AND issues.length > 0 AND each of issues` |  | S, R |
| 4 | Item name | input:text | `onChange={(event) => change({ name: event.target.value })}` | `not (!values \|\| !detail)` |  | S, R |
| 5 | Saving… \| Save changes | button:submit |  | `not (!values \|\| !detail)` | `{state === "saving" \|\| state === "clean"}` | S, R |
| 6 | Cancel | button:button | `onClick={close}` | `not (!values \|\| !detail)` |  | S, R |
| 7 | Someone else changed this item Nothing was overwritten. Compare the saved version with yo… | dialog | `onCancel={(event) => event.preventDefault()}` | always |  | S, R |
| 8 | Keep my edits and review | button:button | `onClick={() => { if (latest) { setVersion(latest.version); // The person has now seen the newer version: the draft conti` | always |  | S, R |
| 9 | Discard my edits | button:button | `onClick={() => { if (latest) { setDetail(latest); setValues(toValues(latest)); setVersion(latest.version); } clearDraft(` | always |  | S, R |
| 10 | View latest | a | `href=/inventory/${itemId}` | always |  | S, R |

### Item fields (Add and Edit panels)

Source: `components/ItemFields.tsx` · 11 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** The record being added or edited

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | One fewer | button:button | `onClick={() => clamp(value - 1)}` | always | `{value <= min}` | S |
| 2 | {label} | input:number | `onChange={(event) => clamp(event.target.valueAsNumber)}` | always |  | S |
| 3 | One more | button:button | `onClick={() => clamp(value + 1)}` | always |  | S |
| 4 | {props.label} | input:{props.type ?? "text"} | `onChange={(event) => props.onChange(event.target.value)}` | always |  | S |
| 5 | Open it | Link | `href=/inventory/${hit.id}` | `hit.id` |  | S |
| 6 | Add computer specifications | button:button | `onClick={() => setSpecsOpen(true)}` | `not (showSpecs)` |  | S |
| 7 | Notes | textarea | `onChange={(event) => onChange({ notes: event.target.value })}` | always |  | S |
| 8 | Product group | select | `onChange={(event) => { setGroupId(event.target.value); setCategoryId(""); dropType("The product type was cleared because` Options: 2. | always |  | S |
| 9 | Category | select | `onChange={(event) => { setCategoryId(event.target.value); dropType("The product type was cleared because the category ch` Options: 2. | always | `{!groupId}` | S |
| 10 | Product type | select | `onChange={(event) => { setCleared(null); onChange(event.target.value); }}` Options: 2. | always | `{!categoryId}` | S |
| 11 | {label} | select | `onChange={(event) => set(field.id, event.target.value)}` Options: 2. | `each of fields` |  | S |

### Background work `/jobs`

Source: `components/JobsScreen.tsx` · 5 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** One job

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Stopping… \| Stop {form.problem} | form | `onSubmit={(event) => { event.preventDefault(); void form.save("job.cancel", { id: job.id }, onChanged, onChanged); }}` | always |  | S |
| 2 | Stopping… \| Stop | button:submit |  | always | `{form.busy}` | S |
| 3 | Refresh | button:button | `onClick={() => void load()}` | `error` |  | S |
| 4 | Download {job.file.name} | a | `href=/api/files/${job.file.id}` | `not (jobs === null) AND not (jobs.length === 0) AND each of jobs AND job.status === "done" && job.file` |  | S |
| 5 | Open the import | a | `href=/import?job=${job.id}` | `not (jobs === null) AND not (jobs.length === 0) AND each of jobs AND job.status === "done" && job.kind.startsWith("workbook.")` |  | S |

### Sites `/labs`

Source: `components/LabsScreen.tsx` · 12 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** One site

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Add site (was “Add lab”) | button:button | `onClick={() => setAdding(true)}` | `isAdmin` |  | S |
| 2 | Refresh | button:button | `onClick={() => void load()}` | `loadError` |  | S |
| 3 | Create your first site (was “Create your first lab”) | button:button | `onClick={() => setAdding(true)}` | `not (labs === null) AND labs.length === 0 AND isAdmin && !adding` |  | S |
| 4 | Weekly inspection of ${lab.name} | Link | `href=/labs/${lab.id}/week/${fridayOnOrAfter(todayIn())}` | `not (labs === null) AND not (labs.length === 0) AND each of labs AND not (editing === lab.id) AND !lab.archived` |  | S |
| 5 | Open inventory | Link | `href=/inventory?lab=${lab.id}` | `not (labs === null) AND not (labs.length === 0) AND each of labs AND not (editing === lab.id) AND !lab.archived` |  | S |
| 6 | Edit ${lab.name} | button:button | `onClick={() => setEditing(lab.id)}` | `not (labs === null) AND not (labs.length === 0) AND each of labs AND not (editing === lab.id) AND isAdmin && !lab.archived` |  | S |
| 7 | Restore ${lab.name} | button:button | `onClick={() => void setArchived(lab, false)}` | `not (labs === null) AND not (labs.length === 0) AND each of labs AND not (editing === lab.id) AND isAdmin AND lab.archived` |  | S |
| 8 | Archive ${lab.name} | button:button | `onClick={() => void setArchived(lab, true)}` | `not (labs === null) AND not (labs.length === 0) AND each of labs AND not (editing === lab.id) AND isAdmin AND not (lab.archived)` |  | S |
| 9 | {label} | input:text | `onChange={(event) => setForm({ ...form, [path]: event.target.value })}` | always |  | S |
| 10 | {title} {error} {field("name", "Site name", "For example Main workshop.")} {field("code",… (was “{title} {error} {field("name", "Lab name", "For example Elec”) | form | `onSubmit={submit}` | always |  | S |
| 11 | Saving… \| Save changes \| Create site (was “Saving… \| Save changes \| Create lab”) | button:submit |  | always | `{busy}` | S |
| 12 | Cancel | button:button | `onClick={onCancel}` | always |  | S |

### Licences `/licences`

Source: `components/LicencesScreen.tsx` · 49 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** One licence and its seats

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Add a licence | button:button | `onClick={() => setOpen({ kind: "new" })}` | `canWrite && lists && !open` |  | S |
| 2 | Try again | button:button | `onClick={() => { void load(); if (!lists) loadLists(); }}` | `error` |  | S |
| 3 | Find a licence Site All sites {labs.map((lab) => ( <option key={lab.id} value={lab.id}> {… (was “Find a licence Lab All labs {labs.map((lab) => ( <option key”) | form[role=search] | `onSubmit={(event) => { event.preventDefault(); setFilter({ ...filter, q: search.trim() }); }}` | always |  | S |
| 4 | Find a licence | input:search | `onChange={(event) => setSearch(event.target.value)}` | always |  | S |
| 5 | Site (was “Lab”) | select | `onChange={(event) => setFilter({ ...filter, lab: event.target.value })}` Options: 2. | `labs.length > 1` |  | S |
| 6 | Status | select | `onChange={(event) => setFilter({ ...filter, status: event.target.value })}` Options: 2. | `lists?.lifecycle_status` |  | S |
| 7 | Expired or expiring within {SOON_DAYS} days | input:checkbox | `onChange={(event) => setFilter({ ...filter, soon: event.target.checked })}` | always |  | S |
| 8 | Show archived | input:checkbox | `onChange={(event) => setFilter({ ...filter, archived: event.target.checked })}` | always |  | S |
| 9 | Search | button:submit |  | always |  | S |
| 10 | Hide seats \| Show seats | button:button | `onClick={() => (detail ? setDetails(({ [licence.id]: _closed, ...rest }) => rest) : void loadDetail(licence.id))}` | `not (data === null) AND not (data.licences.length === 0) AND each of data.licences AND not (open?.id === licence.id && open.kind === "edit"` |  | S |
| 11 | Give a seat of ${licence.name} | button:button | `onClick={() => setOpen({ kind: "seat", id: licence.id })}` | `not (data === null) AND not (data.licences.length === 0) AND each of data.licences AND not (open?.id === licence.id && open.kind === "edit"` | `{!mayGive}` | S |
| 12 | Edit ${licence.name} | button:button | `onClick={() => setOpen({ kind: "edit", id: licence.id })}` | `not (data === null) AND not (data.licences.length === 0) AND each of data.licences AND not (open?.id === licence.id && open.kind === "edit"` |  | S |
| 13 | {seat.holder} | Link | `href=/inventory/${seat.itemId}` | `not (data === null) AND not (data.licences.length === 0) AND each of data.licences AND detail AND each of detail.seats AND seat.itemId` |  | S |
| 14 | Release the seat held by ${seat.holder} | button:button | `onClick={() => setOpen({ kind: "release", id: licence.id, seatId: seat.id })}` | `not (data === null) AND not (data.licences.length === 0) AND each of data.licences AND detail AND each of detail.seats AND not (seat.release` |  | S |
| 15 | Show more licences | button:button | `onClick={() => void showMore()}` | `data?.nextCursor` |  | S |
| 16 | Hide key | button:button | `onClick={() => setKey(null)}` | `key !== null` |  | S |
| 17 | Show the key of ${licence.name} | button:button | `onClick={async () => { try { setKey((await post<{ key: string \| null }>('/api/licences/${licence.id}/key', {})).key ?? "` | always |  | S |
| 18 | Restore \| Archive {form.problem} | form | `onSubmit={(event) => { event.preventDefault(); void form.save<Detail>(licence.archived ? "licence.restore" : "licence.ar` | always |  | S |
| 19 | ${licence.archived ? "Restore" : "Archive"} ${licence.name} | button:submit |  | always | `{form.busy}` | S |
| 20 | Edit ${licence.ref} \| Add a licence Site that holds it {labs.map((lab) => ( <option key={ (was “Edit ${licence.ref} \| Add a licence Lab that holds it {labs”) | form · testid `licence-form` | `onSubmit={submit}` | always |  | S |
| 21 | Site that holds it (was “Lab that holds it”) | select | `onChange={(event) => set({ labId: event.target.value })}` Options: 1. | `!licence` |  | S |
| 22 | Name | input:text | `onChange={(event) => set({ name: event.target.value })}` | always |  | S |
| 23 | Publisher (optional) | input:text | `onChange={(event) => set({ publisher: event.target.value })}` | always |  | S |
| 24 | Start date (optional) | input:date | `onChange={(event) => set({ startDate: event.target.value })}` | always |  | S |
| 25 | Expiry date (leave empty if it does not expire) | input:date | `onChange={(event) => set({ expiryDate: event.target.value })}` | always |  | S |
| 26 | {label} | select | `onChange={(event) => set({ facets: { ...value.facets, [key]: event.target.value } })}` Options: 2. | `each of FACETS` |  | S |
| 27 | {option.label} | input:checkbox | `onChange={(event) => set({ tags: event.target.checked ? [...value.tags, option.id] : value.tags.filter((tag) => tag !==` | `each of usable("program_tags")` |  | S |
| 28 | Purchase reference (optional) | input:text | `onChange={(event) => set({ purchaseReference: event.target.value })}` | always |  | S |
| 29 | Cost (optional) | input:text | `onChange={(event) => set({ cost: event.target.value })}` | always |  | S |
| 30 | Currency | input:text | `onChange={(event) => set({ currency: event.target.value.toUpperCase().slice(0, 3) })}` | always |  | S |
| 31 | Replace the stored key (optional) \| Key or activation code (optional) | input:text | `onChange={(event) => set({ licenceKey: event.target.value, removeKey: false })}` | always | `{value.removeKey}` | S |
| 32 | Remove the stored key | input:checkbox | `onChange={(event) => set({ removeKey: event.target.checked, licenceKey: "" })}` | `licence?.hasKey` |  | S |
| 33 | Notes (optional) | input:text | `onChange={(event) => set({ notes: event.target.value })}` | always |  | S |
| 34 | Saving… \| Save licence \| Add licence | button:submit |  | always | `{form.busy}` | S |
| 35 | Cancel | button:button | `onClick={() => { form.abandon(); onCancel(); }}` | always | `{form.busy}` | S |
| 36 | Give a seat of {licence.name} ( {licence.seatsFree} free) Who or what is the seat for? {(… | form · testid `seat-form` | `onSubmit={(event) => { event.preventDefault(); void form.save<Detail>("seat.assign", { licenceId: licence.id, holderKind` | always |  | S |
| 37 | {label} | input:radio · name `seat-kind-${licence.id}` | `onChange={() => set({ holderKind: kind })}` | `each of [ ["item", "Equipment in this lab"], ["user", "A staff memb…` |  | S |
| 38 | Find the equipment by name or tag | input:search | `onChange={(event) => setSearch(event.target.value)} ; onKeyDown={(event) => { if (event.key === "Enter") { event.prevent` | `value.holderKind === "item"` |  | S |
| 39 | Find | button:button | `onClick={() => void find()}` | `value.holderKind === "item"` |  | S |
| 40 | {item.tag} {item.name} | button:button | `onClick={() => set({ itemId: item.id, itemLabel: '${item.tag} ${item.name}' })}` | `value.holderKind === "item" AND found AND not (found.length === 0) AND each of found.slice(0, 12)` |  | S |
| 41 | Staff member | select | `onChange={(event) => set({ userId: event.target.value })}` Options: 2. | `value.holderKind === "user"` |  | S |
| 42 | Their name | input:text | `onChange={(event) => set({ holderName: event.target.value })}` | `value.holderKind === "person"` |  | S |
| 43 | Note (optional) | input:text | `onChange={(event) => set({ note: event.target.value })}` | always |  | S |
| 44 | Saving… \| Give seat | button:submit |  | always | `{form.busy}` | S |
| 45 | Cancel | button:button | `onClick={() => { form.abandon(); onCancel(); }}` | always | `{form.busy}` | S |
| 46 | Why is it being released? (optional) {form.problem} Saving… \| Release seat Cancel | form | `onSubmit={(event) => { event.preventDefault(); void form.save<Detail>("seat.release", { id: seat.id, note: form.value },` | always |  | S |
| 47 | Why is it being released? (optional) | input:text | `onChange={(event) => form.set(event.target.value)}` | always |  | S |
| 48 | Saving… \| Release seat | button:submit |  | always | `{form.busy}` | S |
| 49 | Cancel | button:button | `onClick={() => { form.abandon(); onCancel(); }}` | always | `{form.busy}` | S |

### Inventory list tools

Source: `components/ListTools.tsx` · 10 controls

- **Placement before:** Separate card under the filters
- **Placement now:** Third row of the inventory tools panel; Columns opens leftwards at the right edge
- **Data scope:** Saved views: the person's own, per screen. Columns: this device

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | {label} Any \| {names.join(" or ")} \| ${names.length} chosen | summary |  | always |  | S, R |
| 2 | {choice.label} | input:checkbox | `onChange={(event) => toggle(choice.value, event.target.checked)}` | `each of choices` |  | S, R |
| 3 | Clear | button:button | `onClick={() => onChange("")}` | `chosen.length > 0` |  | S, R |
| 4 | Saved view | select | `onChange={(event) => { setChosen(event.target.value); const view = views.find((entry) => entry.id === event.target.value` Options: 2. | `views.length > 0` |  | S, R |
| 5 | Delete this view | button:button | `onClick={async () => (await run("view.delete", { id: chosen }, "View deleted.")) && setChosen("")}` | `views.length > 0 AND chosen` | `{busy}` | S, R |
| 6 | Save these filters and columns as Save view | form | `onSubmit={async (event) => { event.preventDefault(); if (await run("view.save", { screen, name, query, hiddenColumns },` | always |  | S, R |
| 7 | Save these filters and columns as | input:text | `onChange={(event) => setName(event.target.value)}` | always |  | S, R |
| 8 | Save view | button:submit |  | always | `{busy \|\| !name.trim()}` | S, R |
| 9 | Columns | summary |  | always |  | S, R |
| 10 | {column.label} | input:checkbox | `onChange={(event) => onChange(event.target.checked ? hidden.filter((key) => key !== column.key) : [...hidden, column.key` | `each of columns` |  | S, R |

### Notifications `/notifications`

Source: `components/NotificationsScreen.tsx` · 5 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** The person's own notifications

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | {line.count} {line.label} | Link | `href={line.href}` | `not (lines.length === 0) AND each of lines` |  | S |
| 2 | Mark all {data.unread} as read | button:button | `onClick={() => void markRead()}` | `data && data.unread > 0` |  | S |
| 3 | Open | Link | `onClick={() => !entry.read && void markRead([entry.id])} ; href={entry.href}` | `not (data === null) AND not (data.notifications.length === 0) AND each of data.notifications` |  | S |
| 4 | Mark as read | button:button | `onClick={() => void markRead([entry.id])}` | `not (data === null) AND not (data.notifications.length === 0) AND each of data.notifications AND !entry.read` |  | S |
| 5 | Show older | button:button | `onClick={() => void showMore()}` | `data?.nextCursor` |  | S |

### Asset › Parts and licences

Source: `components/PartsPanel.tsx` · 17 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** One record and what is fitted in it

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Try again | button:button | `onClick={() => void load()}` | `error && !view` |  | S |
| 2 | Fit this into another item | button:button | `onClick={() => openKept.set({ kind: "fit" })}` | `canWrite && !view.parent && !open` |  | S |
| 3 | {view.parent.name} | Link | `href=/inventory/${view.parent.id}` | `view.parent` |  | S |
| 4 | Take it out of {view.parent.tag} | button:button | `onClick={() => openKept.set({ kind: "takeOut", id: item.id })}` | `view.parent AND not (open?.kind === "takeOut" && open.id === item.id) AND canWrite` |  | S |
| 5 | {part.name} | Link | `href=/inventory/${part.id}` | `view.parts.length > 0 AND each of view.parts` |  | S |
| 6 | Take ${part.name} ${part.tag} out | button:button | `onClick={() => openKept.set({ kind: "takeOut", id: part.id })}` | `view.parts.length > 0 AND each of view.parts AND not (open?.kind === "takeOut" && open.id === part.id) AND canWrite` |  | S |
| 7 | Licences | Link | `href=/licences` | `view.seats.length > 0` |  | S |
| 8 | Fit {item.name} into another item Find the item it is fitted in, by name or tag Find Chos… | form · testid `fit-form` | `onSubmit={(event) => { event.preventDefault(); void form.save("item.attach", { id: item.id, expectedVersion: item.versio` | always |  | S |
| 9 | Find the item it is fitted in, by name or tag | input:search | `onChange={(event) => setSearch(event.target.value)} ; onKeyDown={(event) => { if (event.key === "Enter") { event.prevent` | always |  | S |
| 10 | Find | button:button | `onClick={() => void find()}` | always |  | S |
| 11 | {entry.tag} {entry.name} | button:button | `onClick={() => form.set({ parentId: entry.id, parentLabel: '${entry.tag} ${entry.name}' })}` | `found AND not (found.length === 0) AND each of found.slice(0, 12)` |  | S |
| 12 | Saving… \| Fit it in | button:submit |  | always | `{form.busy \|\| !form.value.parentId}` | S |
| 13 | Cancel | button:button | `onClick={() => { form.abandon(); onCancel(); }}` | always | `{form.busy}` | S |
| 14 | Why is {part.name} being taken out of {from} ? (optional) {form.problem} Saving… \| Take o | form | `onSubmit={(event) => { event.preventDefault(); void form.save("item.detach", { id: part.id, expectedVersion: part.versio` | always |  | S |
| 15 | Why is {part.name} being taken out of {from} ? (optional) | input:text | `onChange={(event) => form.set(event.target.value)}` | always |  | S |
| 16 | Saving… \| Take out | button:submit |  | always | `{form.busy}` | S |
| 17 | Cancel | button:button | `onClick={() => { form.abandon(); onCancel(); }}` | always | `{form.busy}` | S |

### Period report `/reports/period`

Source: `components/PeriodScreen.tsx` · 17 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** One site over one period

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Site {labs.map((entry) => ( <option key={entry.id} value={entry.id}> {entry.code} – {entr… (was “Lab {labs.map((entry) => ( <option key={entry.id} value={ent”) | form · testid `period-form` | `onSubmit={submit}` | always |  | S |
| 2 | Site (was “Lab”) | select | `onChange={(event) => setForm({ ...form, lab: event.target.value })}` Options: 1. | always |  | S |
| 3 | First day | input:date | `onChange={(event) => setForm({ ...form, from: event.target.value })}` | always |  | S |
| 4 | Last day | input:date | `onChange={(event) => setForm({ ...form, to: event.target.value })}` | always |  | S |
| 5 | Last month | button:button | `onClick={() => setForm({ ...form, ...monthRange(-1) })}` | always |  | S |
| 6 | This month | button:button | `onClick={() => setForm({ ...form, ...monthRange(0) })}` | always |  | S |
| 7 | Show period report | button:submit |  | always |  | S |
| 8 | Reports | Link | `href=/reports` | always |  | S |
| 9 | Download PDF | a | `href=/api/reports/period/export?${query}&format=pdf` | `report` |  | S |
| 10 | Download Excel | a | `href=/api/reports/period/export?${query}&format=xlsx` | `report` |  | S |
| 11 | Print | button:button | `onClick={() => window.print()}` | `report` |  | S |
| 12 | Change the site or the period (was “Change the lab or the period”) | summary |  | always |  | S |
| 13 | Try again | button:button | `onClick={() => void load()}` | `error` |  | S |
| 14 | {week.ref} , revision ${week.revision} \| | Link | `href=/reports/${week.inspectionId}?revision=${week.revision}` | `not (report.weeks.length === 0) AND each of report.weeks AND week.inspectionId && week.revision` |  | S |
| 15 | {week.ref} | Link | `href=/labs/${report.lab.id}/week/${week.weekEnding}` | `not (report.weeks.length === 0) AND each of report.weeks AND not (week.inspectionId && week.revision)` |  | S |
| 16 | Starting… \| Prepare Excel in the background {form.problem} | form | `onSubmit={(event) => { event.preventDefault(); void form.save("job.start", { kind: "export.period", payload: { labId, fr` | always |  | S |
| 17 | Starting… \| Prepare Excel in the background | button:submit |  | always | `{form.busy}` | S |

### Places `/places` and Where it is kept

Source: `components/PlacesScreen.tsx` · 17 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** Places of one site; one record's place

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Where it is kept No places have been set up for this site. Add rooms, store rooms and cab… (was “Where it is kept No places have been set up for this lab. Ad”) | form · testid `place-control` | `onSubmit={(event) => { event.preventDefault(); void form.save("item.place", { id: item.id, expectedVersion: item.version` | always |  | S |
| 2 | Add rooms, store rooms and cabinets | Link | `href=/places` | `places.length === 0 AND canWrite` |  | S |
| 3 | Place in the site (was “Place in the lab”) | select | `onChange={(event) => form.set(event.target.value)}` Options: 2. | `not (places.length === 0)` | `{!canWrite}` | S |
| 4 | Manage places | Link | `href=/places` | `not (places.length === 0)` |  | S |
| 5 | Saving… \| Save place | button:submit |  | `not (places.length === 0) AND canWrite` | `{form.busy \|\| !form.dirty}` | S |
| 6 | Refresh | button:button | `onClick={() => void load()}` | `error` |  | S |
| 7 | Add a place in ${lab.name} | button:button | `onClick={() => openKept.set({ kind: "new", labId: lab.id })}` | `not (places === null) AND not (labs.length === 0) AND each of labs AND canWrite && !open` |  | S |
| 8 | {place.itemCount} item \| items kept here | Link | `href=/inventory?lab=${lab.id}&place=${place.id}` | `not (places === null) AND not (labs.length === 0) AND each of labs AND not (mine.length === 0) AND each of mine` |  | S |
| 9 | Edit ${place.path} | button:button | `onClick={() => openKept.set({ kind: "edit", id: place.id })}` | `not (places === null) AND not (labs.length === 0) AND each of labs AND not (mine.length === 0) AND each of mine AND not (open?.kind === "edi` |  | S |
| 10 | Name {errorFor("name")} Kind of place Not recorded {types.filter((type) => !type.archived… | form · testid `place-form` | `onSubmit={(event) => { event.preventDefault(); setIssues([]); const body = { name: value.name, typeId: value.typeId \|\| n` | always |  | S |
| 11 | Name | input:text | `onChange={(event) => form.set({ ...value, name: event.target.value })}` | always |  | S |
| 12 | Kind of place | select | `onChange={(event) => form.set({ ...value, typeId: event.target.value })}` Options: 2. | always |  | S |
| 13 | Inside | select | `onChange={(event) => form.set({ ...value, parentId: event.target.value })}` Options: 2. | `possibleParents.length > 0` |  | S |
| 14 | Saving… \| Save place \| Add place | button:submit |  | always | `{form.busy}` | S |
| 15 | Cancel | button:button | `onClick={() => { form.abandon(); onCancel(); }}` | always | `{form.busy}` | S |
| 16 | Archive this place {archive.problem} | form | `onSubmit={(event) => { event.preventDefault(); void archive.save<{ place: Place }>("place.archive", { id: place.id, expe` | `place` |  | S |
| 17 | Archive this place | button:submit |  | `place` | `{archive.busy}` | S |

### Procurement `/purchases`

Source: `components/PurchasesScreen.tsx` · 40 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** One purchase request

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Ask for something to be bought | button:button | `onClick={() => setOpen({ kind: "new" })}` | `canWrite && labs.length > 0 && !open` |  | S |
| 2 | Refresh | button:button | `onClick={() => void load()}` | `error` |  | S |
| 3 | Site (was “Lab”) | select | `onChange={(event) => setFilter({ ...filter, lab: event.target.value })}` Options: 2. | `labs.length > 1` |  | S |
| 4 | Open only | input:checkbox | `onChange={(event) => setFilter({ ...filter, open: event.target.checked })}` | always |  | S |
| 5 | Decide ${entry.ref} | button:button | `onClick={() => setOpen({ kind: "decide", id: entry.id })}` | `not (data === null) AND not (data.purchases.length === 0) AND each of data.purchases AND not (open?.id === entry.id && open.kind === "decide` |  | S |
| 6 | Record the order for ${entry.ref} | button:button | `onClick={() => setOpen({ kind: "order", id: entry.id })}` | `not (data === null) AND not (data.purchases.length === 0) AND each of data.purchases AND not (open?.id === entry.id && open.kind === "decide` |  | S |
| 7 | Record a delivery for ${entry.ref} | button:button | `onClick={() => setOpen({ kind: "receive", id: entry.id })}` | `not (data === null) AND not (data.purchases.length === 0) AND each of data.purchases AND not (open?.id === entry.id && open.kind === "decide` |  | S |
| 8 | Cancel ${entry.ref} | button:button | `onClick={() => setOpen({ kind: "cancel", id: entry.id })}` | `not (data === null) AND not (data.purchases.length === 0) AND each of data.purchases AND not (open?.id === entry.id && open.kind === "decide` |  | S |
| 9 | Show more | button:button | `onClick={() => void showMore()}` | `data?.nextCursor` |  | S |
| 10 | Ask for something to be bought For which site {labs.map((lab) => ( <option key={lab.id} v… (was “Ask for something to be bought For which lab {labs.map((lab)”) | form · testid `purchase-form` | `onSubmit={(event) => { event.preventDefault(); setIssues([]); void form.save<Saved>("purchase.request", { ...value, item` | always |  | S |
| 11 | For which site (was “For which lab”) | select | `onChange={(event) => set({ labId: event.target.value, itemId: "" })}` Options: 1. | `labs.length > 1` |  | S |
| 12 | What is needed | input:text | `onChange={(event) => set({ description: event.target.value })}` | always |  | S |
| 13 | Counted in (optional) | input:text | `onChange={(event) => set({ unit: event.target.value })}` | always |  | S |
| 14 | Is it more of a supply already recorded? | select | `onChange={(event) => set({ itemId: event.target.value })}` Options: 2. | `supplies.length > 0` |  | S |
| 15 | Needed by (optional) | input:date | `onChange={(event) => set({ neededBy: event.target.value })}` | always |  | S |
| 16 | What it is for (optional) | input:text | `onChange={(event) => set({ reason: event.target.value })}` | always |  | S |
| 17 | Saving… \| Send request | button:submit |  | always | `{form.busy}` | S |
| 18 | Cancel | button:button | `onClick={() => { form.abandon(); onCancel(); }}` | always | `{form.busy}` | S |
| 19 | Decision on {entry.ref} {(["approved", "rejected"] as const).map((decision) => ( <label k… | form | `onSubmit={(event) => { event.preventDefault(); void form.save<Saved>("purchase.decide", { id: entry.id, expectedVersion:` | always |  | S |
| 20 | Approve \| Reject | input:radio · name `{id}` | `onChange={() => set({ decision })}` | `each of ["approved", "rejected"] as const` |  | S |
| 21 | Note (optional) | input:text | `onChange={(event) => set({ note: event.target.value })}` | always |  | S |
| 22 | Saving… \| Approve \| Reject | button:submit |  | always | `{form.busy}` | S |
| 23 | Cancel | button:button | `onClick={() => { form.abandon(); onCancel(); }}` | always | `{form.busy}` | S |
| 24 | Record the order for {entry.ref} Ordered from Order reference (optional) Expected on (opt… | form | `onSubmit={(event) => { event.preventDefault(); void form.save<Saved>("purchase.order", { id: entry.id, expectedVersion:` | always |  | S |
| 25 | Ordered from | input:text | `onChange={(event) => set({ supplier: event.target.value })}` | always |  | S |
| 26 | Order reference (optional) | input:text | `onChange={(event) => set({ orderReference: event.target.value })}` | always |  | S |
| 27 | Expected on (optional) | input:date | `onChange={(event) => set({ expectedDate: event.target.value })}` | always |  | S |
| 28 | Price of one (optional) | input:text | `onChange={(event) => set({ unitCost: event.target.value })}` | always |  | S |
| 29 | Currency | input:text | `onChange={(event) => set({ currency: event.target.value.toUpperCase().slice(0, 3) })}` | always |  | S |
| 30 | Who is looking after the order | select | `onChange={(event) => set({ ownerId: event.target.value })}` Options: 2. | always |  | S |
| 31 | Saving… \| Record order | button:submit |  | always | `{form.busy}` | S |
| 32 | Cancel | button:button | `onClick={() => { form.abandon(); onCancel(); }}` | always | `{form.busy}` | S |
| 33 | Record a delivery for {entry.ref} How many arrived, of {entry.outstanding} still to come … | form | `onSubmit={(event) => { event.preventDefault(); void form.save<Saved>("purchase.receive", { id: entry.id, expectedVersion` | always |  | S |
| 34 | Note (optional) | input:text | `onChange={(event) => form.set({ ...form.value, note: event.target.value })}` | always |  | S |
| 35 | Saving… \| Record delivery | button:submit |  | always | `{form.busy}` | S |
| 36 | Cancel | button:button | `onClick={() => { form.abandon(); onCancel(); }}` | always | `{form.busy}` | S |
| 37 | Why is {entry.ref} being cancelled? What has already been delivered stays recorded as del… | form | `onSubmit={(event) => { event.preventDefault(); void form.save<Saved>("purchase.cancel", { id: entry.id, expectedVersion:` | always |  | S |
| 38 | Why is {entry.ref} being cancelled? | input:text | `onChange={(event) => form.set(event.target.value)}` | always |  | S |
| 39 | Saving… \| Cancel the request | button:submit |  | always | `{form.busy}` | S |
| 40 | Cancel | button:button | `onClick={() => { form.abandon(); onCancel(); }}` | always | `{form.busy}` | S |

### Reference data `/reference`

Source: `components/ReferenceScreen.tsx` · 15 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** One reference option
- **Added 15 Oct 2026:** control 15, Tag prefix, on the add and edit form for product types only, after Meaning; and a Tag prefix column in the product type table. Nothing was moved or removed.

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Add a choice | button:button | `onClick={() => setAdding(true)}` | always |  | S |
| 2 | Refresh | button:button | `onClick={() => void load()}` | `loadError` |  | S |
| 3 | List | select | `onChange={(event) => { setField(event.target.value); setParentFilter(""); setEditing(null); setAdding(false); }}` Options: 1. | always |  | S |
| 4 | Product group \| Category | select | `onChange={(event) => setParentFilter(event.target.value)}` Options: 2. | `parentField` |  | S |
| 5 | Find a choice | input:search | `onChange={(event) => setSearch(event.target.value)}` | always |  | S |
| 6 | Edit ${option.label} | button:button | `onClick={() => setEditing(option.id)}` | `not (options === null) AND not (shown.length === 0) AND each of shown AND not (editing === option.id)` |  | S |
| 7 | Restore ${option.label} | button:button | `onClick={() => void setArchived(option, false)}` | `not (options === null) AND not (shown.length === 0) AND each of shown AND not (editing === option.id) AND option.archived` |  | S |
| 8 | Archive ${option.label} | button:button | `onClick={() => void setArchived(option, true)}` | `not (options === null) AND not (shown.length === 0) AND each of shown AND not (editing === option.id) AND not (option.archived)` |  | S |
| 9 | Edit ${option.label} \| Add a choice Label Product group \| Category Choose one {parents.f | form | `onSubmit={submit}` | always |  | S |
| 10 | Label | input:text | `onChange={(event) => setLabel(event.target.value)}` | always |  | S |
| 11 | Product group \| Category | select | `onChange={(event) => setParentId(event.target.value)}` Options: 2. | `parentField` |  | S |
| 12 | Meaning (optional) | input:text | `onChange={(event) => setDescription(event.target.value)}` | always |  | S |
| 13 | Saving… \| Save changes \| Add choice | button:submit |  | always | `{busy}` | S |
| 14 | Cancel | button:button | `onClick={onCancel}` | always |  | S |
| 15 | Tag prefix (optional) | input:text | `onChange={(event) => setTagPrefix(event.target.value.toUpperCase())}` | `field === "product_type"` |  | S |

### Reports `/reports` and `/reports/[id]`

Source: `components/ReportsScreen.tsx` · 12 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** One submitted report revision; revisions are never edited

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | {entry.ref} , revision ${entry.revision} \| | Link | `href=/reports/${entry.inspectionId}?revision=${entry.revision}` | always |  | S |
| 2 | Refresh | button:button | `onClick={() => void load()}` | `error` |  | S |
| 3 | Loading… \| Show older reports | button:button | `onClick={() => void loadMore()}` | `not (data === null) AND data.nextCursor` | `{loadingMore}` | S |
| 4 | Back to Reports | Link | `href=/reports` | `error && !data` |  | S |
| 5 | Reports | Link | `href=/reports` | always |  | S |
| 6 | Download PDF | a | `href=/api/reports/${inspectionId}/export?format=pdf&revision=${meta.revision}` | always |  | S |
| 7 | Download Excel | a | `href=/api/reports/${inspectionId}/export?format=xlsx&revision=${meta.revision}` | always |  | S |
| 8 | Print | button:button | `onClick={() => window.print()}` | always |  | S |
| 9 | Your decision You submitted this report, so someone else must review it. \| Comment Needed | form | `onSubmit={(event) => { event.preventDefault(); void decide("approved"); }}` | `waiting && mayReview` |  | S |
| 10 | Comment | textarea | `onChange={(event) => setComment(event.target.value)}` | `waiting && mayReview AND not (own)` |  | S |
| 11 | Saving… \| Approve report | button:submit |  | `waiting && mayReview AND not (own)` | `{busy}` | S |
| 12 | Return for changes | button:button | `onClick={() => void decide("returned")}` | `waiting && mayReview AND not (own)` | `{busy}` | S |

### Settings `/settings`

Source: `components/SettingsScreen.tsx`, `components/GoogleDriveSection.tsx` · 8 rows (the team workspace card was removed, §5h)

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** The organisation's settings

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Organisation or campus name {errorFor("organisationName")} Flag a licence this many days … | form · testid `settings-form` | `onSubmit={(event) => { event.preventDefault(); setIssues([]); void form.save<{ settings: Settings }>( "settings.update",` | always |  | S |
| 2 | Organisation or campus name | input:text | `onChange={(event) => set({ organisationName: event.target.value })}` | always |  | S |
| 3 | Flag a licence this many days before it expires | input:text | `onChange={(event) => set({ licenceWarningDays: event.target.value })}` | always |  | S |
| 4 | Currency offered first for costs | input:text | `onChange={(event) => set({ defaultCurrency: event.target.value.toUpperCase().slice(0, 3) })}` | always |  | S |
| 5 | Suggest a due date this many days after equipment is handed out | input:text | `onChange={(event) => set({ checkoutDueDays: event.target.value })}` | always |  | S |
| 6 | Saving… \| Save settings | button:submit |  | always | `{form.busy}` | S |
| 7 | Time zone for dates and reporting weeks | select | `onChange={(event) => set({ timeZone: event.target.value })}` | always |  | §5h |
| 8 | Google Drive backups controls (see §5h) | GoogleDriveSection | `/api/google` | always (administrators) |  | §5h |

### Stock panel and Transfer dialog

Source: `components/StockPanel.tsx` · 12 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** One supply record's balance; one record moved

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Close Stock | button:button | `onClick={onClose}` | always |  | S |
| 2 | {item.tag} {item.name} What are you recording? {MODES.map((entry) => ( <label key={entry.… | form | `onSubmit={submit}` | always |  | S |
| 3 | {entry.label} | input:radio · name `mode` | `onChange={() => setMode(entry.mode)}` | `each of MODES` |  | S |
| 4 | Reason \| Note (optional) | input:text | `onChange={(event) => setNote(event.target.value)}` | always |  | S |
| 5 | Saving… \| {MODES.find((entry) => entry.mode === mode)!.verb} | button:submit |  | always | `{busy \|\| overdraw}` | S |
| 6 | Cancel | button:button | `onClick={onClose}` | always |  | S |
| 7 | Move to another site {item.tag} {item.name} , now in {item.labCode} – {item.labName} Ther… (was “Move to another lab {item.tag} {item.name} , now in {item.la”) | dialog | `onClose={onClose}` | always |  | S |
| 8 | Move to another site {item.tag} {item.name} , now in {item.labCode} – {item.labName} Ther… (was “Move to another lab {item.tag} {item.name} , now in {item.la”) | form | `onSubmit={submit}` | always |  | S |
| 9 | Move to | select | `onChange={(event) => setToLabId(event.target.value)}` Options: 2. | `not (others.length === 0)` |  | S |
| 10 | Reason (optional) | input:text | `onChange={(event) => setNote(event.target.value)}` | `not (others.length === 0)` |  | S |
| 11 | Moving… \| Move item | button:submit |  | always | `{busy \|\| others.length === 0}` | S |
| 12 | Cancel | button:button | `onClick={onClose}` | always |  | S |

### Transfers `/transfers`

Source: `components/TransfersScreen.tsx` · 32 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** One transfer; quantities per line

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | New transfer | button:button | `onClick={() => setCreating(true)}` | always | `{!canWrite}` | S |
| 2 | Refresh | button:button | `onClick={() => void load()}` | `loadError` |  | S |
| 3 | Send your first transfer | button:button | `onClick={() => setCreating(true)}` | `not (orders === null) AND orders.length === 0 AND canWrite` |  | S |
| 4 | Receive ${order.ref} | button:button | `onClick={() => setOpen({ id: order.id, mode: "receive" })}` | `not (orders === null) AND not (orders.length === 0) AND each of orders AND not (open?.id === order.id) AND canReceive \|\| canFinish AND canRe` |  | S |
| 5 | Record what happened to missing units on ${order.ref} | button:button | `onClick={() => setOpen({ id: order.id, mode: "resolve" })}` | `not (orders === null) AND not (orders.length === 0) AND each of orders AND not (open?.id === order.id) AND canReceive \|\| canFinish AND (canF` |  | S |
| 6 | Close ${order.ref} | button:button | `onClick={() => setOpen({ id: order.id, mode: "close" })}` | `not (orders === null) AND not (orders.length === 0) AND each of orders AND not (open?.id === order.id) AND canReceive \|\| canFinish AND canFi` |  | S |
| 7 | Cancel ${order.ref} | button:button | `onClick={() => setOpen({ id: order.id, mode: "cancel" })}` | `not (orders === null) AND not (orders.length === 0) AND each of orders AND not (open?.id === order.id) AND canReceive \|\| canFinish AND canFi` |  | S |
| 8 | Show older finished transfers | button:button | `onClick={() => void showOlder()}` | `older` |  | S |
| 9 | What arrived? {pending.map((line) => line.tracking === "stock" \|\| line.split ? ( <div cl | form | `onSubmit={submit}` | always |  | S |
| 10 | {line.tag} {line.name} arrived | input:checkbox | `onChange={(event) => setArrived({ ...arrived, [line.id]: event.target.checked ? line.quantity : 0 })}` | `each of pending AND not (line.tracking === "stock" \|\| line.split)` |  | S |
| 11 | Saving… \| Record receipt | button:submit |  | always | `{busy}` | S |
| 12 | Not now | button:button | `onClick={onCancel}` | always |  | S |
| 13 | Close this transfer \| Cancel: nothing was sent Closing does not change any stock. Whateve | form | `onSubmit={submit}` | always |  | S |
| 14 | What did not arrive, and why if known \| How you know nothing was sent | input:text | `onChange={(event) => setNote(event.target.value)}` | always |  | S |
| 15 | Saving… \| Close transfer \| Cancel transfer | button:submit |  | always | `{busy}` | S |
| 16 | Keep it open | button:button | `onClick={onCancel}` | always |  | S |
| 17 | What happened to the missing units? Which item {pending.map((entry) => ( <option key={ent… | form | `onSubmit={submit}` | always |  | S |
| 18 | Which item | select | `onChange={(event) => setLineId(event.target.value)}` Options: 1. | `pending.length > 1` |  | S |
| 19 | {RESOLUTION_LABEL[entry].choice} {RESOLUTION_LABEL[entry].help} | input:radio · name `${id}-kind` | `onChange={() => setKind(entry)}` | `each of kinds` |  | S |
| 20 | How do you know? | input:text | `onChange={(event) => setNote(event.target.value)}` | always |  | S |
| 21 | Saving… \| Write off the loss \| Record this | button:submit |  | always | `{busy}` | S |
| 22 | Not now | button:button | `onClick={onCancel}` | always |  | S |
| 23 | Close New transfer | button:button | `onClick={onClose}` | always |  | S |
| 24 | From Choose a site {labs.map((lab) => ( <option key={lab.id} value={lab.id}> {lab.code} –… (was “From Choose a lab {labs.map((lab) => ( <option key={lab.id} ”) | form | `onSubmit={submit}` | always |  | S |
| 25 | From | select | `onChange={(event) => { setFromLabId(event.target.value); setPicked([]); }}` Options: 2. | always |  | S |
| 26 | To | select | `onChange={(event) => setToLabId(event.target.value)}` Options: 2. | always |  | S |
| 27 | Remove ${entry.item.name} ${entry.item.tag} | button:button | `onClick={() => setPicked(picked.filter((_, i) => i !== index))}` | `not (picked.length === 0) AND each of picked` |  | S |
| 28 | Find items in the sending site (was “Find items in the sending lab”) | input:search | `onChange={(event) => setQuery(event.target.value)}` | `fromLabId` |  | S |
| 29 | Add ${item.name} ${item.tag} | button:button | `onClick={() => setPicked([...picked, { item, quantity: item.tracking === "group" ? item.quantity : 1 }])}` | `fromLabId AND each of available.slice(0, 12)` | `{item.tracking === "stock" && item.quantity === 0}` | S |
| 30 | Note (optional) | input:text | `onChange={(event) => setNote(event.target.value)}` | always |  | S |
| 31 | Sending… \| {`Send ${picked.length \|\| ""} ${picked.length === 1 ? "item" : "items"}`.rep | button:submit |  | always | `{busy}` | S |
| 32 | Cancel | button:button | `onClick={onClose}` | always |  | S |

### Users `/users` (legacy account mode only)

Source: `components/UsersScreen.tsx` · 20 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** One staff account

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Refresh | button:button | `onClick={() => void load()}` | `loadError` |  | S |
| 2 | Assign sites (was “Assign labs”) | button:button | `onClick={() => setAssigning(assigning === user.id ? null : user.id)}` | `not (users === null) AND each of users AND user.role === "technician" && user.active` |  | S |
| 3 | Edit ${user.name} | button:button | `onClick={() => setEditing(editing === user.id ? null : user.id)}` | `not (users === null) AND each of users` |  | S |
| 4 | Reset password for ${user.name} | button:button | `onClick={() => setResetting(resetting === user.id ? null : user.id)}` | `not (users === null) AND each of users` |  | S |
| 5 | Sites for {user.name} {labs.map((lab) => ( <label key={lab.id} className="choice"> <input… (was “Labs for {user.name} {labs.map((lab) => ( <label key={lab.id”) | form | `onSubmit={submit}` | always |  | S |
| 6 | {lab.code} – {lab.name} | input:checkbox | `onChange={(event) => setChosen((current) => (event.target.checked ? [...current, lab.id] : current.filter((id) => id !==` | `each of labs` |  | S |
| 7 | Saving… \| Save sites (was “Saving… \| Save labs”) | button:submit |  | always | `{busy}` | S |
| 8 | {label} | input:{type} | `onChange={(event) => setForm({ ...form, [path]: event.target.value })}` | always |  | S |
| 9 | Add a staff account | summary |  | always |  | S |
| 10 | {error} {field("name", "Name")} {field("login", "Login", "text", "For example aisyah@asse… | form | `onSubmit={submit}` | always |  | S |
| 11 | Role | select | `onChange={(event) => setForm({ ...form, role: event.target.value })}` Options: 3. | always |  | S |
| 12 | Adding… \| Add account | button:submit |  | always | `{busy}` | S |
| 13 | {error} Name Role Technician Approver Administrator Can sign in (untick to deactivate; th… | form | `onSubmit={submit}` | always |  | S |
| 14 | Name | input:text | `onChange={(event) => setForm({ ...form, name: event.target.value })}` | always |  | S |
| 15 | Role | select | `onChange={(event) => setForm({ ...form, role: event.target.value as UserRow["role"] })}` Options: 3. | always |  | S |
| 16 | Can sign in (untick to deactivate; their records are kept) | input:checkbox | `onChange={(event) => setForm({ ...form, active: event.target.checked })}` | always |  | S |
| 17 | Saving… \| Save account | button:submit |  | always | `{busy}` | S |
| 18 | New temporary password for {user.name} At least 12 characters. They are signed out everyw… | form | `onSubmit={submit}` | always |  | S |
| 19 | New temporary password for {user.name} | input:text | `onChange={(event) => setPassword(event.target.value)}` | always |  | S |
| 20 | Resetting… \| Reset password | button:submit |  | always | `{busy}` | S |

### Weekly inspection `/labs/[id]/week/[friday]` step 1

Source: `components/WeekScreen.tsx` · 22 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** One site, one week. Bulk confirm: the ticked rows

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Try again | button:button | `onClick={() => void load()}` | `error && !week` |  | S |
| 2 | Back to Sites (was “Back to Labs”) | Link | `href=/labs` | `error && !week` |  | S |
| 3 | Sites (was “Labs”) | Link | `href=/labs` | always |  | S |
| 4 | Previous week | Link | `href=/labs/${labId}/week/${previousFriday(friday)}` | always |  | S |
| 5 | Next week | Link | `href=/labs/${labId}/week/${nextFriday(friday)}` | always |  | S |
| 6 | {number} {label} | button:button | `onClick={() => setStep(number)}` | `each of STEPS` |  | S |
| 7 | Show unchecked only | input:checkbox | `onChange={(event) => setOnlyUnchecked(event.target.checked)}` | `step === 1` |  | S |
| 8 | Clear selection \| Select all ${eligible.length} that can be confirmed | button:button | `onClick={() => setSelected(new Set(selected.size === eligible.length ? [] : eligible.map((row) => row.item.id)))}` | `step === 1 AND editable && eligible.length > 0` |  | S |
| 9 | Confirming… \| {`Confirm ${selected.size \|\| ""} unchanged`.replace(" ", " ")} | button:button | `onClick={confirmSelected}` | `step === 1 AND editable && eligible.length > 0` | `{selected.size === 0 \|\| confirming}` | S |
| 10 | Open its inventory | Link | `href=/inventory?lab=${labId}` | `step === 1 AND week.rows.length === 0` |  | S |
| 11 | Next: maintenance and incidents | button:button | `onClick={() => setStep(2)}` | `step === 1` |  | S |
| 12 | Select ${item.name} ${item.tag} to confirm unchanged | input:checkbox | `onChange={(event) => onSelect(event.target.checked)}` | `editable && !row.current && row.previous?.canConfirm` |  | S |
| 13 | ${row.current ? "Change the result for" : "Record"} ${item.name} ${item.tag} | button:button | `onClick={() => (open ? close() : form.set({ groups: start(), base: row.revision }))}` | `editable` |  | S |
| 14 | Report an issue or create work for {item.tag} | Link | `href=/inventory/${item.id}?tab=work` | `editable && row.current && row.current.groups.some((entry) => entry.condition !== "working" \|\| entry.presence…` |  | S |
| 15 | {groups.map((group, index) => ( <fieldset key={index} className="observe-group"> <legend … | form | `onSubmit={save}` | `open` |  | S |
| 16 | {entry.label} | input:radio · name `${id}-p${index}` | `onChange={() => patch(index, { presence: entry.value })}` | `open AND each of groups AND each of PRESENCE` |  | S |
| 17 | {entry.label} | input:radio · name `${id}-c${index}` | `onChange={() => patch(index, { condition: entry.value })}` | `open AND each of groups AND each of CONDITION` |  | S |
| 18 | Fault or note (optional) \| | input:text | `onChange={(event) => patch(index, { note: event.target.value })}` | `open AND each of groups` |  | S |
| 19 | Remove this group | button:button | `onClick={() => setGroups(groups.filter((_, i) => i !== index))}` | `open AND each of groups AND isGroup && groups.length > 1` |  | S |
| 20 | Add a group in a different condition | button:button | `onClick={() => setGroups([...groups, { quantity: Math.max(1, item.quantity - total), presence: "present", condition: "no` | `open AND isGroup` | `{total >= item.quantity \|\| groups.length >= 20}` | S |
| 21 | Saving… \| Replace with my result \| Save result | button:submit |  | `open` | `{state === "saving" \|\| over}` | S |
| 22 | Cancel | button:button | `onClick={close}` | `open` | `{!saver.canDiscard}` | S |

### Weekly inspection steps 2 to 4

Source: `components/WeekSteps.tsx` · 18 controls

- **Placement before:** As in the source: order and grouping of this screen's controls were not changed
- **Placement now:** Same order and grouping; restyled with the shared tokens, controls, tables, panels and status treatments
- **Data scope:** One site, one week. A preview is not a submission
- **Added 15 Oct 2026:** controls 16 to 18 in step 2, on each open work order: the next-status buttons and the status form of Issues and work orders (`StepForm`, shared, the same `workorder.transition`), so work can be moved on without leaving the report. "Open Actions to update them" (3) stays. Nothing was moved or removed.

| # | Label or accessible name (now) | Kind | Handler or destination | Drawn when | Disabled when | Check |
|---|---|---|---|---|---|---|
| 1 | Try again | button:button | `onClick={retry}` | `error` |  | S |
| 2 | I confirm there was no maintenance and no incident to report this week | input:checkbox | `onChange={(event) => void declare(event.target.checked)}` | `nothingOpen` | `{!editable \|\| busy}` | S |
| 3 | Open Actions to update them | Link | `href=/actions` | always |  | S |
| 4 | Report a new issue from an item in step 1 | button:button | `onClick={() => goTo(1)}` | always |  | S |
| 5 | {item.text} (optional) {(["pass", "fail", "na"] as const).map((value) => ( <label key={va… | form | `onSubmit={(event) => { event.preventDefault(); void save(); }}` | always |  | S |
| 6 | {RESULT_LABEL[value]} | input:radio · name `{id}` | `onChange={() => { change({ result: value }); // A pass needs nothing else, so it is saved at once. Fail and Not applicab` | `each of ["pass", "fail", "na"] as const` |  | S |
| 7 | What failed \| Why it does not apply | input:text | `onChange={(event) => change({ note: event.target.value })}` | `result === "fail" \|\| result === "na"` | `{!editable}` | S |
| 8 | Replace with my answer \| Save answer | button:submit |  | `editable && (dirty \|\| result === "fail" \|\| result === "na")` | `{saver.busy \|\| !dirty}` | S |
| 9 | Discard my change | button:button | `onClick={() => { saver.discard(form); }}` | `editable && (dirty \|\| result === "fail" \|\| result === "na") AND dirty` | `{!saver.canDiscard}` | S |
| 10 | Save answer | button:submit |  | `editable && !dirty && result !== "fail" && result !== "na"` |  | S |
| 11 | Open the submitted report | Link | `href=/reports/${latest.inspectionId}?revision=${latest.revision}` | `status === "submitted" && latest` |  | S |
| 12 | Open the approved report | Link | `href=/reports/${latest.inspectionId}?revision=${latest.revision}` | `status === "approved" && latest` |  | S |
| 13 | Before you submit Everything needed is in place. \| {report.blockers.length} thing needs \ | form | `onSubmit={submit}` | `editable` |  | S |
| 14 | Go to {STEP_NAME[gap.step]} | button:button | `onClick={() => goTo(gap.step)}` | `editable AND not (report.blockers.length === 0) AND each of report.blockers` |  | S |
| 15 | Submitting… \| Submit again for review \| Submit for review | button:submit |  | `editable` | `{busy \|\| report.blockers.length > 0}` | S |
| 16 | Complete \| {next status} (group "Change the status of {ref}") | button:button | `onClick={() => setChanging({ id: now.id, to })}` | `canWrite && now && steps.length > 0` |  | S |
| 17 | Set to {status} \| Complete work order (StepForm, with its note, outcome and test result fields) | button:submit | `workorder.transition` | `changing?.id === now.id` | `{busy}` | S |
| 18 | Try again (current work-order status) | button:button | `onClick={() => void live.load()}` | `canWrite && live.failed` |  | S |

