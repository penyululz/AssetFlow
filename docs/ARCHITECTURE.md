# Architecture

AssetFlow Community is one program on one computer. Nothing it starts can be reached from another machine. The window starts its own private engine, and the engine starts the database and the application:

```
desktop/standalone.mjs      the window (Electron): splash, main window, File menu
        │  starts "engine standalone", reads READY <address>, writes "stop" to end it
engine/standalone.ts       the engine: prepares the data folder, starts and stops the two below
        ├── PostgreSQL 17    its own cluster in the data folder, 127.0.0.1, a free port
        └── the application  Next.js (app/, components/, lib/), 127.0.0.1, a free port
```

On Linux and Docker there is no window: `packaging/local/assetflow` starts the same engine, and the person opens the address it prints in their own browser.

## The window (`desktop/`)

- One instance only. Opening the program again brings the existing window forward.
- Starts the engine as a child process and shows `ui/starting.html` until the engine prints `READY`.
- The main window loads the engine's address and stays on it. Every request that is not to this computer (`127.0.0.1`) or one of the program's own files is cancelled before it leaves, and the browser engine's own background network features are switched off.
- Closing the window writes `stop` to the engine and waits for it to finish, so the database is always shut down properly.
- `previous.mjs`: after a new installation, finds records put away by an earlier uninstall, or a backup in Documents, and asks whether to use them. It only moves folders and never deletes them.
- File menu: back up, test or restore a backup, unlock a Drive backup, backup history and schedule, open the backups and records folders. Restoring always tests the backup first and asks for the workspace's name (`ui/recovery.html`).

## The engine (`engine/`)

| File | What it does |
|---|---|
| `cli.ts` | Entry point. `init` makes the data folder ready: folders (with `secrets` and `config` limited to this user, SYSTEM and Administrators), settings, passwords, the database cluster, migrations. `runApp` starts the application. |
| `upgrade.ts` | Before migrations run: refuses a database made by a newer program, and backs up a workspace with records first ("pre-upgrade 3.3.0 to 3.4.0 …"). |
| `acl.ts` | Sets and checks the folder permissions on Windows (by SID) and elsewhere (`chmod 700`). |
| `standalone.ts` | `standalone` (run until told to stop) and the one-off commands the window uses: `standalone-backup`, `-check-backup`, `-recent`, `-review`, `-restore` and `-unlock`. Clears what an interrupted run left behind. |
| `config.ts` | Where things are; the settings file and its validation. |
| `secrets.ts`, `platform.ts` | The database passwords: generated here and never shown. Sealed for the computer with DPAPI on Windows; files only the user can read on Linux. |
| `database.ts` | `initdb`, start and stop through `pg_ctl`, the two database roles, running migrations. |
| `backup.ts` | Backup into a new folder with a manifest of SHA-256 checksums; verification; restore through a staging database so a failed restore leaves nothing half-done; the maintenance lock. |
| `recovery.ts` | Opens a backup in a separate, temporary workspace to test it, and replaces the records only with the receipt of a passed test, after a safety copy. |
| `auto-backup.ts` | The scheduled backups and Drive uploads. `backup-schedule.ts` works out the days, `backup-state.ts` and `backup-journal.ts` record every copy, `retention.ts` removes old ones. |
| `readiness.ts` | "Started" is not "working": the application must answer a real question before the window opens. |
| `service-log.ts` | For a Windows service, which has no window: keeps what the program reports in `host.log`, and one earlier file when that is full. |
| `edition.ts` | What this edition does where another edition would do more. In Community: nothing extra. |

`npm run build:engine` bundles the engine into `engine-dist/cli.mjs`, which is what the installed program runs.

On every start the engine: removes a lock left by a run that was cut short, stops a database left running, reuses last time's ports if they are free, runs `init` (which applies any new migrations), starts PostgreSQL and the application, and waits until the application answers.

## The application (`app/`, `components/`, `lib/`)

AssetFlow Community has no accounts, sign-in, sessions or roles. Every page and request passes the host check in `lib/server/local-gate.ts` first (only `localhost`, `127.0.0.1` and `[::1]` are served; anything else gets 403 `BAD_HOST`, before any database read) and then acts as one built-in identity, the "Local workspace". `lib/server/local-workspace.ts` creates it atomically on the first request, along with a default organisation if none exists, and it supplies the stable author for history and background jobs. Rows for former staff accounts stay in `users`, without any sign-in details, so the records they made still show their names; nothing new is assigned to them. The engine asks `GET /api/ready` whether the application is working. Weeks, purchases and handovers keep their steps (submitted then approved, requested then approved then ordered then received), and the one operator does each step, including approving their own request. Accounts and tickets were removed in 3.3.0 (migration `0034`).

