# Architecture

AssetFlow is a Windows desktop program. Its screens are built with web technology, but there is no server to run and nothing to reach over a network: the window starts a private engine on the same computer and talks only to it.

```
desktop/standalone.mjs      the window (Electron): splash, main window, File menu
        │  starts "engine standalone", reads READY <address>, writes "stop" to end it
engine/standalone.ts       the engine: prepares the data folder, starts and stops the two below
        ├── PostgreSQL 17    its own cluster in the data folder, 127.0.0.1, a free port
        └── the application  Next.js (app/, components/, lib/), 127.0.0.1, a free port
```

## The window (`desktop/`)

- One instance only. Opening the program again brings the existing window forward.
- Starts the engine as a child process and shows `ui/starting.html` until the engine prints `READY`.
- The main window loads the engine's address and stays on it. Every request that is not to this computer (`127.0.0.1`) or one of the program's own files is cancelled before it leaves, and the browser engine's own background network features are switched off.
- Closing the window writes `stop` to the engine and waits for it to finish, so the database is always shut down properly.
- File menu: back up, put a backup back, open the backups and records folders.

## The engine (`engine/`)

| File | What it does |
|---|---|
| `cli.ts` | Entry point. `init` makes the data folder ready: folders, settings, passwords, the database cluster, migrations. `runApp` starts the application. |
| `standalone.ts` | `standalone` (run until told to stop), `standalone-backup`, `standalone-restore`. Clears what an interrupted run left behind. |
| `config.ts` | Where things are; the settings file and its validation. |
| `secrets.ts` | The database passwords: generated here, stored encrypted by Windows (DPAPI), never shown. |
| `database.ts` | `initdb`, start and stop through `pg_ctl`, the two database roles, running migrations. |
| `backup.ts` | Backup into a new folder with a manifest of SHA-256 checksums; verification; restore through a staging database so a failed restore leaves nothing half-done; the maintenance lock. |
| `readiness.ts` | "Started" is not "working": the application must answer a real question before the window opens. |

`npm run build:engine` bundles the engine into `engine-dist/cli.mjs`, which is what the installed program runs.

On every start the engine: removes a lock left by a run that was cut short, stops a database left running, reuses last time's ports if they are free, runs `init` (which applies any new migrations), starts PostgreSQL and the application, and waits until the application answers.

## The application (`app/`, `components/`, `lib/`)

The default project and the desktop open without accounts. `lib/server/local-workspace.ts` creates one internal administrator identity atomically, along with a default organisation if none exists. The identity supplies stable foreign keys for history, ownership and background jobs; the user never chooses credentials. Existing records and users are preserved. The desktop always sets `AM_REQUIRE_LOGIN=0`. An explicitly configured source server may set `AM_REQUIRE_LOGIN=1` to exercise the legacy staff-account workflow. Single-workspace report and purchase approvals can be performed by the same operator.

- **One way to write.** Every change goes through `POST /api/mutate` with an action name, a request identity and a payload, to `lib/server/mutations.ts`. Each action has a `parse` and a `run` in `lib/server/actions/`. A repeated request identity returns the first result, so a retry never does the work twice.
- **Two database roles.** Migrations run as the owner. The application runs as `labreport_app`, which cannot change the schema.
- **Nothing is overwritten silently.** Rows carry a version; a save against an older version is refused and says so. Ledgers (stock movements, events, audit) are append-only.
- **History.** Item state is recorded over time, so any report can be shown as it was on a past date.
- **Background work** (`lib/server/jobs.ts`): imports and large exports run as jobs with progress, cancel and resume, each step with its own identity.
- **Files** (`lib/server/files.ts`): uploaded files are stored by their SHA-256 in the data folder.
- **Workbook import** (`workbook*.ts`): reads the workbook in a worker with strict limits, shows what will be recorded, then records items, weekly results, issues and work orders, each once.
- **Asset tags** (`allocateTag` in `actions/item-create.ts`): the site code, then the product type's tag prefix (`ref_options.tag_prefix`) or the kind letter, then a number from a per-site counter for that prefix or kind. A tag, once given, is reserved for its item for good (`item_tags`).
- **Weekly submission** (`buildWeekReport` in `reports.ts`, `runSubmit` in `actions/workflow.ts`): the preview and the submission build the same report and compare a content token, so what is stored is what was seen. An item nobody touched takes its last complete result (`withCarriedOver`). On submit, that result is copied into the week with `observations.auto_carried`, keeping the original check's date and person.

## Data

`lib/db/schema.ts` is the schema; `drizzle/` holds the migrations, generated by drizzle-kit with grants and triggers added by hand. A released migration is never edited.

## Packaging

`scripts/package.ts` stages Next's standalone server, its traced runtime files, the engine and its traced external imports, the Excel worker's dependencies, and portable copies of Node.js and PostgreSQL into `dist/stage/app`. It excludes development files and refuses private files or build/test packages. `electron-builder` wraps that and the window into one NSIS installer. The installed program needs nothing else from the computer and nothing from the Internet.
