# Ticketing: what is built

Written 13 October 2026 against `AssetFlow-Ticketing-Plan.md` and `AssetFlow-Offline-Cloud-Plan.md`. It says what exists in this repository now and what does not. Nothing here has been deployed anywhere.

> **14 December 2026: the team workspace was removed** at the owner's request. Linking a computer to a hosted team workspace, pairing computers, the Paired computers and Team workspace screens, ticket sync, cloud mode (`AM_MODE=cloud`) and the email queue no longer exist; migration `0032` drops their tables (`devices`, `device_pairings`, `email_outbox`). Tickets themselves, the requester role and staff accounts are unchanged. The cloud plan is abandoned. The sections below that described those parts were shortened to say so.

## Summary

| Stage of the plans | State |
|---|---|
| Permission changes: requester role, explicit checks | **Built and tested** |
| Ticket backend: tables, actions, read APIs, files, in-app alerts | **Built and tested** |
| Requester and support screens | **Built**, driven end to end in the running app |
| Local ticketing with no account and no network | **Works** in the local workspace |
| Team workspace: cloud mode, email alerts, device pairing, ticket sync, linking from Settings | **Removed** (14 Dec 2026) |

## Tickets

**Data** (`drizzle/0026_tickets.sql`, a new forward migration; no released migration was edited): `tickets`, `ticket_comments`, `ticket_attachments`, `ticket_links`, `ticket_events`, `email_outbox` (dropped again by `0032`), the `requester` role on `users`, and a `ticket_category` reference list seeded with Hardware, Software, Network, Access, Maintenance and Other. Categories are edited under Reference data like any other list. Priority reuses the existing Low, Medium, High and Critical list and defaults to Medium.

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

## Cloud workspace (removed)

Cloud mode, the email queue, device pairing, ticket sync and the Team workspace screen were built and tested between 13 and 15 October 2026, then removed on 14 December 2026 at the owner's request, because no team workspace was ever hosted and none is planned. Their history is in git (for example `lib/server/sync.ts` and `lib/sync/device.ts` before that date). Do not bring them back without the owner asking.

## Verification

- `tests/api/tickets.test.ts`: 21 tests, all passing, on a throwaway database with the new migration applied. They cover the lifecycle, refusals, deduplication, requester isolation in lists, counts, search and by ID, internal notes and files, technician scope and its removal, approver behaviour, the requester account's lack of inventory access, the asset picker, the no-side-effects snapshot, queues, overdue, and append-only enforcement.
- (October 2026, before the team workspace was removed) `npm test` in full, after everything in this document: **45 files, 366 tests, all passing** (the 341 that passed before the redesign, plus 25 in `tests/api/tickets.test.ts` for ticketing, links back from work, email and file storage). This run also covers the tests whose wording changed with the AssetFlow rename.
- `npm run typecheck` and `npm run check:forms` pass.
- A walkthrough in the running application (`test-results/redesign/tickets-walk.mjs`) from an empty list to a confirmed and then reopened ticket, with no console error and no sideways scroll. Pictures are in `docs/screenshots/tickets/`.
- `npm run build` passes. `npm run test:e2e` passes, **106 of 106** on desktop, tablet and phone: the 101 earlier tests, which show the existing screens still work with the redesign, the rename and the permission changes, plus the ticket tests below.
- `tests/e2e/tickets.spec.ts` (new): a requester signs in and is confined to tickets (inventory pages redirect; six API routes and a mutation answer 403), raises a ticket about an asset through the picker; a technician in a second browser triages, assigns, starts, notes, replies and resolves; the requester sees the reply and the resolution but never the note, and confirms. A second test runs axe on the list, the New ticket panel, a ticket and the internal-note form. Both pass on desktop, tablet and phone.
- Not done: dark-theme pictures of the ticket screens, a browser test of the links back from work to tickets (covered by a database test only), sending through a real mail server, and any test with networking disabled at the operating-system level.