- **One way to write.** Every change goes through `POST /api/mutate` with an action name, a request identity and a payload, to `lib/server/mutations.ts`. Each action has a `parse` and a `run` in `lib/server/actions/`. A repeated request identity returns the first result, so a retry never does the work twice.
- **Scripts.** `proxy.ts` gives each page a fresh script nonce, so only the program's own scripts run.
- **Two database roles.** Migrations run as the owner. The application runs as `labreport_app`, which cannot change the schema.
- **Nothing is overwritten silently.** Rows carry a version; a save against an older version is refused and says so. Ledgers (stock movements, events, audit) are append-only.
- **History.** Item state is recorded over time, so any report can be shown as it was on a past date.
- **Background work** (`lib/server/jobs.ts`): imports and large exports run as jobs with progress, cancel and resume, each step with its own identity.
- **Files** (`lib/server/files.ts`): uploaded files are stored by their SHA-256 in the data folder.
- **Workbook import** (`lib/server/workbooks/`): reads the workbook in a worker with strict limits, shows what will be recorded, then records items, weekly results, issues and work orders, each once.
- **Importing somebody's own list** (`workbooks/list-plan.ts`, `list-import.ts`, `csv.ts`; the rules for headings, dates and prices are in `lib/domain/asset-list.ts`): the check and the import work from the same plan, so what was reviewed is what is done. Each row is one `import.asset` save, which looks again whether the row is already here inside its own transaction. `import.undoAsset` takes one back only if nothing has happened to it since.
- **What can be lent** (`lendable` in `assets/inventory.ts`) is the rules of `checkout.create` written as a filter. A test in `tests/api/loans-together.test.ts` hands out every asset of a site and compares: change one and the other must follow. A loan's changed return dates are read from its `checkout.due` audit events, so they need no table of their own.
- **Downloading the list** (`assets/inventory-export.ts`): `GET /api/inventory/export` takes the same filters as the list, read in one place (`assets/inventory-query.ts`). Its headings are ones the list import recognises; a test imports what it exports.
- **Asset tags** (`allocateTag` in `actions/item-create.ts`): the site code, then the product type's tag prefix (`ref_options.tag_prefix`) or the kind letter, then a number from a per-site counter for that prefix or kind. A tag, once given, is reserved for its item for good (`item_tags`).
- **Weekly submission** (`buildWeekReport` in `reports/reports.ts`, `runSubmit` in `actions/workflow.ts`): the preview and the submission build the same report and compare a content token, so what is stored is what was seen. An item nobody touched takes its last complete result (`withCarriedOver`). On submit, that result is copied into the week with `observations.auto_carried`, keeping the original check's date and person.

## Where the code is

| Folder | Holds |
|---|---|
| `app/` | Pages and `app/api/` routes. Pages are thin: they load a summary and show one screen |
| `components/` | The screens, grouped by what they are for: `home`, `assets`, `inspections`, `maintenance`, `loans`, `transfers`, `purchasing`, `reports`, `sites`, `settings`, `backup`, plus the shared `ui` and `shell` |
| `lib/domain/` | Rules with no database: weeks, tags, conditions, parts, reservations |
| `lib/server/` | Reads and writes, in the same groups as the screens. `actions/` holds every change that can be saved |
| `lib/client/` | Saving, drafts and formats used in the browser |
| `lib/edition/` | The few places where editions differ: name, request checks, server and screens |
| `lib/db/`, `drizzle/` | The schema and its migrations |
| `engine/`, `desktop/` | The engine and the window |
| `packaging/`, `scripts/`, `tests/` | Builds, tools and tests |

The server code is shared between editions, so a few saves have no screen in Community: reservations (`request.reserve`), maintenance schedules (`maintenance.save`, `maintenance.generate`) and service costs (`workorder.service`).

## Data

`lib/db/schema.ts` is the schema; `drizzle/` holds the migrations, generated by drizzle-kit with grants and triggers added by hand. A released migration is never edited.

## Packaging

`scripts/package.ts` stages Next's standalone server, its traced runtime files, the engine and its traced external imports, the Excel worker's dependencies, and portable copies of Node.js and PostgreSQL into `dist/stage/app`. It excludes development files and refuses private files or build/test packages. `electron-builder` wraps that and the window into one Windows installer. `packaging/local/` makes the Linux package and the container from the same stage. The installed program needs nothing else from the computer and nothing from the Internet.
