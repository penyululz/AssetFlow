# AssetFlow design history

These pictures show how the AssetFlow design developed, from the screens as they were before the redesign to the program as it looks on 23 October 2026. They are numbered in time order.

All names and records in the pictures are made up: test sites such as "Fixture North Depot", test people such as "Tariq Tech", and for the final pictures "Main Workshop" and "Science Block". None of them come from the real records.

Some older pictures have a small round "N" or "Compiling" badge in the bottom-left corner. That badge came from the developer preview they were taken in; it is not part of the program. In some full-page pictures the sidebar stops partway down. That is how a full-page capture draws a sidebar fixed to the window; on screen it runs the full height.

## Screen parts for Figma or Photoshop (`parts/`)

Each part of a screen is its own PNG with a see-through background: the sidebar, each menu item, the top bar, the search box, each button, each card, the table, single table rows, tags and status labels. Every part is drawn at 3 times screen size, so it stays sharp when enlarged or printed.

| Folder | Screen | Parts |
|---|---|---|
| `1-prototype-home-mock` | Home, black-and-white mock layout | 29 |
| `1-prototype-inventory-mock` | Inventory, black-and-white mock layout | 32 |
| `2-final-home-light` | Home, final version, light | 38 |
| `2-final-home-dark` | Home, final version, dark | 38 |
| `2-final-inventory-light` | Inventory, final version, light | 40 |
| `2-final-inventory-dark` | Inventory, final version, dark | 40 |

In every folder:

- `00-whole-screen.png` is the complete screen, for reference and for lining parts up.
- The numbered files are the parts, from the back (the sidebar) to the front (small labels). Big parts contain their smaller parts too: the sidebar file includes its menu items, and a card includes its buttons. The smaller parts are there so you can move or change them on their own.
- `positions.csv` gives each part's place on the screen (x, y, width and height in screen pixels; multiply by 3 for the PNG's pixels).

The page background is a flat colour, not a file: `#F2F5F3` in light and `#121613` in dark. Made-up sample data is used throughout.

## 1. Where it started (10 October 2026)

The program was still called "Asset Management". It had a blue accent, yellow tag labels and a first version of the grouped sidebar.

| Picture | What it shows |
|---|---|
| `01-start-home.png` | Home at 1280 px wide |
| `02-start-inventory.png` | Inventory at 1280 px wide |
| `03-start-phone-home.png` | Home on a 360 px phone screen |

Copied from `docs/screenshots/before/`.

## 2. Mock-ups (the plan)

No mock-up or prototype pictures were made at the time: the redesign went straight from written plans into the program. Pictures 04, 05 and 08 were drawn afterwards, on 23 October 2026, from those plans (`docs/UI_REDESIGN_RESEARCH.md` and `docs/BRAND_GUIDELINES.md`, written 12 October 2026), to show what the redesign set out to do. They are drawings, not pictures of the running program.

| Picture | What it shows |
|---|---|
| `04-mockup-home-wireframe.png` | Home layout in black and white: sidebar in groups, one find field, Add item at the top, totals as a quiet strip, this week's inspections first |
| `05-mockup-inventory-wireframe.png` | Inventory layout in black and white: filters as one toolbar, then a full-width table |

## 3. The brand (12 October 2026)

The new name, AssetFlow, and its logo were created on 12 October 2026. The style tile then puts the brand's colours, the Mona Sans typeface and the main controls side by side in light and dark.

| Picture | What it shows |
|---|---|
| `06-brand-banner.png` | Brand banner with the logo and tagline |
| `07-brand-app-icon.png` | The app icon |
| `08-mockup-style-tile.png` | Style tile, drawn 23 October 2026: colours, type sizes, buttons, labels and a sample table in light and dark |

06 and 07 are copies of `public/branding/assetflow-v1/`.

## 4. The redesign, still named "Asset Management" (12 October 2026)

Green accent, Mona Sans, light and dark, but the old name and the "AM" placeholder logo.

| Picture | What it shows |
|---|---|
| `09-redesign-home-light.png` | Home, light |
| `10-redesign-home-dark.png` | Home, dark |
| `11-redesign-inventory-light.png` | Inventory, light |
| `12-redesign-asset-details-dark.png` | An asset's details, dark |

Copied from `docs/screenshots/after/`. That folder has 116 more pictures of this stage, covering every screen at several window sizes.

## 5. AssetFlow name and logo, and tickets (13–14 October 2026)

| Picture | What it shows |
|---|---|
| `13-assetflow-home-light.png` | Home with the AssetFlow logo, light |
| `14-assetflow-home-dark.png` | Home on a new, empty workspace, dark |
| `15-tickets-queue-light.png` | The new Tickets list |
| `16-tickets-detail-light.png` | A ticket, with its steps and conversation |

Copied from `docs/screenshots/assetflow/` and `docs/screenshots/tickets/`. Version 3.1.0, the first AssetFlow release, followed on 14 October 2026.

## 6. Final version (23 October 2026)

Taken on 23 October 2026 from the current program (version 3.1.1), with a throwaway database of made-up records. Desktop pictures are 1366 × 900; phone pictures are 360 × 740. Each screen is shown in light and then dark.

| Pictures | What they show |
|---|---|
| `17`, `18` `-final-home` | Home: totals, weekly inspections, needs attention, recent activity |
| `19`, `20` `-final-inventory` | Inventory: filters and the table, with tags such as L1-PC-001 |
| `21`, `22` `-final-asset-details` | One asset's details |
| `23`, `24` `-final-weekly-inspection` | Step 1 of a weekly inspection |
| `25`, `26` `-final-issues-and-work-orders` | Issues and work orders |
| `27`, `28` `-final-tickets` | The Tickets list |
| `29`, `30` `-final-ticket-detail` | A ticket |
| `31`, `32` `-final-reports` | Reports |
| `33`, `34` `-final-command-palette` | The Ctrl+K command list over the inventory |
| `35`, `36` `-final-phone-home` | Home on a phone screen |
| `37`, `38` `-final-phone-inventory` | Inventory on a phone screen |
