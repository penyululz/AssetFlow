# Ticketing and the optional cloud workspace: what is built

Written 13 October 2026 against `AssetFlow-Ticketing-Plan.md` and `AssetFlow-Offline-Cloud-Plan.md`. It says what exists in this repository now and what does not. Nothing here has been deployed anywhere.

## Summary

| Stage of the plans | State |
|---|---|
| Permission changes: requester role, explicit checks | **Built and tested** |
| Ticket backend: tables, actions, read APIs, files, in-app alerts | **Built and tested** |
| Requester and support screens | **Built**, driven end to end in the running app |
| Local ticketing with no account and no network | **Works** in the local workspace |
| Explicit local and cloud modes, failing closed | **Started**: the switch and its guards only |
| Email alerts | **Queue, send, retry and give-up built and tested** behind a transport interface. A file transport is included; an SMTP transport is not |
| File storage for a shared workspace | **Interface built**: the disk is the only implementation |
| Device pairing, offline sync of tickets, linking a computer to a team workspace from Settings | **Built and tested** (tickets only; see "Cloud workspace") |
| Hosted accounts, hosting, switching every screen to the team copy, sync of other records, migration, load tests | **Not built** |

## Tickets

**Data** (`drizzle/0026_tickets.sql`, a new forward migration; no released migration was edited): `tickets`, `ticket_comments`, `ticket_attachments`, `ticket_links`, `ticket_events`, `email_outbox`, the `requester` role on `users`, and a `ticket_category` reference list seeded with Hardware, Software, Network, Access, Maintenance and Other. Categories are edited under Reference data like any other list. Priority reuses the existing Low, Medium, High and Critical list and defaults to Medium.

The conversation, attachments, links and history are append-only: the application's database role has no update or delete right on them and a trigger refuses both. A ticket's version counts changes to the ticket itself; a reply only moves `last_activity_at`, so someone's comment never makes another person's edit look out of date.

**Writes**, all through `POST /api/mutate` with the existing request-ID deduplication:

| Action | Who | Rule |
|---|---|---|
| `ticket.create` | Anyone signed in | Site and asset optional. An asset-linked ticket takes the asset's site. Up to five files. |
| `ticket.update` | Support | Category, priority, due date, site. Needs the version shown. |
| `ticket.assign` | Support | To an administrator or technician. An in-progress ticket cannot be left with nobody. |
| `ticket.transition` | Support | New → Triaged → In progress or Waiting; In progress → Waiting or Resolved; Waiting → In progress. Starting needs an assignee, Waiting a reason, Resolved a summary. |
| `ticket.close` | Requester, or administrator | The requester confirms a Resolved ticket. An administrator closes any ticket with a reason. Nothing closes on a timer. |
| `ticket.reopen` | Requester, or administrator | From Resolved or Closed, with a reason, back to Triaged. History is kept. |
| `ticket.comment` | Anyone who can see the ticket | A reply, or (support only) an internal note. No version; never changes the status. |
| `ticket.link` | Support | An existing issue or work order in a site the person can see. Several work orders may be linked. |

No ticket action writes to an item, an issue, a work order, an assessment or a stock balance. A test snapshots all of them, runs a linked ticket from creation to confirmed closure, and compares.

