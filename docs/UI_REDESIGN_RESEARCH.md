# UI research and application to Asset Management

Reviewed 12 October 2026. This review combines public primary-source product documentation, the supplied GitHub PDF, read-only inspection of UI Bakery's public preview, and the current project's source. It is not a user study, a timed usability test or a visual inspection of a running copy of the current application.

## Reference findings

| Reference | Observed or documented pattern | Proposed application |
| --- | --- | --- |
| GitHub 2026 PDF | Neutral colour foundation with selective green, Mona Sans, consistent iconography and grid alignment. The PDF separates branded illustration from product-oriented visuals. | Use neutral light/dark surfaces and restrained green emphasis; define product-scale tokens. Keep promotional art outside operational screens. |
| [Primer](https://primer.style/product/getting-started/foundations/color-usage/) | Semantic colour roles separate primitive values from component meaning and adapt across themes. | Centralise surface, text, focus, selection and status tokens; ensure all screens and overlays share them. |
| [Fluent layout](https://fluent2.microsoft.design/layout) and [navigation](https://fluent2.microsoft.design/components/web/react/core/nav/usage/) | A consistent grid and responsive content regions support different window sizes. Navigation identifies the main app sections. | Keep the desktop sidebar clear and scrollable, use full width for data and preserve every destination when collapsed or resized. |
| [Linear display options](https://linear.app/docs/display-options) and [search](https://linear.app/docs/search) | Lists use explicit display controls and context-specific search/filter actions. | Give existing list tools a compact, consistent position; clarify current scope without adding new search behavior. |
| [Notion views](https://www.notion.com/help/views-filters-and-sorts) | Database views organise visible properties, filtering and sorting. | Improve the app's existing saved-view and column-chooser presentation rather than inventing new view storage. |
| [Raycast action panel](https://developers.raycast.com/api-reference/user-interface/action-panel) | Actions are context-aware, grouped by meaning and associated with keyboard shortcuts. | Refine the existing command palette and action grouping; keep visible buttons available and show Windows shortcut conventions. |
| [Snipe-IT getting started](https://snipe-it.readme.io/docs/getting-started) | Asset identity, status and checkout/checkin are distinct operational concepts. | Make identity, condition, lifecycle and custody legible in their respective current fields; don't conflate them into a generic green status. |
| [EZOfficeInventory work orders](https://www.ezofficeinventory.com/industries/work-order-software) | Work management connects asset maintenance and inventory context. | Improve the existing issues/work-order screens and cross-links while keeping their current lifecycle and validations. |
| [UI Bakery asset dashboard](https://uibakery.io/templates/it-asset-management-dashboard) and [public preview](https://uibakery.app/BpTREJ7Czf) | The preview shows a sidebar, top search, category selectors with counts, overview metrics, distribution charts, a table toolbar, sortable columns and pagination. Its Reports page shows report titles, dates, states and view/download controls. | Borrow its information hierarchy, compress oversized summary areas and make the current app's tables prominent. Use Equipment/Tools/Supplies, current metrics and existing weekly/period reports. |

## What the UI Bakery reference does not authorise

The template advertises analytics, financial/depreciation reports and account/security settings. Those capabilities do not become requirements for this redesign. Its seeded counts, staff identity, values, categories and report titles are demonstration content. None should be imported into this project. Do not add its login/avatar menu, 2FA, cloud integrations, new report generators, valuation charts or inline edits that the current application does not already support.

The observed hierarchy is useful, but placing large charts above the inventory can force the daily work below the fold. For this app, keep Home focused on current overview information and make Inventory a table-first workspace. This is a design inference from the reference, not an observed usability result.

## Current project evidence

- Next.js 16, React 19, TypeScript and plain global CSS provide the UI; Electron packages the Windows desktop app. A framework migration is unnecessary.
- `components/AppShell.tsx` already implements grouped navigation, a remembered collapsed sidebar, a mobile menu, a Ctrl+K or `/` command palette, an Add item panel, connection feedback and toasts. Local-workspace logic bypasses application sign-in. Preserve all of these behaviors.
- `app/globals.css` already provides theme variables and automatic dark mode. Its base controls use 44 px minimum height and much of its typography starts at 16 px. Smaller desktop-specific control treatments are a design opportunity, with touch and zoom accessibility retained.
- `components/InventoryScreen.tsx`, `ListTools.tsx`, `BulkBar.tsx` and `BulkArchive.tsx` contain search, dependent classification filters, sort, archived visibility, column choices, saved views and bulk selection/actions. They need presentation refinement, not replacement by a simpler feature set.
- `ItemDetailScreen.tsx` already has conditional Details, Assessments, Issues and work, Custody, Stock movements and History tabs, plus place and parts controls. A proposed universal tab layout must respect these conditional differences.
- `ImportScreen.tsx` already includes template download, file reading, problem reporting, mappings, preview, confirmation and background progress. All controls and preview boundaries must remain intact after repositioning.
- `WeekScreen.tsx`, `WeekSteps.tsx`, `ReportsScreen.tsx` and `PeriodScreen.tsx` represent existing inspection, checklist, preview/submission/review and reporting tasks. Submitted revisions and export contracts are protected behavior.
- Procurement, licences, reference data, custom fields, checklists, sites/places, notifications, settings and background work already exist. A redesign confined to Home and Inventory would be incomplete.

## Recommended direction

Use the GitHub PDF for visual character, Primer and Fluent for practical product constraints, and the asset dashboard/productivity references for hierarchy and interaction. Improve density, alignment, navigation grouping, button placement and task sequencing in the UI. Keep every existing feature, control and business transition. Exact pixel dimensions and semantic token assignments are proposed in `BRAND_GUIDELINES.md`; they are our product decisions rather than findings attributed to reference products.

