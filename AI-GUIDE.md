# AssetFlow: the complete guide for AI coding assistants

This file is for AI coding assistants (Claude Code, Codex, Copilot, Cursor and similar) working on a fork or copy of AssetFlow. It explains what the project is, the rules that keep it safe, how to build and test it, how it is put together, and **where every file sits and what it does**.

> **Tip for forks.** Most assistants read a file with a fixed name at the start of a session. Copy or link this file to the name yours expects (for example `CLAUDE.md` or `AGENTS.md` at the top of the repository), or tell your assistant to read `AI-GUIDE.md` first.

Written for version **3.2.0** (14 December 2026). When you change the project, keep this file true: a wrong map is worse than none.

---

## Contents

1. [What AssetFlow is](#1-what-assetflow-is)
2. [Rules that must never be broken](#2-rules-that-must-never-be-broken)
3. [Toolchain and shell (Windows, PowerShell 5.1)](#3-toolchain-and-shell-windows-powershell-51)
4. [Commands and what "done" means](#4-commands-and-what-done-means)
5. [How it is put together](#5-how-it-is-put-together)
6. [Conventions](#6-conventions)
7. [Design and layout rules](#7-design-and-layout-rules)
8. [Known problems and what to do](#8-known-problems-and-what-to-do)
9. [Every file, and what it is for](#9-every-file-and-what-it-is-for)
10. [Recipes for common changes](#10-recipes-for-common-changes)
11. [What is built and what is not](#11-what-is-built-and-what-is-not)

---

## 1. What AssetFlow is

AssetFlow is an **offline Windows desktop program** for keeping track of equipment, tools and consumable supplies across sites (labs). People register items, inspect them every week, record issues and work orders, track custody (check-outs), stock, transfers between sites, software licences and purchases, raise support tickets, import Excel workbooks and produce Excel and PDF reports.

- **One program on one computer.** No server to host, no sign-in in the normal desktop mode (the "local workspace").
- **The window is Electron.** It starts a private **engine**, which runs its own **PostgreSQL 17** cluster and a **Next.js 16** application, both on `127.0.0.1` on free ports. Nothing listens on the network.
- **Backups.** A backup is made automatically once a day into `Documents\Asset Management backups\Automatic` (newest 14 kept). Optionally, each computer links its own Google account and a password-locked copy also goes to that account's Google Drive (`docs/GOOGLE-DRIVE.md`).
- **History.** The project was first called "LabReport v3", then "Asset Management", then AssetFlow. Internal identifiers still use the old names: the package is `labreport-v3`, the database roles are `labreport_owner`/`labreport_app`, the session cookie is `lr3_session`, routes use `/labs`, and the records folder is `%LOCALAPPDATA%\AssetManagement`. **Do not rename them**: installed copies depend on them. The interface says "Site" where the code says `lab`.
- **Removed on purpose.** A "team workspace" (linking computers to a hosted copy, pairing, ticket sync, an e-mail queue) existed and was removed in 3.2.0. Migration `0032` dropped its tables. Do not bring it back without a deliberate decision.

Stack: TypeScript, Electron, Next.js 16 (App Router), React 19, PostgreSQL 17, Drizzle ORM (schema and migrations; hand-written SQL for writes), Zod, ExcelJS, PDFKit, `@node-rs/argon2`. Tests: Vitest (unit and database tests), Playwright with axe accessibility checks. Node.js 24 or later.

## 2. Rules that must never be broken

1. **Never touch a real user's records.** The installed program keeps its database, files, settings and logs in `%LOCALAPPDATA%\AssetManagement`. Never read, modify, back up, restore into, delete or start a server on it. All tests use throwaway folders under `%TEMP%` and the throwaway development cluster in `.devdb/`. If a task truly needs the installed program's data, stop and ask the person you are working for, every time.
2. **Never edit a released migration** in `drizzle/`. Add a new numbered one (§10).
3. **One write path.** Every change to a record goes through `POST /api/mutate`, then `lib/server/mutations.ts`, then a `parse` and a `run` in `lib/server/actions/*`. Do not add other write endpoints for records. (The Google link under `/api/google` is a file in the records folder, not a record, which is why it has its own route.)
4. **Offline by default.** No CDN fonts, scripts or images; no telemetry, analytics or update checks. The only traffic that leaves the computer is the optional Google Drive backup, and only after an account is linked: the engine and the application talk to `oauth2.googleapis.com` and `www.googleapis.com`, with the `drive.file` scope only. Sign-in opens in the computer's own browser. The window's network lock (`desktop/standalone.mjs`) stays as it is. Fonts (Mona Sans) are bundled in `public/fonts/mona-sans/`.
5. **Preserve every control.** Never remove or merge a button, field, filter, tab, menu item, shortcut or route, and never change what it does, without a deliberate decision. Moving one is allowed but must be recorded in `docs/UI-CONTROL-INVENTORY.md`.
6. **Nothing is deleted or overwritten silently.** Rows carry versions and stale saves are refused. Ledgers, events, audit entries and ticket conversations are append-only, enforced by grants and `lr_append_only` triggers. **The one way to delete:** an administrator deletes an *archived* item, site, place, licence, custom field or reference value through `item.delete`, `lab.delete` and the like (`lib/server/delete.ts`), after a confirmation. The removal is done only by the `lr_delete_*` functions of migration `0030`; they are `SECURITY DEFINER`, owned by `labreport_owner`, and set the transaction-local flag `lr.purging`. History guards stand aside only when that flag is on and the table owner is deleting; the app role has no DELETE grant on history. Each delete adds one `<kind>.delete` audit entry. Do not add another delete path.
7. **Fail closed on permissions.** The `requester` role is refused everywhere except `memberRoute` routes and the `REQUESTER_ACTIONS` allowlist in `mutations.ts`. The automatic local administrator only answers to the host names `localhost`, `127.0.0.1` and `[::1]`, and that check happens before anything else, including the first database read.
8. **Branding.** Use the AssetFlow identity in `public/branding/assetflow-v1/`. Do not put GitHub's names, logos, the Octocat or mascots in the app.
9. **No AGPL code.** Other open-source asset tools (for example Snipe-IT) were looked at for workflow ideas only. Never copy their code, markup or styles.
10. **No new dependency without a reason** stated in the change. Do not downgrade major versions to silence `npm audit`.
11. **Ask before hard-to-reverse or outward actions:** publishing an installer, pushing, installing the app, changing Windows settings, closing someone's programs.
12. **Report honestly.** If a check was not run, say so. If a test is flaky, say which.

## 3. Toolchain and shell (Windows, PowerShell 5.1)

The project expects portable tools under `.tools/` (git-ignored; see `docs/DEVELOPMENT.md` for download links):

| Tool | Folder | Version |
|---|---|---|
| Node.js (Windows x64 zip) | `.tools/node` | 24.21.0 |
| Git (MinGit, optional if Git is installed) | `.tools/git/cmd` | 2.56.0.2 |
| PostgreSQL binaries (EDB zip) | `.tools/pgsql/bin` | 17.11 |
| The original zips | `.tools/downloads` | the above |

`scripts/setup-new-machine.ps1` extracts the zips from `.tools/downloads` when the tools are missing, installs the packages and checks everything. `scripts/devdb.ts` also accepts `LR3_PG_BIN` pointing at another PostgreSQL 17 `bin` folder, and the engine accepts `AM_TOOLS_DIR`.

Put the tools on the path in every new shell:

```powershell
$env:Path = "$PWD\.tools\node;$PWD\.tools\git\cmd;$env:Path"
```

PowerShell 5.1 pitfalls:
- No `&&` or `||`. Use `A; if ($?) { B }`.
- Do not use `2>&1` on native programs: it turns their stderr into errors.
- Commit messages: write the message to a file and use `git commit -F <file>`; piping a here-string has failed.
- Never put `${...}` inside double-quoted PowerShell strings in scripted text replacements: it expands to nothing and the replacement silently matches nothing. Use single quotes or an editor tool.
- Long commands (`vitest`, `playwright`, the installer) take 5–13 minutes. Run them in the background with a long timeout.

## 4. Commands and what "done" means

| Task | Command |
|---|---|
| Install dependencies | `npm ci` |
| Desktop dependencies (downloads Electron) | `cd desktop; npm ci; cd ..` |
| Browser for tests (once per machine) | `npx playwright install chromium` |
| Development database and `.env.local` | `npm run db:dev` (starts the `.devdb` cluster on 127.0.0.1:5543, creates `lr3_dev`) |
| Development server | `npm run dev` → http://127.0.0.1:3000 |
| Typecheck | `npx tsc --noEmit` |
| Forms and buttons check | `npx tsx scripts/check-forms.ts` |
| Unit and database tests | `npx vitest run` (or one file: `npx vitest run tests/api/x.test.ts`) |
| Production build | `npx next build` |
| Browser tests | `npx playwright test` (needs a prior `next build`; starts its own server on port 4410 and its own database) |
| Engine bundle | `npm run build:engine` |
| Stage the app for packaging | `npx tsx scripts/package.ts` (runs the builds itself) |
| Installer | `cd desktop; npx electron-builder --win nsis --x64; cd ..` → `dist/installer/AssetFlow-Setup-<version>.exe` |
| Engine smoke test of the packaged copy | `$env:AM_SMOKE_INSTALL = "$PWD\dist\installer\win-unpacked\resources\app"; npx tsx scripts/standalone-smoke.ts` (20 checks) |
| Desktop window smoke test | `node scripts/desktop-smoke.mjs` (packaged); `$env:AM_DESKTOP_SOURCE='1'` for the source runtime |
| Remove leftover test databases | `npx tsx scripts/devdb.ts prune` |
| Stop the development cluster | `npx tsx scripts/devdb.ts stop` |
| Measure inventory speed | `npx tsx scripts/bench-inventory.ts 100000` |
| Everything in one go | `npm run verify` |

**Full verification, in this order** (what "done" means for any non-trivial change):
1. `npx tsc --noEmit`
2. `npx tsx scripts/check-forms.ts`
3. `npx vitest run`: 467 tests in 61 files, about 10 minutes.
4. `npx next build`: about 1 minute. It sometimes stops once with a security notice from Next.js; run it again.
5. `npx playwright test`: 126 runs at desktop 1280, tablet 768 (accessibility only) and phone 360, about 10 minutes.
6. If anything that ships changed: `scripts/package.ts`, electron-builder, the engine smoke test, then the desktop smoke test. **The desktop smoke test needs the installed AssetFlow closed** (§8).

For small changes, run `tsc` and the affected test files only.

Ports: development cluster 5543, browser-test server 4410, ad-hoc preview 4420, development server 3000. The engine picks free ports.

## 5. How it is put together

```
AssetFlow window (Electron, desktop/standalone.mjs)
        │ starts and stops
Engine (Node.js, engine/)  ──  the application (Next.js: app/, components/, lib/)   127.0.0.1 only
        │
     PostgreSQL 17 (its own cluster)                                                 127.0.0.1 only
```

### Modes (`lib/server/local-workspace.ts`)
- **Local workspace** (default; the desktop always uses it). The engine sets `AM_REQUIRE_LOGIN=0`. One internal administrator identity is created automatically, with no sign-in. Requests must use host `localhost`, `127.0.0.1` or `[::1]`.
- **Account mode** (`AM_REQUIRE_LOGIN=1`): staff accounts, sessions and roles. **Vitest and Playwright run in this mode.**

### Roles (`lib/server/access.ts`)
- `administrator`: everything.
- `technician`: assigned sites only.
- `approver`: read-only inventory; approves weekly reports.
- `requester`: tickets only. Fail-closed.

### Writes
A write is `{ action, requestId, payload }` sent to `POST /api/mutate`.
- **Idempotency.** A `mutation_requests (actor_id, request_id)` row stores the request's fingerprint and result. A repeat returns the first result; a changed request with the same ID is refused.
- **Version checks.** `expectedVersion` is checked against `version` columns, which the `lr_touch_row` trigger bumps.
- **Errors** are `{ error, code, refId, issues:[{path,message}] }`. `AppError(status, code, message)` lives in `lib/server/errors.ts`; unknown errors become 500 with a reference `ERR-XXXXXX`.
- **Lock order:** tree guard (advisory locks in `guards.ts`), then item rows by id, then the rest.
- The client uses `useForm`/`useSaver` (`components/useForm.tsx`, `lib/client/save.tsx`). If a save's answer is lost, the client asks `/api/mutations/[id]` what happened before retrying.

### Database roles
Migrations run as `labreport_owner`; the app runs as `labreport_app`, which has no DDL. Every new table needs explicit `GRANT`s to `labreport_app`. Append-only tables need the `lr_append_only` trigger; versioned tables need `lr_touch_row`. Item changes are published to the `changes` table, which the client polls every 10 seconds through `/api/changes` (paused while the window is hidden).

### Engine start (`engine/standalone.ts`)
1. Clear a stale maintenance lock.
2. Stop a leftover database.
3. `init`: folders, DPAPI-sealed secrets, `initdb`, migrations, reference data.
4. Start PostgreSQL and the application.
5. Readiness check.
6. Print `READY <url>`; the window then loads that address.

Closing the window sends `stop`, which shuts the database down cleanly. Backups go to new folders with SHA-256 manifests. A restore goes through a staging database and keeps the previous records alongside.

### Automatic backups and Google Drive (`docs/GOOGLE-DRIVE.md`)
- **Daily backup:** `engine/auto-backup.ts`, started after READY. It looks once a minute (first look 2 minutes after start). A backup is due when the last is 24 hours old, or when Settings asked for "Back up now" (a file named `backup-now`). It goes to `AM_BACKUPS_DIR\Automatic`; the newest 14 folders named `Asset Management backup <stamp>` are kept and nothing else there is touched.
- **Google link:** `lib/server/google-link.ts` runs Google's installed-app sign-in with PKCE and a one-off answer address on `127.0.0.1`. The window opens only `https://accounts.google.com/o/oauth2/v2/auth` in the computer's browser (`isGoogleSignIn` in `desktop/standalone.mjs`). Scope `drive.file` only. The refresh key and the backup password are sealed with Windows DPAPI in `link.json` in the Google folder (`AM_DATA_DIR/google`, or `.google/` in development). The sign-in key (OAuth client) comes from `AM_GOOGLE_CLIENT_ID`/`AM_GOOGLE_CLIENT_SECRET` or from Settings (`client.json`). No key is shipped: each fork needs its own Google Cloud project.
- **Drive copy:** the newest local backup is locked by `lib/server/backup-pack.ts` (scrypt + AES-256-GCM in 1 MiB frames, `.afbackup`) and uploaded in pieces to the Drive folder "AssetFlow backups"; the newest 14 are kept, older ones go to the Drive bin. A failed upload is retried an hour later. Status is in `automatic-backups.json`.
- **Unlocking:** File → Unlock a Drive backup… asks for the password in a small window (`desktop/ui/password.*`) and runs `standalone-unlock <file> <folder>` with the password on its input; the folder is then used with File → Put a backup back….

### Reporting time zone
Set under Settings (`timeZone` in `settings`), Malaysia time (`Asia/Kuala_Lumpur`) by default. `lib/domain/zone.ts` holds the zone in force: the server loads it in `currentActor` (`loadTimeZone`, after the host check), screens take it from the settings the page was served with (`AppShell`). SQL uses `${timeZone()}` as a parameter; the database's own trigger uses `lr_time_zone()` (migration `0033`). **Never write a zone name into code.** Reporting weeks end on Friday (`lib/domain/weeks.ts`).

### Weekly reports, in short
- An item nobody touched in a week takes its last complete result when the week is submitted, marked "carried over, not re-checked" (`withCarriedOver` in `lib/server/reports.ts`).
- On submit, `buildReportDetails` (`lib/server/report-details.ts`) stores each item's details and every issue and work order open during the week; the Excel file is built from that snapshot. Reports submitted before that existed say "Not recorded in this report"; do not fill them from today's records.
- Asset tags look like `L1-PC-001`: site code, product-type prefix (`ref_options.tag_prefix`), a counter per site and prefix. Tags never change once given.

### Performance notes
- Inventory (`listInventory`) picks the page's ids first, joins the latest assessment only when a filter needs it, then fetches full details for those rows only. About 0.13 s per page with 100,000 items.
- Searches of three or more characters use trigram indexes (`pg_trgm`, migration `0031`), one lookup per field.
- Slowest with 100,000 items: the condition and Needs maintenance filters (0.5–0.9 s).
- `next build` is limited to 2 workers; Vitest workers are capped at 1.5 GB heap and run one file at a time; test databases are copied from a migrated template named `lr3_tpl_<hash of drizzle/>`.

## 6. Conventions

- **Code style:** match the surrounding code. Comments are plain English sentences about *why*, in British spelling (organisation, licence, colour). Names are descriptive. Server writes use Drizzle's `sql` template, not the query builder.
- **Interface wording:** plain words; say what happened and what to do. Sentence case, British spelling. "Site" for `lab`. Never show an unknown state as healthy. Errors name the field.
- **Native HTML controls**, no component library. Every `<button>` has an explicit `type`; every `<form>` has a submit button. `scripts/check-forms.ts` enforces both.
- **Drafts** stay in memory (`lib/client/drafts.ts`), never in `localStorage`.
- **Tests:** a refusal is tested as carefully as a success. Database tests use `tests/helpers/testdb.ts` (`openTestDb`, `mutate`, `addLab`, `addUser`); `mutate` fills `expectedVersion` and revision fields the way a fresh screen would.
- **Browser tests** select by label and role (`getByRole`, `getByLabel`), not CSS.
- **Commits:** a summary line, then bullets in plain words, then a `Verified:` line listing what was run with its counts. Never commit real data, databases, exports, `.env*` files, certificates, or screenshots with real names.

## 7. Design and layout rules

Source of truth: `docs/BRAND_GUIDELINES.md`; background in `docs/UI_REDESIGN_RESEARCH.md`; the control inventory in `docs/UI-CONTROL-INVENTORY.md` and `docs/ui-inventory/`.

- **Colours:** `--am-*` tokens on `:root` in `app/globals.css`, light and dark through `prefers-color-scheme`. No theme picker. Mostly neutral greys; the green accent (`#08872B` light, `#8CF2A6` dark) is used sparingly. AA contrast everywhere; forced-colours and print styles exist.
- **Type:** Mona Sans (bundled) at 14/20 body, 24/30 page title, 17/24 section; tabular numbers. Asset IDs in Mona Sans Mono.
- **Sizes:** 4 px grid. Sidebar about 240 px, rail about 60 px, header 52–56 px. Controls 36–40 px, table rows 40–44 px. Radii 6 px on controls, 8 px on panels; 1 px separators; shadows only on overlays.
- **Layout:** full width for inventory and reports. Tables stay tables at desktop widths. No sideways page scroll at 360 px. Check 1366×768, 1920×1080, 2560×1440, 1024×768 and 360 px, in both themes.
- **Navigation** (`components/AppShell.tsx`, `staffGroups` and `adminEntries`), in the order the work is done, numbered so a newcomer sees where to start:
  - Home.
  - 1 Set up where things are (crumb "Sites and places"): Sites, Places.
  - 2 Add your items (crumb "Inventory"): Inventory.
  - 3 Keep them working (crumb "Maintenance"): Needs maintenance, Weekly inspection, Issues and work orders, Tickets.
  - 4 Move and lend (crumb "Movement"): Transfers, Checkouts, Procurement.
  - 5 Records: Reports, Licences.
  - Configuration (administrators, folding, not numbered): Checklists, Reference data, Custom fields, Import, Settings and similar.
  - A requester sees Tickets only. Steps are renumbered after hidden parts are taken out, so the numbers never skip.
  - Tickets, Transfers, Checkouts, Procurement and Licences can be hidden under Settings → Parts of the app shown in the menu (`hiddenParts`, `lib/domain/parts.ts`). Hiding keeps pages and records.
  - Background work (`/jobs`) is not in the menu; it opens from links after an export or import. Ctrl+K or `/` opens the command palette.
- **States:** empty states stay complete and useful. A failed load is never shown as an empty list. Charts only from data that already exists.
- **Every interface change** keeps every control from the inventory, passes the axe checks in the browser tests, and gets screenshots in both themes when it is visual (`docs/screenshots/`).

## 8. Known problems and what to do

| Symptom | Cause | What to do |
|---|---|---|
| Tests or builds crash with "Committing semi space failed" or "memory allocation failed" | Windows ran out of commit memory, once caused by a cloud-sync client holding ~24 GB while syncing the folder that held the project | Check `(Get-CimInstance Win32_OperatingSystem).FreeVirtualMemory` and the biggest processes. Keep the project out of cloud-synced folders. The pipeline itself needs well under 1 GB |
| PostgreSQL left running in `%TEMP%\am-second-*` or `am-engine-*` after a crash | A killed run cannot clean up | `tests/global-setup.ts` stops and removes them at the next Vitest start; manually: `.tools\pgsql\bin\pg_ctl stop -D <folder>\pgdata -m fast` |
| Many `lr3_*` databases in `.devdb` | Killed runs | Cleared automatically when older than 3 hours; `npx tsx scripts/devdb.ts prune` clears all |
| `.devdb` cluster fails to start after a crash | Crash recovery outlasts `pg_ctl -w` | Wait for `pg_isready`, then run again |
| `next dev` reloads in a loop | A log file written inside the project tree triggers Fast Refresh | Write logs outside the project, or use `next build` + `next start` |
| `AGENTS.md` appears or changes by itself | `next dev` adds a Next.js block to it | Keep or remove it deliberately; do not be surprised by it |
| A browser test failed once with a version conflict on phone width | Timing race | Run again; report it if it recurs |
| Desktop smoke fails with `electron.launch: Process failed to launch!` and exit code 0 | The installed AssetFlow is open; the window's single-instance lock hands over to it | Ask the person to close AssetFlow (it may be hidden; look for `C:\Program Files\AssetFlow\*` processes). Close it gracefully, never by killing it |
| An axe colour-contrast failure on a button inside a panel, not always | The panel's fade-in was scanned mid-way | Wait for `document.getAnimations()` to finish before scanning, as `tests/e2e/tickets.spec.ts` does |
| `next build` stops with `SecurityFatalError: Your version of Next.js is affected…` | Next.js shows an upgrade notice on some runs | Run the build again. Upgrading is a dependency change: ask first |
| `npm audit` reports moderate advisories (esbuild under drizzle-kit, uuid under ExcelJS, electron-builder's proxy chain) | Upstream | Reviewed; exposure judged narrow. Do not downgrade majors |

## 9. Every file, and what it is for

Folders that are git-ignored and never committed: `node_modules/`, `.next/`, `.tools/`, `.devdb/` (development cluster), `dist/` (staging and installers), `engine-dist/` (engine bundle), `test-results/`, `playwright-report/`, `.verify/`, `.files/` (development uploads), `.google/` (development Google link), `.env*`.

### Top level

| File | What it is |
|---|---|
| `README.md` | Public front page: what AssetFlow is, the download, FAQ, documentation table |
| `CHANGELOG.md` | Patch notes for every version, newest first (Added / Changed / Removed / Fixed) |
| `AI-GUIDE.md` | This guide |
| `CONTRIBUTING.md` | How to contribute |
| `LICENSE` | MIT |
| `package.json`, `package-lock.json` | The application's dependencies and npm scripts (§4) |
| `tsconfig.json` | TypeScript settings; `@/` maps to the repository root |
| `next.config.ts` | Next.js settings: standalone output, 2 build workers, security headers |
| `drizzle.config.ts` | drizzle-kit settings for generating migrations from `lib/db/schema.ts` |
| `vitest.config.ts` | Vitest settings: one file at a time, heap cap, global setup |
| `playwright.config.ts` | Browser-test projects (desktop 1280, tablet 768, phone 360), its own server on 4410 |
| `instrumentation.ts` | Runs once when the application starts: registers background job kinds and starts the job worker (every 15 s) |
| `.gitignore` | What is never committed |

### `app/`: pages and API routes (Next.js App Router)

Pages are thin: each loads its summary with `pageSummary` (`lib/server/page.ts`) and renders `AppShell` plus one `*Screen` component.

| Page | Screen |
|---|---|
| `app/layout.tsx` | Root layout: fonts, `<html lang>`, global CSS |
| `app/globals.css` | All styles: `--am-*` tokens, light/dark, components, print and forced-colours |
| `app/favicon.ico` | Browser tab icon |
| `app/page.tsx` | Home (`HomeScreen`) |
| `app/labs/page.tsx` | Sites (`LabsScreen`) |
| `app/labs/[id]/week/[friday]/page.tsx` | One site's weekly inspection and report for the week ending that Friday (`WeekScreen`) |
| `app/places/page.tsx` | Places (`PlacesScreen`) |
| `app/inventory/page.tsx` | Inventory list (`InventoryScreen`) |
| `app/inventory/[id]/page.tsx` | One item (`ItemDetailScreen`) |
| `app/equipment/page.tsx` | Old address for Inventory; redirects |
| `app/maintenance/page.tsx` | Needs maintenance (`MaintenanceScreen`) |
| `app/actions/page.tsx` | Issues and work orders (`ActionsScreen`) |
| `app/tickets/page.tsx`, `app/tickets/[id]/page.tsx` | Tickets list and one ticket |
| `app/transfers/page.tsx` | Transfers between sites |
| `app/checkouts/page.tsx` | Check-outs (custody) |
| `app/purchases/page.tsx` | Procurement |
| `app/reports/page.tsx`, `app/reports/[id]/page.tsx` | Submitted weekly reports and one report |
| `app/reports/period/page.tsx` | Report for a month or any period (`PeriodScreen`) |
| `app/licences/page.tsx` | Software licences |
| `app/notifications/page.tsx` | What needs attention |
| `app/jobs/page.tsx` | Background work (not in the menu) |
| `app/import/page.tsx` | Workbook import |
| `app/checklists/page.tsx` | Weekly checklists (administrators) |
| `app/reference/page.tsx` | Reference data: every list of choices (administrators) |
| `app/custom-fields/page.tsx` | Custom fields (administrators) |
| `app/settings/page.tsx` | Settings, including Google Drive backups and the time zone |
| `app/users/page.tsx` | Staff accounts (account mode) |
| `app/setup/page.tsx` | First-run setup (account mode) |
| `app/sign-in/page.tsx`, `app/change-password/page.tsx` | Sign-in and password change (account mode) |

API routes (`app/api/**/route.ts`) are thin wrappers that call `lib/server`. Reads are GET; the only record write is `mutate`.

| Route | What it does |
|---|---|
| `mutate` | **The one write path**: `{ action, requestId, payload }` → `executeMutation` |
| `mutations/[id]` | What happened to a save whose answer was lost |
| `changes` | IDs changed since a cursor, for the 10-second poll |
| `home`, `attention`, `notifications` | Home figures, attention counts, messages |
| `inventory` | Paged, filtered, sorted inventory list |
| `items/[id]`, `items/[id]/assessments`, `items/[id]/movements`, `items/[id]/parts` | One item, its assessments, its movement history, its parts |
| `labs`, `labs/[id]/week/[friday]`, `labs/[id]/week/[friday]/report` | Sites; one week's inspection; its report preview |
| `places` | Places |
| `issues`, `workorders` | Issues and work orders |
| `tickets`, `tickets/[id]`, `tickets/assets`, `tickets/options` | Tickets, one ticket, assets a requester may name, choice lists |
| `transfers`, `transfers/[id]` | Transfers |
| `checkouts` | Check-outs |
| `purchases` | Procurement |
| `licences`, `licences/[id]`, `licences/[id]/key` | Licences, one licence, revealing a licence key (audited) |
| `reports/[id]`, `reports/[id]/export` | A submitted report; its Excel/PDF |
| `reports/period`, `reports/period/export` | Period report; its Excel/PDF |
| `review` | Reports waiting for review |
| `checklists`, `reference`, `custom-fields` | Configuration reads |
| `settings` | Settings read |
| `google` | Google Drive link: status, sign-in key, start/unlink, Back up now (administrators) |
| `files`, `files/[id]` | Upload a file; download one |
| `jobs`, `jobs/[id]` | Background work |
| `workbook-template` | The blank inventory workbook |
| `names`, `duplicates` | Name suggestions; possible duplicate items |
| `delete-preview` | What deleting an archived thing would remove |
| `views` | Saved views |
| `users` | Staff accounts |
| `setup` | First-run setup |
| `auth/sign-in`, `auth/sign-out`, `auth/password` | Account mode sign-in, sign-out, password change |

### `components/`: client screens (React)

| File | What it is |
|---|---|
| `AppShell.tsx` | The frame of every page: sidebar with numbered steps, header, command palette (Ctrl+K), change poll, time zone in force |
| `Icon.tsx` | The inline SVG icon set |
| `useForm.tsx` | Form state, saving through `useSaver`, error mapping to fields |
| `ErrorSummary.tsx` | The box at the top of a form listing why it was not saved, each linked to its field |
| `HomeScreen.tsx` | Home: this week, attention, figures per site |
| `LabsScreen.tsx` | Sites: add, edit, archive, delete archived |
| `PlacesScreen.tsx` | Places inside sites |
| `PlaceField.tsx` | The place picker used on item forms (including "whole site") |
| `InventoryScreen.tsx` | Inventory list: search, filters, columns, saved views, bulk actions |
| `ListTools.tsx` | Shared list filters (multi-choice), column picker, paging |
| `BulkBar.tsx` | Actions on ticked rows |
| `BulkArchive.tsx` | Archiving many items as background work |
| `AddItemPanel.tsx` | Add item side panel |
| `BatchPanel.tsx` | Add 2–100 similar assets at once |
| `ItemFields.tsx` | The item fields shared by add, edit and batch |
| `ItemEditPanel.tsx` | Edit item side panel |
| `ItemDetailScreen.tsx` | One item: details, assessments, custody, parts, stock, history |
| `AssessmentsPanel.tsx` | An item's dated assessments |
| `AssessmentAttachments.tsx` | Photos and documents attached to an assessment |
| `PartsPanel.tsx` | What an item is fitted in, what is fitted in it, licence seats on it |
| `StockPanel.tsx` | Receive, use or recount a supply |
| `CheckoutsScreen.tsx` | Check-outs, and an item's Custody tab |
| `MaintenanceScreen.tsx` | Needs maintenance list |
| `ActionsScreen.tsx` | Issues and work orders (also used inside the weekly report) |
| `WeekScreen.tsx` | The weekly inspection of one site |
| `WeekSteps.tsx` | Steps 2–4 of the week: maintenance, declaration, submit and review |
| `ReportsScreen.tsx` | The body of a weekly report (preview and stored report) |
| `PeriodScreen.tsx` | Period report |
| `TicketsScreen.tsx`, `TicketDetailScreen.tsx` | Tickets list and one ticket |
| `TransfersScreen.tsx` | Transfers |
| `PurchasesScreen.tsx` | Procurement |
| `LicencesScreen.tsx` | Licences and seats |
| `NotificationsScreen.tsx` | What needs attention |
| `JobsScreen.tsx` | Background work, followed until finished |
| `ImportScreen.tsx` | Workbook import: read, look, import |
| `ChecklistsScreen.tsx` | Weekly checklists |
| `ReferenceScreen.tsx` | Every list of choices |
| `CustomFieldsScreen.tsx` | Custom fields |
| `SettingsScreen.tsx` | Settings (organisation, time zone, parts shown, and more) |
| `GoogleDriveSection.tsx` | Settings → Google Drive backups |
| `UsersScreen.tsx` | Staff accounts |
| `AuthForms.tsx` | Setup, sign-in and password forms |
| `DeleteDialog.tsx` | The confirmation before deleting an archived thing |

### `lib/client/`: browser-side helpers

| File | What it is |
|---|---|
| `api.ts` | `read`/`write` to the host; asks about a save whose answer was lost |
| `save.tsx` | `useKept`/`useSaver`: saving with request IDs and versions |
| `drafts.ts` | Unsaved form values, in memory only |
| `format.ts` | Dates and times in the reporting time zone; numbers |
| `types.ts` | Shapes the browser receives (type-only imports) |
| `reference.ts` | Cached lists of choices |
| `required.ts` | What Add item and Add multiple need before saving |
| `item-kind.ts` | Whether a name reads like a computer (offers specification fields) |
| `uploads.ts` | Files on their way to the host |
| `useEscape.ts` | Escape closes a side panel |
| `work-status.ts` | Work-order transitions, shared with the server |

### `lib/domain/`: pure rules (no database)

| File | What it is |
|---|---|
| `availability.ts` | Availability worked out from recorded facts, never typed in |
| `fingerprint.ts` | Stable hash of a write request (identical retry vs changed request) |
| `ip.ts` | IPv4/IPv6 validation |
| `names.ts` | Name tidying and comparison |
| `parts.ts` | Parts of the app that can be hidden from the menu |
| `tag-prefixes.ts` | Starting tag prefixes per product type |
| `tags.ts` | Asset tag format (`L2-PC-003`) |
| `weeks.ts` | Reporting weeks ending Friday; `todayIn` |
| `whole-site.ts` | The "whole site" place value |
| `work-status.ts` | The work-order status map |
| `zone.ts` | The reporting time zone in force |

### `lib/db/`: schema and reference data

| File | What it is |
|---|---|
| `schema.ts` | Drizzle schema of every table |
| `seed/reference.json` | The built-in lists of choices (product hierarchy, conditions, statuses…) |
| `seed/reference.ts` | Inserts missing reference values (never overwrites) |

### `lib/server/`: all server logic

| File | What it is |
|---|---|
| `mutations.ts` | The write dispatcher: action table, request-ID idempotency, `REQUESTER_ACTIONS` |
| `http.ts` | `route()`/`memberRoute()`/`publicRoute()`; origin and loopback-host checks; `readJson` (2 MB cap); `currentActor` |
| `auth.ts` | Passwords (Argon2id), sessions, sign-in limits |
| `access.ts` | Roles, `visibleLabs`, `seesAllSites`, `requireLabWrite` |
| `local-workspace.ts` | `accountsRequired()` and the automatic local administrator |
| `db.ts` | Connection pool (max 10), `getDb()`, `snapshot()` (repeatable-read read-only) |
| `errors.ts` | `AppError` and error shapes |
| `guards.ts` | Advisory-lock guards for the two tree structures |
| `query-helpers.ts` | Small shared SQL helpers |
| `page.ts` | `pageSummary` for pages; redirects to setup/sign-in when due |
| `settings.ts` | Settings read/parse/update; `loadTimeZone` |
| `setup.ts`, `users.ts` | First run; staff accounts |
| `home.ts`, `attention.ts`, `changes.ts` | Home figures; attention and messages; the change poll |
| `labs.ts`, `places.ts` | Sites; places |
| `inventory.ts` | The inventory list (fast paging, filters, search) and one inventory row |
| `assessments.ts` | Assessments read |
| `inspections.ts` | Weekly inspection read |
| `issues.ts` | Issues and work orders read |
| `asof.ts` | Maintenance and incident facts as at a report date |
| `backlog.ts` | Issues and work orders reconciled over a period |
| `reports.ts` | Everything a weekly report says (preview, submission, review, stored) |
| `report-details.ts` | The fuller record a report keeps for its Excel file |
| `period.ts` | Period reports |
| `export.ts`, `export-period.ts` | Excel and PDF of weekly and period reports |
| `checkouts.ts`, `stock.ts`, `transfers.ts`, `purchases.ts`, `licences.ts` | Reads for those areas |
| `tickets.ts` | Tickets read |
| `custom-fields.ts`, `reference.ts`, `views.ts` | Custom fields; lists of choices; saved views |
| `delete.ts` | Deleting archived things (calls the `lr_delete_*` functions) |
| `files.ts` | Uploaded files stored by SHA-256 (`FileStore`) |
| `jobs.ts`, `job-kinds.ts` | Background work and its kinds |
| `workbook.ts`, `workbook-load.ts`, `workbook-map.ts`, `workbook-import.ts`, `workbook-template.ts` | Reading untrusted workbooks (in a worker with limits), mapping their words to choices, importing, and the blank template |
| `backup-pack.ts` | Password-locked `.afbackup` files |
| `google-drive.ts` | The Google link file, sealing, Drive calls |
| `google-link.ts` | Google sign-in with PKCE; status for Settings |

`lib/server/actions/`: one file per area, each exporting `parse` and `run` pairs registered in `mutations.ts`:
`admin.ts` (sites, places, users, settings, checklists), `item-create.ts`, `item-edit.ts`, `batch.ts`, `import-item.ts`, `import-work.ts`, `assessments.ts`, `inspections.ts`, `workflow.ts` (weekly submit and review), `issues.ts`, `checkouts.ts`, `stock.ts`, `transfers.ts`, `purchases.ts`, `licences.ts`, `parts.ts`, `reference.ts`, `tickets.ts`.

### `drizzle/`: migrations

`0000_initial.sql` to `0033_time_zone_setting.sql`, generated by drizzle-kit and then hand-edited (grants, triggers, functions, partial indexes). `drizzle/meta/` holds drizzle-kit's snapshot of the schema after each migration and `_journal.json`. **Never edit a released migration.** Notable ones: `0001_roles_triggers` (roles, `lr_touch_row`, `lr_append_only`), `0026_tickets`, `0028_tag_prefixes_and_carry_over`, `0030_delete_archived` (`lr_delete_*`), `0031_search_index` (`pg_trgm`), `0032_remove_team_workspace`, `0033_time_zone_setting` (`lr_time_zone()`).

### `engine/`: the engine

| File | What it is |
|---|---|
| `cli.ts` | Command-line entry: `standalone` (run for the window), `standalone-backup`, `standalone-restore`, `standalone-unlock` |
| `standalone.ts` | Runs everything for the window; prints `READY <url>`; starts automatic backups |
| `config.ts` | Where things are kept (`AM_DATA_DIR`, `AM_INSTALL_DIR`, `AM_TOOLS_DIR`) |
| `database.ts` | The private PostgreSQL cluster: create, start, stop |
| `secrets.ts` | Generated passwords sealed with Windows DPAPI |
| `backup.ts` | Backup and restore folders with SHA-256 manifests |
| `auto-backup.ts` | Daily backups and the Google Drive copy |
| `readiness.ts` | Whether the parts are actually working |

### `desktop/`: the Electron window

| File | What it is |
|---|---|
| `standalone.mjs` | The window: starts the engine, menus (File → Back up / Put a backup back / Unlock a Drive backup), network lockdown, single-instance lock, Google sign-in hand-off |
| `ui/starting.html` | Shown while the engine starts |
| `ui/password.html`, `ui/password.js`, `ui/password-preload.cjs` | The small password window for unlocking a Drive backup |
| `build/icon.ico` | Installer and window icon |
| `package.json`, `package-lock.json` | Electron and electron-builder; the installer configuration (`build` key) |

### `scripts/`

| File | What it is |
|---|---|
| `devdb.ts` | Throwaway PostgreSQL 17 cluster for development and tests (`start`, `stop`, `dev`, `prune`) |
| `migrate.ts` | Applies migrations and reference data |
| `check-forms.ts` | Fails if a button lacks a `type` or a form lacks a submit button |
| `package.ts` | Stages everything an installation needs in `dist/stage/app` |
| `standalone-smoke.ts` | 20 checks of the engine in a throwaway folder (also on the packaged copy) |
| `desktop-smoke.mjs` | Starts the real window with throwaway records |
| `bench-inventory.ts` | Fills a throwaway database and times the inventory list |
| `make-inventory-workbook.ts` | Makes `docs/templates/Lab-Inventory-Workbook.xlsx` |
| `convert-workbook.ts` | Converts an older weekly workbook to the current layout |
| `ui-control-inventory.mjs`, `ui-control-inventory-doc.mjs` | List every control in the source; write the tables in `docs/UI-CONTROL-INVENTORY.md` |
| `setup-new-machine.ps1` | Extracts tools, installs packages, prepares the database, runs checks |
| `verify-snapshot.ps1` | Runs the full verification on a copy of a commit in `.verify/` |
| `prepare-public-repo.ps1` | Older helper that exports a clean single-commit copy |

### `tests/`

| Path | What it is |
|---|---|
| `global-setup.ts` | Clears leftovers from killed runs before Vitest starts |
| `helpers/testdb.ts` | Fresh database per test file from the template; `mutate`, `addLab`, `addUser` |
| `unit/*.test.ts(x)` | Pure and jsdom tests: domain rules, forms, saving and retry, uploads, place field, delete dialog, HTTP safety, desktop window, backup locking, Google Drive |
| `api/*.test.ts` | Database tests, one area per file (items, assessments, inspections, workflow, carry-over, issues, tickets, transfers, stock, checkouts, licences, parts, purchases, places, reference, custom fields, settings, delete, export, period, workbook import and mapping, jobs, engine, readiness, local workspace, inventory paging, and regression files from earlier audits) |
| `e2e/*.spec.ts` | Browser tests with axe checks, at three sizes; `first-run.setup.ts` makes the first administrator, `server.ts` starts the test server, `helpers.ts` holds shared steps |

### `docs/`

| File | What it is |
|---|---|
| `USER-GUIDE.md` | How the work flows, for users |
| `INSTALL.md` | Installing, updating, backing up, restoring |
| `GOOGLE-DRIVE.md` | Automatic backups, linking Google Drive, the one-time Google Cloud setup |
| `ARCHITECTURE.md` | How it is built |
| `SECURITY.md` | Threat model and protections |
| `DEVELOPMENT.md` | Building from source, tools, tests |
| `TICKETING.md` | Tickets: what is built (and what was removed) |
| `BRAND_GUIDELINES.md` | Colours, type, spacing, logo use |
| `UI_REDESIGN_RESEARCH.md` | Background research for the redesign |
| `UI-CONTROL-INVENTORY.md` | Every control, and every control moved, added or removed |
| `ui-inventory/controls-before.json`, `ui-inventory/controls-table.md` | The captured control list and its table |
| `plans/AssetFlow-Ticketing-Plan.md` | The ticketing specification |
| `plans/AssetFlow-Offline-Cloud-Plan.md` | An abandoned plan for a hosted team workspace (kept for reference) |
| `templates/Lab-Inventory-Workbook.xlsx` | The blank workbook for recording assets away from the computer |
| `screenshots/` | Screens in light and dark: `assetflow/` (main screens at 1366), `2026-12-14-simplify/` (numbered menu, required fields, maintenance), `tickets/`, `before/` and `after/` (the redesign), `assetflow-empty/` (empty states) |
| `design-history/` | Pictures of the design over time, numbered `01-…` onwards, with a README explaining each |

### `public/`

| Path | What it is |
|---|---|
| `branding/assetflow-v1/` | Logo (light, dark panel), app icon (PNG, ICO, 96, 256), banner, empty-inventory illustration, `manifest.json` (sizes and checksums), `README.md` (placement rules) |
| `fonts/mona-sans/` | Mona Sans and Mona Sans Mono (SIL Open Font Licence), bundled so nothing loads from the internet |

## 10. Recipes for common changes

**Add a migration**
1. Edit `lib/db/schema.ts`.
2. `npx drizzle-kit generate --name what_changed` (or `--custom` for hand-written SQL).
3. Append grants to `labreport_app`, triggers (`lr_touch_row`, `lr_append_only`) and partial indexes by hand.
4. The test template database rebuilds itself, because it is keyed by a hash of `drizzle/`.

**Add a write**
1. Add `parse` (Zod) and `run` in `lib/server/actions/<area>.ts`.
2. Register the action in `mutations.ts`.
3. On the client, use `useForm`/`useSaver`.
4. Write a database test for the refusals, not only the success.
5. Add it to `REQUESTER_ACTIONS` only if requesters must be able to use it.

**Add a screen**
1. `app/<name>/page.tsx` calling `pageSummary` and rendering `AppShell` with a new `components/<Name>Screen.tsx`.
2. A read route `app/api/<name>/route.ts` calling a function in `lib/server/<name>.ts`.
3. A menu entry in `AppShell.tsx` in the right numbered group; record it in `docs/UI-CONTROL-INVENTORY.md`.
4. A browser test that selects by role and label and passes axe.

**Add a setting**
1. Parse and store it in `lib/server/settings.ts` (`parseSettings`, `runSettingsUpdate`); it is audited automatically.
2. Show it in `SettingsScreen.tsx` with a label and hint.
3. Test it in `tests/api/settings.test.ts`.

**Change the version**
Update `package.json`, `package-lock.json`, `desktop/package.json` and `desktop/package-lock.json` together, add a `CHANGELOG.md` section, build the installer, and update the README's download link.

## 11. What is built and what is not

**Built and tested:** inventory, assessments, weekly inspections and reports (with carry-over), issues and work orders, transfers, check-outs, stock, licences, parts, procurement, places, custom fields, workbook import, background jobs, notifications, tickets (with the requester role), deleting archived things, backup and restore, automatic daily backups, Google Drive backups, settable time zone, the desktop installer, light and dark themes.

**Not built:**
- A shared weekly Google Sheet (designed in part; only Drive backups exist).
- A Google sign-in key shipped with the installer: each installation enters one under Settings, unless `AM_GOOGLE_CLIENT_ID`/`AM_GOOGLE_CLIENT_SECRET` are set.
- Load tests and a restore rehearsal.
- Retention of `mutation_requests`, expired `sessions` and `login_attempts` (they grow; a 30-day clean-up would need a migration granting DELETE and a nightly job).
- Code signing: the installer is unsigned, so Windows SmartScreen warns on computers that download it. electron-builder accepts a certificate (`CSC_LINK`/`CSC_KEY_PASSWORD`) or Azure Trusted Signing (`win.azureSignOptions`).
