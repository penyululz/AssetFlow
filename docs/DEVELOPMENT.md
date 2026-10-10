# Building from source, and testing

Windows 10 or later. Everything runs from the project folder; nothing is installed system-wide.

The short version, from a fresh clone with the tools below in place:

```powershell
$env:Path = "$PWD\.tools\node;$env:Path"
npm ci
npx tsx scripts/package.ts                      # builds the application and the engine, stages them with their runtimes
cd desktop; npm ci; npx electron-builder --win nsis --x64; cd ..
# the installer is dist\installer\Asset-Management-Setup-<version>.exe
```

## Tools

The project expects portable copies under `.tools/` (git-ignored):

| Folder | What | Version used |
|---|---|---|
| `.tools/node` | Node.js for Windows x64 (zip) | 24 |
| `.tools/pgsql` | PostgreSQL Windows x64 binaries (zip from EDB) | 17 |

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

## Tests

```powershell
npx tsc --noEmit                  # types
npx tsx scripts/check-forms.ts    # every form has a submit button
npx vitest run                    # unit, component and database tests
npx playwright test               # browser tests (builds and starts the app itself)
```

Database tests create a fresh, migrated database per file. The full run takes about half an hour on a modest laptop; `scripts/verify-snapshot.ps1 HEAD` runs everything against a clean copy of a commit so you can keep working meanwhile.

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

The installer appears in `dist/installer`. `scripts/package.ts` refuses to stage anything that looks private (`.env`, databases, keys, dumps).

To check a staged or packaged copy: `$env:AM_SMOKE_INSTALL = "$PWD\dist\stage\app"; npx tsx scripts/standalone-smoke.ts` (or `dist\installer\win-unpacked\resources\app`).

The version number is in `package.json` and `desktop/package.json`; keep them the same.

## Conventions

- Plain words in the interface. Say what happened and what to do.
- Unknown is never shown as healthy.
- Nothing is deleted; nothing is overwritten silently.
- A refusal is tested as carefully as a success.
