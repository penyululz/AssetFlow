# Building from source, and testing

Windows 10 or later. Everything runs from the project folder; nothing is installed system-wide.

The short version, from a fresh clone with the tools below in place:

```powershell
$env:Path = "$PWD\.tools\node;$env:Path"
npm ci
npx tsx scripts/package.ts                      # builds the application and the engine, stages them with their runtimes
cd desktop; npm ci; npx electron-builder --win nsis --x64; cd ..
# the installer is dist\installer\AssetFlow-Setup-<version>.exe
```

## Tools

The project expects portable copies under `.tools/` (git-ignored):

| Folder | What | Version used |
|---|---|---|
| `.tools/node` | Node.js for Windows x64 (zip) | 24.21.0 |
| `.tools/git` | MinGit for Windows x64 | 2.56.0.2 |
| `.tools/pgsql` | PostgreSQL Windows x64 binaries (zip from EDB) | 17.11 |

The original zips are kept in `.tools/downloads`. On a new computer, `scripts/setup-new-machine.ps1` extracts them if the tools are missing, installs the packages and checks everything; see [NEW-MACHINE.md](NEW-MACHINE.md).

Both are bundled into the installer unchanged, so the installed program needs neither on the computer.

Put them on the path for the session:

```powershell
$env:Path = "$PWD\.tools\node;$env:Path"
npm ci
```

A system Node 24 and a PostgreSQL 17 `bin` folder also work: set `LR3_PG_BIN` to the PostgreSQL `bin` folder.

## Run it

```powershell
npm run db:dev     # creates a throwaway PostgreSQL cluster in .devdb and writes .env.local
npm run dev        # http://localhost:3000
```

The development cluster listens on `127.0.0.1` with generated passwords and never touches another PostgreSQL installation.

The project opens directly into a local workspace by default. Development and production start scripts bind to `127.0.0.1`. To exercise the optional legacy staff-account workflow in a source server, explicitly set `AM_REQUIRE_LOGIN=1`; unit/API tests and the existing multi-user browser suites set it themselves. The desktop always uses the local workspace. `scripts/desktop-smoke.mjs` checks the actual packaged no-account UI, including old login/setup links redirecting home.

## Tests

```powershell
npx tsc --noEmit                  # types
npx tsx scripts/check-forms.ts    # every form has a submit button
npx vitest run                    # unit, component and database tests
npx playwright install chromium  # once, for browser tests on a new development machine
npx playwright test               # browser tests (builds and starts the app itself)
```

Database tests copy a fresh database per file from a migrated template (`lr3_tpl_<hash of drizzle/>`, made once). Leftovers from a killed run are cleared before the next run (`tests/global-setup.ts`). On the 8 GB development laptop the unit/API run takes about 7–10 minutes and the browser tests 10–13; `scripts/verify-snapshot.ps1 HEAD` runs everything against a clean copy of a commit so you can keep working meanwhile.

The engine and the desktop program:

```powershell
npx vitest run tests/api/engine.test.ts tests/api/readiness.test.ts   # data folder, passwords, database, backup, restore
npm run build; npm run build:engine; npx tsx scripts/standalone-smoke.ts # the whole program, start to finish, in a throwaway folder
cd desktop; npm ci; $env:AM_DATA_DIR = "$env:TEMP\am-try"; npx electron .   # the real window, against a throwaway folder
```

These use throwaway folders under the temp folder and ports that are free at the time. They never touch `%LOCALAPPDATA%\AssetManagement` unless you leave `AM_DATA_DIR` unset when starting the window.

## Database changes

1. Edit `lib/db/schema.ts`.
2. `npx drizzle-kit generate --name what_changed`.
3. Add by hand, at the end of the generated SQL, what the generator cannot know: `GRANT`s to `labreport_app`, triggers (`lr_touch_row` for versioned tables, `lr_append_only` for ledgers), partial indexes.
4. Never edit a migration that has been released. Add a new one.

## Adding a write

Add a `parse` and a `run` in `lib/server/actions/`, register them in `lib/server/mutations.ts`, and call it from the client with `useForm` or `useSaver`. Take locks in the documented order (tree guard, then item rows by id, then the rest). Write a database test for the refusal cases, not only the success.

## Building the installer

```powershell
npx tsx scripts/package.ts        # builds, then stages everything in dist/stage/app
cd desktop; npm ci; npx electron-builder --win nsis --x64
```

The installer appears in `dist/installer`. `scripts/package.ts` uses Next's standalone production output and separately traces the engine's external imports and the Excel worker. It does not reinstall the entire dependency tree. The compiler, browser-testing tools, development files and local uploads are not shipped. Staging refuses private files (`.env`, databases, keys, dumps) and checks that build/test tools have not reappeared.

The packaged engine runs `server.js`; development builds can still use `next start`. Keep `output: "standalone"` in `next.config.ts` and the runtime-data tracing hint in `lib/server/files.ts`. The latter prevents uploads from being treated as deployment dependencies. `build:engine` writes an esbuild metadata file used to discover the engine's runtime imports.

Before distributing an installer, run `scripts/standalone-smoke.ts` against the staged or unpacked application. It checks first setup, native password hashing, saving, PDF and Excel reports, the workbook reader worker, backup, restore, restart and clean shutdown. Run `node scripts/desktop-smoke.mjs` to check the actual packaged window's first setup, lab/item creation and shutdown against disposable records. Desktop lifecycle regressions are covered by `tests/unit/desktop.test.mjs`.

To check a changed Electron runtime against the current source build before packaging: `$env:AM_DESKTOP_SOURCE = '1'; node scripts/desktop-smoke.mjs`. Clear that variable to test the packaged application again. The source check uses the runtime installed under `desktop/node_modules` and verifies its actual version.

To check a staged or packaged copy: `$env:AM_SMOKE_INSTALL = "$PWD\dist\stage\app"; npx tsx scripts/standalone-smoke.ts` (or `dist\installer\win-unpacked\resources\app`).

The version number is in `package.json` and `desktop/package.json`; keep them the same.

## Conventions

- Plain words in the interface. Say what happened and what to do.
- Unknown is never shown as healthy.
- Nothing is deleted; nothing is overwritten silently.
- A refusal is tested as carefully as a success.