**Reads**: `GET /api/tickets` (paginated list with filters and queue counts), `GET /api/tickets/:id` (ticket, files, links, history, first 50 comments; `?after=` for more), `GET /api/tickets/options`, `GET /api/tickets/assets` (the narrow asset picker: tag, name and site of up to twenty assets in the person's sites).

**Who sees what**, decided in the queries rather than on the screen:

- Administrator: every ticket.
- Technician: tickets of their assigned sites, tickets assigned to them, and their own.
- Requester and approver: only tickets they raised. An approver keeps every asset permission they had.
- Internal notes, their files and their events are returned to support only. A ticket that is not yours and a ticket that does not exist give the same answer.
- A file on a ticket is as visible as the ticket; a file on an internal note only to support. This is rechecked on every download.

**Requester accounts fail closed.** Every API route refuses a requester unless it is marked as part of ticketing or the person's own messages; every mutation outside a five-action list is refused before it is read; every page other than Tickets and Notifications redirects to Tickets. The earlier "not a technician, therefore sees everything" checks in eleven server modules were replaced by a test that names the roles which see every site.

**In-app alerts** for submission, assignment, requester-visible replies, waiting, resolution, closure and reopening, one per event and person. Needs attention on Home counts overdue, unassigned and assigned tickets for support, and tickets awaiting the requester's confirmation.

**Screens**: Tickets in the sidebar under Workspace (Issues and work orders is unchanged beside it); queues for support (Unassigned, Assigned to me, Open, Waiting, Awaiting confirmation, Overdue, My tickets, All); search and filters; New ticket panel with the asset picker and attachments; the ticket page with a stage strip, the next step, the conversation with Reply to requester and Internal note chosen and drawn apart, details, assignment, linked work and the activity timeline; New ticket and Tickets about this asset on the asset page; a New ticket command in the palette. All built from the existing tokens, controls, table, panel and status treatments in `BRAND_GUIDELINES.md`, in light and dark.

In the local workspace the one operator is both requester and support, and records who a ticket was raised for in "Raised for".

## Differences from the ticketing plan

- **Links back from an issue or work order to its tickets** are on the Issues and work orders screen and the asset's Issues and work tab, beside each reference. They name tickets by reference only, and only tickets the person may open.
- **Creating an issue or work order from a ticket** is a link to the asset's Issues and work tab, where the existing validated forms are, followed by Link existing. There is no create-and-link in one step.
- **Unlinking** is not offered; links are append-only.
- **Attachment content** is checked by signature and size as for assessment evidence (JPEG, PNG, WebP, PDF, 10 MB, five per submission). The upload route's body limit is the existing 21 MB.
- **A requester's reporting sites** are the sites assigned to them on the Users screen, the same assignment a technician has.
- **Technician scope for site-less tickets**: a general ticket is visible to a technician only once it is assigned to them, as the plan says. Until then only administrators see it in a queue.

## Cloud workspace

Built:

- `AM_MODE=cloud` selects cloud mode explicitly; anything else is local. In cloud mode accounts are always required, the automatic local administrator refuses to be created, and the session cookie is `Secure`.
- `email_outbox`: in cloud mode each alert also queues one email per event and person, with the same requester-safe wording and a note that replies are not read. Local mode writes nothing there (tested).

- **Sync, server side, tickets only** (`lib/server/sync.ts`, `/api/sync/bootstrap`, `/api/sync/pull`, `/api/sync/push`), protocol version 1:
  - *bootstrap* pages through everything the person may open and fixes the change cursor before the first page;
  - *pull* returns whole current records of what changed since a cursor. Records the person cannot see are passed over without a word. Access that was taken away is found the other way round: the device says which tickets it holds and is told which to drop;
  - *push* applies changes made offline in order and answers for each one: applied, rejected, conflict or retry. Only `ticket.create` and `ticket.comment` may be pushed; everything else answers that it needs a connection. Each pushed change is an ordinary save with the same checks against what is true now. A request ID already applied returns the first result. A temporary ID given to a ticket created offline is resolved for later replies, in the same push or a later one; a refused creation takes its dependants with it;
  - a *sync generation*, changed after a restore, sends every device back to bootstrap.
  - `tests/api/sync.test.ts`: 9 tests, passing. No device uses these calls yet.

- **Device pairing and the seven-day lease** (`lib/server/devices.ts`, `drizzle/0027_devices.sql`, `/api/devices`, `/api/devices/pair`, `/api/devices/pair/claim`, the Paired computers screen at `/devices`). A device asks for a code (eight characters, ten minutes, once), a signed-in person approves it with `device.approve`, and the device collects its own token. Only a hash of the token is stored. A device signs in with `Authorization: Bearer`; a wrong or revoked token is refused and never falls back to a cookie. Each call moves the lease forward seven days. `device.revoke` (the owner or an administrator) stops a device on its next call and leaves the person's account alone. Not available in a local workspace.
- **The device side of sync** (`lib/sync/device.ts`): an engine with a durable outbox, a review list, the lease check and a copy kept in its own folder (`team-cache.json`), written by rename so an interrupted write leaves the previous copy. Changes made offline are saved before the person is told they are pending. Applied changes leave the outbox; refused ones move to review with the server's reason and are only ever dropped by the person; anything else stays and is sent again. After the lease runs out no new change is taken and pending work is kept. A restore on the server restarts the copy without touching pending work. An HTTP transport using the device token is included.
  - `tests/api/device-sync.test.ts`: 9 tests against a real workspace database with the network replaced by a switch: pairing, a restart while offline, a push whose answer is lost (applied once), review and correction, lease expiry and renewal, a restore, access taken away, a revoked device, and a check that a requester's cache file on disk never contains an internal note.
  - The copy is a JSON file in its own folder, not the second PostgreSQL database the cloud plan describes, and it holds tickets only. It is used by the Team workspace screen (next item). Since commit `40b4cc9` state changes run one at a time and a new state is kept in memory only after it is saved.

- **Linking from Settings** (`lib/server/team.ts`, `/api/team`, the Team workspace screen at `/team`, a card in Settings). The desktop is only ever the connecting side: the person types the team workspace's web address (HTTPS; plain HTTP only to this same computer), gets a code, approves it in a browser signed in to the team workspace, and finishes here. The device key is sealed with Windows data protection for the signed-in Windows account. The screen shows Pending sync, what the workspace refused (send again or discard), when it last synced and until when it may work offline, the team's tickets with their conversations, and lets the person raise a ticket or reply, online or offline within the lease. Unlinking forgets the key and keeps the copy and pending work; pending work is never sent to a different workspace. All requests are made by the program's own server process to the address typed; the window still talks only to this computer, and nothing leaves the computer until a workspace is linked. The Help menu now says so. `tests/api/team-link.test.ts`: 8 tests. A change of the person's role or sites rebuilds the copy (the sync generation includes them), and relinking as a different person is refused while the previous person has unsent work.
  - Needs a team workspace to link to: a copy of AssetFlow run with `AM_MODE=cloud` behind HTTPS. Running one is outside the program.

Not built, and what each needs:

| Item | Needs |
|---|---|
| An SMTP transport for the queued email | `lib/server/email.ts` claims, sends, retries (five attempts) and records; it needs a transport that speaks SMTP, which means adding a mail client dependency, and SES credentials. Until one is configured, messages stay queued and nothing is dropped. `AM_EMAIL_TRANSPORT=file` with `AM_EMAIL_DIR` writes them to a folder instead |
| Supabase Auth, invitations, recovery, MFA | A Supabase project; mapping its identities to `users` |
| Render application and worker, pooler, private Storage | Accounts and billing approval against the RM600 ceiling. File bytes already go through a `FileStore` interface (`lib/server/files.ts`); a private-storage implementation of its three methods is what remains |
| HTTPS sessions behind a proxy, shared rate limiting | Trusted-proxy handling; request-origin and client-address code still assume one computer |
| Offline copy of long conversations | The copy keeps the first page (50 comments) of each ticket's conversation; the Team screen does not follow `conversation.nextCursor` |
| Switching every screen between the local workspace and the team copy | The team copy is shown on its own Team workspace screen (below). Inventory, inspections and the other screens always show the local workspace |
| Sync for assets, inspections and issues | The protocol carries tickets only. Each further kind of record needs its snapshot in bootstrap and pull, and its offline-safe actions in the push list |
| Local-to-team migration | Depends on all of the above |
| 100-user and 100,000-ticket load tests, restore rehearsal | A deployed environment |

The plan's delivery order puts the cloud foundation before the ticket backend. That order was not followed here: local ticketing and the permission changes came first because they need no accounts or hosting, and the cloud foundation cannot be completed without them.

## Verification

- `tests/api/tickets.test.ts`: 21 tests, all passing, on a throwaway database with the new migration applied. They cover the lifecycle, refusals, deduplication, requester isolation in lists, counts, search and by ID, internal notes and files, technician scope and its removal, approver behaviour, the requester account's lack of inventory access, the asset picker, the no-side-effects snapshot, queues, overdue, and append-only enforcement.
- `npm test` in full, after everything in this document: **45 files, 366 tests, all passing** (the 341 that passed before the redesign, plus 25 in `tests/api/tickets.test.ts` for ticketing, links back from work, email and file storage). This run also covers the tests whose wording changed with the AssetFlow rename.
- `npm run typecheck` and `npm run check:forms` pass.
- A walkthrough in the running application (`test-results/redesign/tickets-walk.mjs`) from an empty list to a confirmed and then reopened ticket, with no console error and no sideways scroll. Pictures are in `docs/screenshots/tickets/`.
- `npm run build` passes. `npm run test:e2e` passes, **106 of 106** on desktop, tablet and phone: the 101 earlier tests, which show the existing screens still work with the redesign, the rename and the permission changes, plus the ticket tests below.
- `tests/e2e/tickets.spec.ts` (new): a requester signs in and is confined to tickets (inventory pages redirect; six API routes and a mutation answer 403), raises a ticket about an asset through the picker; a technician in a second browser triages, assigns, starts, notes, replies and resolves; the requester sees the reply and the resolution but never the note, and confirms. A second test runs axe on the list, the New ticket panel, a ticket and the internal-note form. Both pass on desktop, tablet and phone.
- Not done: dark-theme pictures of the ticket screens, a browser test of the links back from work to tickets (covered by a database test only), sending through a real mail server, and any test with networking disabled at the operating-system level.
