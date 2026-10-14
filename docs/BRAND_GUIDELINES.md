# AssetFlow — UI brand guidelines

Prepared 12 October 2026 for the existing offline Windows application. This is a proposed product design specification adapted from the user's GitHub reference, not an official GitHub document. Values marked as product decisions are our choices for this application.

## 1. Identity and purpose

The selected product name is **AssetFlow**. Its tagline is **Keep assets moving. Keep work organised.** It helps organisations register and classify equipment, tools and consumable supplies; inspect their condition; manage issues, maintenance, custody, stock and transfers; import workbooks; and produce reports. It operates locally without application login accounts. Existing technical identifiers and data contracts remain unchanged.

The visual personality should be precise, calm, dependable and approachable. The application should feel commercially finished through readable information, consistent controls and clear task feedback. Present it as a general organisational asset system. Use neutral fictional examples in isolated previews; do not embed a named organisation, specific facility or previously imported asset dataset into the design.

## 2. Reference and adaptation rules

Primary supplied reference: `C:/Users/TTC/Downloads/GitHub-2026.pdf`, an 89-page PDF. Its displayed page numbers differ from PDF page positions. Useful sections:

| Subject | PDF page positions | Printed page labels inspected |
| --- | --- | --- |
| Brand attributes | 3–15 | 3 on PDF page 4 |
| Colour | 49–54 | 54 on PDF page 51; 57 on PDF page 54 |
| Icons | 62–67 | 66 on PDF page 63 |
| Diagrams | 68–70 | 72 on PDF page 69 |
| Typography | 71–77 | 75 on PDF page 72; 80 on PDF page 77 |
| Layout | 78–82 | 82 on PDF page 79 |

The reference uses a neutral foundation, selective green emphasis, Mona Sans typography, a consistent icon vocabulary and disciplined alignment. Translate these principles into a working desktop interface. Its promotional layouts, mascot illustrations and large display type do not set the dimensions of forms or inventory tables.

Use the AssetFlow identity. Do not place GitHub's name, logo, Octocat or mascots in the application. Do not imply affiliation. The user has requested a new logo, app icon and design assets: use the prepared kit in `public/branding/assetflow-v1/` and read its `README.md` for placement rules. Use the transparent light logo, the dark logo panel on a matching charcoal surface, and the square app icon for small sizes. The banner belongs in brand communication; the empty inventory illustration is optional supporting artwork. Preserve the exact brand spelling and tagline. These raster assets do not replace the interface's existing SVG action icon system.

Use GitHub's Primer guidance for product colour roles and components, Microsoft Fluent for Windows interaction and layout, Linear for focused list navigation, Notion for organised table properties, Raycast for keyboard action discovery, and the supplied UI Bakery template for inventory and report hierarchy. These are references, not instructions to copy their features.

## 3. Colour system

The supplied PDF's palette includes White `#FFFFFF`, Gray 0 `#F2F5F3`, Gray 1 `#E4EBE6`, Gray 2 `#D2D9D4`, Gray 4 `#B6BFB8`, Gray 7 `#5A615C`, Gray 8 `#353D37`, Gray 9 `#121613`, Green 2 `#8CF2A6`, Green 4 `#0FBF3E`, Green 5 `#08872B` and Green 6 `#0A241B`. Online GitHub guidelines have some different neutral values; use the supplied PDF as the visual reference for this adaptation.

The following semantic assignments are **product decisions**, not a reproduction of an official GitHub UI theme:

| Semantic token | Light mode | Dark mode | Purpose |
| --- | --- | --- | --- |
| `--am-bg` | `#F2F5F3` | `#121613` | Application canvas |
| `--am-surface` | `#FFFFFF` | `#1C221E` | Panels, forms and tables |
| `--am-surface-subtle` | `#E4EBE6` | `#232925` | Selected structural surfaces |
| `--am-text` | `#121613` | `#F2F5F3` | Main text |
| `--am-text-secondary` | `#5A615C` | `#B6BFB8` | Secondary readable text |
| `--am-border` | `#D2D9D4` | `#353D37` | Decorative separators |
| `--am-control-border` | `#77827A` | `#77827A` | Essential input boundaries |
| `--am-accent` | `#08872B` | `#8CF2A6` | Primary controls and selected emphasis |
| `--am-accent-text` | `#066A22` | `#8CF2A6` | Links and selected text on neutral/soft surfaces |
| `--am-on-accent` | `#FFFFFF` | `#0A241B` | Text on primary controls |
| `--am-accent-soft` | `#E8F7ED` | `#0A241B` | Active navigation and selection |
| `--am-focus` | `#08872B` | `#8CF2A6` | Keyboard focus |
| `--am-info` | `#0969DA` | `#79C0FF` | Informational state |
| `--am-warning` | `#7A4F00` | `#F0C56A` | Attention and unresolved discrepancies |
| `--am-danger` | `#A3231B` | `#FF9E96` | Errors and destructive consequences |
| `--am-success` | `#166A3D` | `#7FD6A4` | Confirmed positive outcomes |

