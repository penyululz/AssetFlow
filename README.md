# AssetFlow

A Windows desktop program for keeping track of lab equipment: what each lab has, what condition it is in, what was checked this week, what is wrong and who is dealing with it. Its local workspace runs entirely on one computer without Internet access, a separate server, email or a password.

Optionally, link an organisation's team workspace under Settings to copy and work on its tickets. That feature contacts the chosen workspace and keeps its records separate from the local inventory.

Other people do not connect to it. They are given what it produces: the week's report and period reports as Excel or PDF.

## What it does

- **Inventory**: equipment, tools and supplies per lab, each with an asset ID, serial number, product type, custom fields, where it is kept, and parts fitted inside other equipment. Asset IDs follow the product type: a desktop computer in lab L1 is L1-PC-001, a laptop L1-LP-001; the prefixes can be changed under Reference data.
- **Weekly inspection**: every item checked for presence and condition, a checklist, a preview, then submission and review. An item nobody checked that week keeps its last result, marked "carried over, not re-checked". A submitted report is stored and never rewritten.
- **Issues and work orders**: problems found and the work to deal with them, with priority, owner, due date and status, and their history as it was on any past date. A work order's status can be moved on from the weekly report itself.
- **Assessments**: dated condition assessments with photos or PDFs as evidence.
- **Reports**: the weekly report and any-period report on screen, as Excel and as PDF.
- **Excel in and out, in one format**: the program makes a workbook for a lab and a week, listing what the lab has; someone fills it in away from the computer; importing it records the results and raises the issues and work orders its rows report. The week's Excel report is written in that same layout (an `Asset_Register` tab and a `WEEK` tab, followed by the summaries), so a report reads like the workbook and can be imported elsewhere. Older weekly-report workbooks are read too.
- **Stock** of supplies by movement, **transfers** between labs, **check-outs**, **licences**, **purchase requests**, **saved views**, **bulk actions**.
- **Backup and restore** from the File menu, to any folder or USB drive.

Unknown is never shown as healthy: an item with no result is reported as not checked, not as working, and a result carried over from an earlier week is always marked as such.

## Install (Windows 10 or later, 64-bit)

1. Download `AssetFlow-Setup-<version>.exe` from the Releases page and run it. Windows asks once for an administrator, to put the program in Program Files.
2. Open **AssetFlow** from the Start menu or the desktop. The first start takes a minute or two.
3. The workspace opens directly. Choose **Add item**, create your first lab, and start.

That is all. There is nothing to configure, and using it needs no administrator rights. Closing the window stops it completely.

The local workspace works offline. The program contacts another computer only if you link a team workspace; its window still talks only to the local engine. The installer contains everything the local workspace needs.

More: [installing, updating, backing up, moving to another computer](docs/INSTALL.md).

## Where things are

| What | Where |
|---|---|
| Your records (database, uploaded files, logs) | `%LOCALAPPDATA%\AssetManagement`, in your own Windows profile |
| Backups | Where you choose from **File > Back up the records…** |
| The program | `C:\Program Files\AssetFlow` |

## Limits you should know about

- One computer, one set of records. Two computers have two separate sets; records move between them by backup, or by Excel workbook.
- The desktop uses one local workspace. Anyone using the same Windows profile can open its records without an application password.
- English only. The time zone is fixed to Asia/Kuala_Lumpur and reporting weeks end on Friday.
- The installer is not code-signed, so Windows SmartScreen may ask you to confirm before running it.

## Status

| Area | State |
|---|---|
| The application (inventory, weekly reports, import, issues, reports, …) | 420+ automated server and unit tests and 100+ browser tests pass against PostgreSQL 17 |
| The engine (set-up, start, stop, backup, restore) | Tested for real in a throwaway folder, including from the packaged program (`scripts/standalone-smoke.ts`) |
| The desktop window and the installer | Built and started by the authors; not yet widely used. Please report what happens |

## How it is built

It is a desktop program with a local engine inside it:

```
AssetFlow window (Electron)
        │ starts and stops
Engine (Node.js)  ──  the application (Next.js, React)   127.0.0.1 only
        │
     PostgreSQL 17                                          127.0.0.1 only
```

Nothing listens on the network. See [architecture](docs/ARCHITECTURE.md) and [security](docs/SECURITY.md).

TypeScript, Electron, Next.js 16, React 19, PostgreSQL 17, Drizzle ORM, Zod, ExcelJS, PDFKit, Vitest, Playwright with axe.

## Documentation

- [Installing, updating, backing up, restoring](docs/INSTALL.md)
- [How the work flows: a user guide](docs/USER-GUIDE.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Security](docs/SECURITY.md)
- [Building it from source, and testing](docs/DEVELOPMENT.md)
- [Contributing](CONTRIBUTING.md)

## Licence

[MIT](LICENSE). Bundled programs keep their own licences: Node.js (MIT), PostgreSQL (PostgreSQL Licence), Electron (MIT).

The screens were designed with other open-source asset tools as examples of workflow. No code was copied from them.
