# Building from source, and testing

Windows 10 or later, or Ubuntu 24.04 for the [Linux and Docker builds](#linux-and-docker). Everything runs from the project folder; nothing is installed system-wide.

The short version, from a fresh clone with the tools below in place:

```powershell
$env:Path = "$PWD\.tools\node;$env:Path"
npm ci
npx tsx scripts/package.ts                      # builds the application and the engine, stages them with their runtimes
cd desktop; npm ci; npx electron-builder --win nsis --x64; cd ..
# the installer is dist\installer\AssetFlow-Community-Setup-<version>.exe
```

## Tools

The project expects portable copies under `.tools/` (git-ignored):

| Folder | What | Version used |
|---|---|---|
| `.tools/node` | Node.js for Windows x64 (zip) | 26.15.0 (the version in `.node-version`) |
| `.tools/git` | MinGit for Windows x64 | 2.56.0.2 |
| `.tools/pgsql` | PostgreSQL Windows x64 binaries (zip from EDB) | 17.12 |

The original zips are kept in `.tools/downloads`. On a new computer, `scripts/setup-new-machine.ps1` extracts them if the tools are missing, installs the packages and checks everything.

Node.js and the parts of PostgreSQL that AssetFlow uses (`scripts/database-runtime.ts`) go into the installer, so the installed program needs neither on the computer.

Put them on the path for the session:

```powershell
$env:Path = "$PWD\.tools\node;$env:Path"
npm ci
npm --prefix desktop ci      # Electron, which the window's tests need
```

A system Node 24.15 or newer and a PostgreSQL 17 `bin` folder also work: set `LR3_PG_BIN` to the PostgreSQL `bin` folder.

## Run it

```powershell
npm run db:dev     # creates a throwaway PostgreSQL cluster in .devdb and writes .env.local
npm run dev        # http://localhost:3000
```

The development cluster listens on `127.0.0.1` with generated passwords and never touches another PostgreSQL installation.

The project always opens directly into the local workspace; there is no sign-in and no second mode. Development and production start scripts bind to `127.0.0.1`, and any other host name is refused with 403 `BAD_HOST`. Unit, API and browser tests run as the local workspace too. `scripts/desktop-smoke.mjs` checks the actual packaged no-account UI, including that the old sign-in and setup addresses answer 404.

## Tests

| Command | What it runs |
|---|---|
| `npm run test:changed` | Only the tests that your changes touch. Use this while working |
| `npm run test:unit` | Rules and screens, no database. About 20 seconds |
| `npm run test:api` | The database tests. About 2 minutes on a recent computer |
| `npm test` | Both |
| `npm run typecheck` | Types |
| `npm run check:forms` | Every form has a submit button |
| `npm run test:e2e` | Browser tests, each screen size side by side. Run `npx playwright install chromium` and `npm run build` first |
| `npm run verify` | Types, forms, every test, a production build and the browser tests, one after another |

The runner starts a private PostgreSQL in the temp folder, tuned for speed because it is thrown away, and removes it afterwards. Set `LR3_PG_BIN` if PostgreSQL 17 is not in `.tools/pgsql/bin`. Every test file gets its own copy of a migrated database, so files run side by side. The number of workers follows the processors and free memory; `AF_TEST_WORKERS=2` lowers it on a small computer.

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

Before distributing an installer, run `scripts/standalone-smoke.ts` against the staged or unpacked application. It checks the first start without any sign-in, saving, PDF and Excel reports, the workbook reader worker, backup, restore, restart and clean shutdown. Run `node scripts/desktop-smoke.mjs` to check the actual packaged window's first start, site and item creation and shutdown against disposable records. Desktop lifecycle regressions are covered by `tests/unit/desktop.test.mjs`.

To check a changed Electron runtime against the current source build before packaging: `$env:AM_DESKTOP_SOURCE = '1'; node scripts/desktop-smoke.mjs`. Clear that variable to test the packaged application again. The source check uses the runtime installed under `desktop/node_modules` and verifies its actual version.

To check a staged or packaged copy: `$env:AM_SMOKE_INSTALL = "$PWD\dist\stage\app"; npx tsx scripts/standalone-smoke.ts` (or `dist\installer\win-unpacked\resources\app`).

The version number is in `package.json` and `desktop/package.json`; keep them the same.

## Linux and Docker

On Ubuntu 24.04 (x86-64) install `build-essential bison flex perl pkg-config python3 openssl ca-certificates bzip2 xz-utils dpkg-dev zlib1g-dev`. Put the official Node.js archive for Linux x64 and the PostgreSQL source archive in `packaging/inputs`. The build checks their versions and SHA-256 against `packaging/linux/versions.env`.

```sh
bash packaging/local/build.sh --verify-inputs
bash packaging/local/build.sh --package
docker build -f packaging/local/Dockerfile -t assetflow-community:3.5.0 dist/stage/app
```

The Debian package is written to `dist/`.

To use a build the way a person does, on an empty data folder: `node packaging/local/check.mjs assetflow`, or `node packaging/local/check.mjs bash packaging/local/docker-desktop.sh`. The **Linux and Docker** job on GitHub does all of this on clean computers for every version tag, or when somebody starts it under **Actions**. It keeps the files with its run and publishes nothing.

## Conventions

- Plain words in the interface. Say what happened and what to do.
- Unknown is never shown as healthy.
- Records are archived first and deleted only on purpose; nothing is overwritten silently.
- A refusal is tested as carefully as a success.