Mostly neutral surfaces should carry the interface. Use saturated green in small amounts. Bright `#0FBF3E` can be a small brand accent; it is not the default background for white body text. Use the darker light-mode accent-text token for links and selected labels: `#08872B` passes 4.5:1 with white but not on the specified pale neutral/selected backgrounds. Validate every actual foreground/background pairing in implementation. Soft status backgrounds require matching readable foregrounds; disabled controls must remain recognisable.

Green action emphasis does not mean an asset is healthy. An unknown condition stays visibly distinct from a checked working condition. Operational states, condition, lifecycle and report approval are separate concepts.

## 4. Typography

Preferred brand typeface: locally bundled Mona Sans, regular width, with regular, medium and semibold weights. Use an existing local licensed font if available. If adding Mona Sans, obtain it from the official font repository, preserve its licence, bundle only necessary files and test the offline packaged app. Never load fonts from a CDN or runtime network request.

Fallback: `"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif`. For asset IDs use a locally bundled mono face if present, otherwise `"Cascadia Mono", Consolas, monospace`.

The following desktop scale is a product decision:

| Usage | Size / line height | Weight |
| --- | --- | --- |
| Page title | 24 / 30 px | 600 |
| Section title | 17 / 24 px | 600 |
| Body and form content | 14 / 20 px | 400 |
| Navigation and buttons | 14 / 20 px | 500 |
| Table content | 14 / 20 px | 400 |
| Labels and metadata | 13 / 18 px | 400–500 |
| Small supporting caption | 12 / 16 px | 400 |
| Metric value | 26 / 32 px | 600 |

Keep font sizes readable at Windows display scaling. Use tabular numbers for quantities and metrics. Preserve full identifiers for selection/copy; don't truncate IDs into indistinguishable strings. Avoid condensed display widths, multiline uppercase mono text, decorative ligatures and exaggerated tracking.

## 5. Layout and density

Use a 4 px spacing unit with 8, 12, 16, 24 and 32 px steps. Align page titles, toolbars and tables on a consistent content edge.

Desktop targets: expanded sidebar about 232–248 px; collapsed rail about 60 px; top header about 52–56 px; page padding 20–24 px; navigation rows 36–40 px; standard controls 36–40 px; table rows 40–44 px. Use taller rows when multiline content requires them. These are starting sizes, not reasons to clip text. Larger touch targets remain appropriate at narrow/touch breakpoints.

Use full available width for inventory and reports. Keep long-form reading and ordinary forms at a comfortable measure. Detail pages may use a main column and a 280–320 px fact/action column on wide screens. Avoid a fixed narrow central dashboard on a 1920 px monitor.

Prefer 1 px separators, 6 px control radii and 8 px panel radii. Reserve restrained shadows for raised overlays. Avoid nested cards around every field, decorative gradients, translucent tables, oversized banners, floating ornamental shapes and heavy shadows.

Allow sidebar and main content to scroll when needed. Do not cut off lower navigation destinations at 1366 × 768. Prevent sticky headers, bulk bars and form footers from covering focused controls or table content.

## 6. Navigation and controls

Retain every current destination, conditional state, button, field, selection, filter, tab, menu item and keyboard shortcut. Buttons and screen sections may be repositioned, re-ordered or grouped to improve the on-screen workflow. Preserve their original purpose, handler, data scope and consequences.

Do not delete or consolidate distinct actions. Do not turn a currently visible button into a hidden menu-only or command-only action merely to simplify the screen. Existing menus may be restyled and relocated. Core actions remain clearly labelled near the task they affect. A button may live in an appropriate tab or task section if its context and availability remain clear; record that move in the control inventory.

Proposed sidebar groups, subject to a complete existing-route inventory:

