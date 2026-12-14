# Changelog

Patch notes for AssetFlow, newest first. Each version says what was **added**, **changed**, **removed** and **fixed**, in plain words. Dates are when the work was done.

The project started as "LabReport v3", was renamed "Asset Management", and became **AssetFlow** in version 3.1.0. That is why the first version is 3.0, not 1.0.

| Version | Date | In one line |
|---|---|---|
| [3.2.0](#320--14-december-2026) | 14 Dec 2026 | Automatic and Google Drive backups, a settable time zone, delete for archived things, a simpler menu, faster inventory; the team workspace removed |
| [3.1.1](#311--15-to-23-october-2026) | 15–23 Oct 2026 | Weekly carry-over, tags by product type, work status from the weekly report, a fuller weekly Excel |
| [3.1.0](#310--14-october-2026) | 14 Oct 2026 | The first AssetFlow release: new name, logo and design, and ticketing |
| [3.0](#30--8-to-10-october-2026) | 8–10 Oct 2026 | The first versions: inventory, weekly inspections, reports, and the move to one program on one computer |

---

## 3.2.0 — 14 December 2026

### Added
- **Automatic backups.** Once a day, while AssetFlow is open, a backup is made by itself in `Documents\Asset Management backups\Automatic`. The newest 14 are kept; backups you make yourself are never removed.
- **Google Drive backups.** Under Settings → Google Drive backups, each computer signs in with its own Google account (Gmail or work), and a copy of each day's backup goes to that account's Drive, in the folder "AssetFlow backups" (newest 14 kept).
  - The copies are **locked with a backup password**; without it nobody can open them, Google included.
  - AssetFlow can only see the files it puts in the Drive, nothing else.
  - **Back up now** button, and the last backup and upload times shown in Settings.
  - **File → Unlock a Drive backup…** opens a downloaded copy so it can be put back.
  - Guide: [docs/GOOGLE-DRIVE.md](docs/GOOGLE-DRIVE.md).
- **Time zone can be set** under Settings → Time zone for dates and reporting weeks (it used to be fixed to Malaysia time).
- **Delete for archived things.** An administrator can delete an archived item, site, place, licence, custom field or reference value, after a confirmation that lists what goes with it. Anything still in use is refused, and history and the audit trail are kept.
- **Place on Add item, Edit item and Add multiple**, including "Anywhere in the site" for things with no fixed place. Required fields are checked before saving.
- **Needs maintenance page**, listing everything that needs attention in one place.
- **Hide parts of the app** you do not use (Tickets, Transfers, Checkouts, Procurement, Licences) under Settings. Their records are kept.
- A speed-measuring script for large inventories (`scripts/bench-inventory.ts`).

### Changed
- **The menu reads as numbered steps of the work:** 1 Set up where things are, 2 Add your items, 3 Keep them working, 4 Move and lend, 5 Records. Configuration is folded away for administrators.
- **Faster inventory.** Paging and sorting are up to six times quicker (first page with 20,000 items: 0.33 s → 0.05 s). Searches of three or more letters use a search index.
- **Shorter wording** on buttons and messages throughout, for example "Create work order" instead of "Create a work order from these findings".
- IP address, AnyDesk ID and specifications are asked only for IT equipment.
- Background work is no longer in the menu; it opens from the links that need it.
- The Help menu now says "Works offline. Only a linked Google Drive receives backups."

### Removed
- **The team workspace, completely**, at the owner's request: linking a computer to a hosted workspace, pairing computers, the **Team workspace** and **Paired computers** screens, ticket sync, the hidden "cloud" mode and its email queue. Their database tables are dropped. Tickets themselves stay.
- Leftover files from the old network-hosting design, and unused code.

### Fixed
- The wrench icon, which was drawn broken.
- Names cut off on the tablet's narrow menu.
- A test that assumed today was in October 2026.

---

## 3.1.1 — 15 to 23 October 2026

### Added
- **Weekly carry-over.** An item nobody checked that week keeps its last result when the week is submitted, clearly marked "carried over, not re-checked".
- **Asset tags follow the product type**, for example `L1-PC-001` for a desktop computer and `L1-LP-001` for a laptop. Tags already given never change.
- **Change a work order's status from the weekly report** (step 2), without leaving it.
- **Fuller weekly Excel report:** asset details and custom fields, every issue and work order open during the week with its history, and work-order progress.
- A move kit for taking the project to a new computer.

### Changed
- Workbook import gives each item the right product type, so desktops get PC tags.
- Security and reliability repairs from a project audit; Electron 44.

### Fixed
- A flaky accessibility test on the tickets screen.

---

## 3.1.0 — 14 October 2026

### Added
- **The AssetFlow name, logo and design:** a new interface in light and dark, with the Mona Sans typeface bundled (nothing loaded from the internet).
- **Ticketing:** support requests with a requester role, queues, replies and internal notes, attachments, and links to issues and work orders.
- The first parts of an optional team workspace (removed again in 3.2.0).

### Changed
- One find field in place of the old lookup, Add item on every screen, Home led by this week's work.

---

## 3.0 — 8 to 10 October 2026

The first versions, called "LabReport v3" and then "Asset Management".

### Added
- **Inventory** of equipment, tools and supplies per lab, with asset IDs, serial numbers, product types, custom fields, places, and parts fitted inside other equipment.
- **Weekly inspection** with checklists, a preview, submission, review and stored reports that are never rewritten.
- **Issues and work orders**, **dated assessments** with photos and PDFs as evidence, and availability worked out from all of them.
- **Reports**: the weekly report and any-period report, on screen, in Excel and as PDF.
- **Excel in and out in one format**: a workbook for a lab and a week, filled in away from the computer and imported back.
- **Stock**, **transfers** between labs, **check-outs**, **licences and seats**, **purchase requests**, **saved views**, **bulk actions**, **needs attention** and **notifications**, **background jobs**.
- **Backup and restore** from the File menu.

### Changed
- **One program on one computer** (10 Oct 2026): AssetFlow starts its own database and application on the computer only, and stops them when closed. The earlier design for hosting it on a network (services, firewall rules, certificates, discovery) was removed.
- **Truly offline:** the window refuses every request that is not to this computer.
