# Developing and testing

Windows 10 or later. Everything runs from the project folder; nothing is installed system-wide.

## Tools

The project expects portable copies under `.tools/` (git-ignored):

| Folder | What | Version used |
|---|---|---|
| `.tools/node` | Node.js for Windows x64 (zip) | 24 |
| `.tools/pgsql` | PostgreSQL Windows x64 binaries (zip from EDB) | 17 |
| `.tools/caddy` | `caddy.exe` | 2.11 |
| `.tools/winsw` | `WinSW-x64.exe` | 2.12 |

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

Host runtime:

```powershell
npx vitest run tests/api/hosting.test.ts tests/api/desktop.test.mjs
npm run build; npm run build:host; npx tsx scripts/host-smoke.ts
```

These set up real throwaway hosts in the temp folder (PostgreSQL, Caddy, mDNS). They use fixed ports in the 3200, 8600 and 54400 ranges and UDP 5353. They do not install services or touch the firewall.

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

To check a staged installation before wrapping it: `$env:AM_SMOKE_INSTALL = "$PWD\dist\stage\app"; npx tsx scripts/host-smoke.ts`.

## Conventions

- Plain words in the interface. Say what happened and what to do.
- Unknown is never shown as healthy.
- Nothing is deleted; nothing is overwritten silently.
- A refusal is tested as carefully as a success.