- **Workspace:** Home, Inventory, Weekly inspections, Issues and work orders.
- **Movement:** Transfers, Checkouts, Procurement.
- **Records:** Reports, Licences, Sites, Places, Background work, Notifications through its existing entry point.
- **Configuration:** Checklists, Reference data, Custom fields, Import a workbook, Settings; retain existing conditional legacy account screens without surfacing account requirements in the local desktop mode.

For generic UI wording, the current site/group container may be labelled **Site** while retaining the internal `lab`, `labId` and `/labs` contracts. **Places** remain nested rooms/storage areas. Do not flatten this distinction or rename saved user records. Keep workbook headers, export schemas and API values unchanged.

Use the existing Ctrl+K command palette and existing `/` shortcut, showing Windows shortcut conventions. Do not add unsupported destinations or invent global search capabilities. Keep all existing commands and their conditions.

## 7. Reusable components

Develop consistent treatments for primary/secondary/quiet/danger buttons; form fields and errors; tables and pagination; filter controls and saved views; tabs; status badges; section headers; empty/loading/error states; dialogs and drawers; confirmations; progress; and toasts. Improve existing components before introducing new libraries.

Tables need a clear header, selectable/copyable data, aligned numeric columns, clear row hover and focus, readable selection and existing sort indicators. A selected-row bar states its exact selection scope and preserves all existing bulk actions. Filters, column chooser and saved views remain available. Do not replace tables with cards at normal desktop widths.

Forms keep persistent labels, optional/required meaning, helper text, inline validation, typed entries after errors, draft recovery and cancel behavior. Short related fields can share a row; long text needs space. Re-order visual sections only when dependencies and existing review/confirmation steps remain intact.

Use one coherent local SVG icon system through the current Icon component where practical. Controls need visible labels or accessible names and tooltips. Do not use emoji as the core interface icon system.

## 8. States, charts and motion

An empty installation must be complete and useful. Show genuine zero counts, guidance and working existing Add item/import-template entry points. A filtered list with no matches offers the existing clear/reset path; a load failure offers the existing retry path. Never misrepresent a failed request as an empty inventory.

Show charts only when their values and denominators are already available through existing data contracts. Do not introduce calculated health, utilisation, growth, valuation or depreciation logic. If the app does not already provide the required data, leave that chart out and use current metrics or lists. No preview data in production.

Maintain light/dark support through the existing system preference behavior. Do not add an account preference, database setting or manual theme picker just for this redesign. Test both schemes, including overlays and form controls.

Use roughly 100–180 ms feedback transitions for hover, focus, popovers and panels; these are product decisions. Honour `prefers-reduced-motion`. Avoid animated counts, moving charts, bouncy controls and transitions that delay task completion.

## 9. Accessibility and completion criteria

Target readable AA contrast: ordinary text at least 4.5:1, large text 3:1, and essential interactive boundaries/focus indicators 3:1 against adjacent colours. Text labels accompany meaningful status colour. Preserve semantic tables, labelled controls, keyboard tabs, modal focus containment and return focus, skip navigation and error announcements. Check Windows forced-colour behavior.

Inspect 1366 × 768, 1920 × 1080 and 2560 × 1440, plus constrained windows around 1024 × 768 and the existing mobile breakpoint. Check Windows scaling/zoom at 125%, 150% and 200%. Narrow layouts may reflow or scroll tables within their container, while every action remains reachable.

Completion requires a before/after inventory of controls and routes, screenshots of key tasks in both themes, a review of empty and populated isolated fixtures, accessibility checks, and passing relevant existing regressions. No cosmetic improvement compensates for losing an action or changing data semantics.

## Reference links

- [GitHub typography](https://brand.github.com/foundations/typography)
- [GitHub colour](https://brand.github.com/foundations/color)
- [Primer product design](https://primer.style/product/)
- [Primer colour roles](https://primer.style/product/getting-started/foundations/color-usage/)
- [Fluent layout](https://fluent2.microsoft.design/layout)
- [Fluent navigation](https://fluent2.microsoft.design/components/web/react/core/nav/usage/)
- [Linear display options](https://linear.app/docs/display-options)
- [Notion views and filters](https://www.notion.com/help/views-filters-and-sorts)
- [Raycast action panel](https://developers.raycast.com/api-reference/user-interface/action-panel)
- [UI Bakery asset dashboard](https://uibakery.io/templates/it-asset-management-dashboard)

