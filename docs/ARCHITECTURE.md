# Architecture and technology

## Shape

```
Devices on the LAN ── HTTPS :8443 ──┐
Launcher on the host ─ HTTPS :8444 ─┤   (8444 is bound to 127.0.0.1)
                                    ▼
                         Caddy (child of the Gateway service)
                                    │ HTTP 127.0.0.1:3100
                                    ▼
                         Next.js application (App service)
                                    │ 127.0.0.1:54329
                                    ▼
                         PostgreSQL 17 (Database service)
```

Only Caddy listens on the network. The gateway process that owns it also watches the computer's addresses and advertises `_assetmgmt._tcp` over mDNS.

## Repository layout

| Path | What it is |
|---|---|
| `app/` | Next.js routes: pages and `app/api/*` |
| `components/` | React screens and shared UI |
| `lib/domain/` | Pure rules (weeks, tags, availability) |
| `lib/server/` | Reads, the mutation registry, jobs, files, reports, exports |
| `lib/server/actions/` | One module per group of writes |
| `lib/client/` | API client, in-memory drafts, save hooks |
| `lib/db/` | Drizzle schema and reference-data seed |
| `drizzle/` | SQL migrations, applied in order, never edited once released |
| `hosting/` | The host runtime: set-up, permissions, credentials, proxy, discovery, services, backup, CLI |
| `desktop/` | The Electron launcher and connection tool, and the installer definition |
| `scripts/` | Development database, verification, packaging, smoke test |
| `tests/unit`, `tests/api`, `tests/e2e` | Vitest unit and database tests; Playwright browser tests |
| `docs/` | Guides |

## Application

- **One write endpoint.** Every change is `POST /api/mutate { action, requestId, payload }`. `lib/server/mutations.ts` maps the action to a `parse` and a `run`. The request row, the change, its audit event and the stored result commit in one transaction, so a retry of the same `requestId` returns the stored result and never applies twice.
- **Two database roles.** Migrations run as the owner. The application connects as `labreport_app`, which has no rights to change the schema, and only the table rights each migration grants.
- **Optimistic concurrency.** Rows carry a `version` maintained by a trigger; writes send the version they saw.
- **History.** `item_state_history` is kept by a trigger, so a report for a past date uses the lab and quantity an item had then. Audit events and several ledgers are append-only, enforced by triggers.
- **Reports** are built inside a repeatable-read snapshot. A weekly report carries a token over everything it shows; submitting sends the token back, so what is stored is what was previewed.
- **Client saves.** Drafts and request identities live in a store outside React components (`lib/client/save.tsx`), so a form closed and reopened mid-save sees the same save. An unknown outcome is retried with the exact same request.
- **Background jobs** are rows (`lib/server/jobs.ts`). A worker in the application process claims one with a per-claim token, records progress and resumable state, re-checks the requesting account before each step, and stops between steps when asked.
- **Files** are stored by SHA-256 outside the web root and served only through a route that checks access. The type is taken from the bytes.
- **Workbooks** are untrusted: the archive is inspected strictly and every entry unpacked against a limit before a spreadsheet library opens it, in a worker thread with limits.

## Host runtime

See [SECURITY.md](SECURITY.md) for who can read what. In short: `hosting/cli.ts install` sets and verifies folder permissions, then creates DPAPI-protected credentials, a database cluster, and the service definitions; `hosting/discovery.ts` is the gateway.

## Technology

| Layer | Choice |
|---|---|
| Language | TypeScript (strict) |
| Web | Next.js 16 App Router, React 19 |
| Database | PostgreSQL 17, Drizzle ORM with SQL templates |
| Validation | Zod and hand-written parsers |
| Passwords | Argon2 (`@node-rs/argon2`) |
| Export | ExcelJS, PDFKit |
| HTTPS | Caddy 2 with its internal certificate authority |
| Services | WinSW |
| Discovery | `@homebridge/ciao` to advertise; a small built-in mDNS reader to browse |
| Desktop | Electron, electron-builder (NSIS) |
| Tests | Vitest, Testing Library, Playwright, axe |
