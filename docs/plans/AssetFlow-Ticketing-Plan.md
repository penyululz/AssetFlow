# AssetFlow ticketing: asset incidents and general support requests

Prepared 13 October 2026. This is an implementation plan, not a record of completed changes.

## 1. Summary and release boundaries

Add ticketing for **asset problems and general helpdesk requests**. Invited staff submit and follow their own tickets; technicians handle authorised queues; administrators manage the service.

Deliver local and cloud ticketing together, using the [agreed optional-cloud plan](AssetFlow-Offline-Cloud-Plan.md) as the shared-workspace foundation. That plan is saved alongside this file in Downloads.

- **Local:** ticketing works fully offline without an account or hosting. The local operator can perform requester and support actions, recording a contact name when acting for someone else.
- **Cloud:** invited staff use Windows or a browser, with individual permissions, shared tickets and email alerts.
- Preserve existing Issues and Work Orders screens, records and controls. Tickets add a communication and triage layer; they do not replace maintenance records.
- First release includes conversations, attachments, assignment, priority, due dates and history. Public submission, incoming-email processing, formal SLAs and automatic escalation are excluded.

## 2. Ticket fields, workflow and integration

Each ticket has a UUID, readable reference such as `TKT-000123`, subject, description, requester, category, priority, status, assignee, optional site/asset, optional due date and audit history.

Use the existing **Low, Medium, High and Critical** priority choices, defaulting to Medium. Seed editable categories: Hardware, Software, Network, Access, Maintenance and Other.

Asset selection is optional: requests must work when no assets or sites have been registered. An asset-linked ticket derives its site from that asset.

| Status | Meaning and next step |
|---|---|
| New | Submitted; support reviews it |
| Triaged | Categorised and prioritised; ready for assignment/work |
| In progress | An assigned technician is handling it |
| Waiting | Work is paused; support supplies a requester-visible reason |
| Resolved | Support supplies a resolution summary; requester reviews it |
| Closed | Requester confirms resolution |

- Normal transitions: New → Triaged; Triaged → In progress or Waiting; In progress → Waiting or Resolved; Waiting → In progress.
- Starting work requires an assignee. Resolving requires a summary.
- The requester closes a Resolved ticket or reopens a Resolved/Closed ticket with a reason. Reopening returns it to Triaged and preserves earlier history.
- Administrators may close any ticket with an audited reason, including duplicate or withdrawn requests. Do not automatically close tickets after a timer.
- Comments do not silently change ticket status.
- Support can explicitly link an existing asset issue/work order or create one through its existing validated workflow. Allow multiple linked work orders.
- **Ticket resolution must not change asset condition, resolve affected quantities, complete work orders or alter stock automatically.** Show linked work progress separately.

## 3. Interface and permissions

Follow AssetFlow's existing brand guidelines, light/dark themes and desktop layout.

- Add **Tickets** to navigation without removing Issues and Work Orders.
- Requesters receive **My tickets** and **New ticket**. Support receives accessible queues: Unassigned, Assigned to me, Open, Waiting, Awaiting confirmation and Overdue.
- Provide paginated search/filtering by reference, subject, status, category, priority, assignee, site and due date.
- Ticket details show the conversation, status, assignment, linked asset/work, attachments and a chronological activity timeline.
- Clearly separate **Reply to requester** from **Internal note**. Internal notes and their attachments are visible only to authorised support staff.
- Add ticket entry points to asset details and links back from associated issues/work orders.
- An empty ticket list explains how to submit the first request; filtered empty results offer Clear filters.

Introduce a **requester** role for staff who need support access without inventory privileges.

- Requesters see only their own tickets and requester-visible content.
- Technicians handle tickets for their assigned sites and general tickets explicitly assigned to them.
- Administrators handle all tickets. Approvers retain their existing asset permissions and use ticketing as requesters unless given a support role.
- Provide a narrowly scoped asset/site picker for permitted reporting sites; do not grant requesters general inventory access.
- Audit existing role checks: some currently treat every non-technician as having broad visibility. Replace fall-through behaviour with explicit permission checks.
- Apply permissions to APIs, search, counts, files, notifications and sync—not only navigation.

## 4. Backend, notifications and offline behaviour

Keep PostgreSQL and the existing mutation framework.

- Add forward migrations for tickets, comments, attachment links, issue/work-order links and append-only ticket events. Extend role constraints and reference data without changing released migrations.
- Add paginated ticket list/detail/conversation APIs. Add mutation actions for creation, metadata changes, assignment, transitions, comments and work linking through the existing `/api/mutate` endpoint.
- Use expected versions for editable ticket state and existing request-ID deduplication. Comments append independently, with current access rechecked.
- Index references and queue/filter access paths. Bound conversation responses rather than loading an entire history at once.
- Accept JPEG, PNG, WebP and PDF attachments: maximum 10 MB per file and five files per submission/reply. Validate content and enforce ticket/comment visibility when downloading.
- Store files locally in Local mode and privately in cloud storage in Team mode.
- Keep ticket history separate from asset history while linking both by stable IDs.

**Notifications**

- Provide in-app alerts for submission, assignment, requester-visible replies, resolution, closure and reopening.
- Send cloud email alerts through the approved SMTP service. Email directs users back into AssetFlow; email replies do not create comments.
- Queue notifications after the associated transaction commits, deduplicate jobs by event/recipient, and retain delivery/retry status.
- Internal notes never appear in requester emails. Local mode does not require or attempt cloud email delivery.

**Team offline sync**

- Allow ticket creation and appended replies/notes within the existing seven-day offline lease and cached permissions.
- Require connectivity for shared assignment, priority/due-date changes, status transitions and work-order linking. Local mode supports all these actions offline.
- Show pending submissions distinctly. Allocate canonical team ticket numbers after server acceptance and resolve temporary IDs before replaying dependent comments/files.
- Preserve pending work through restarts and rejected sync operations. Recheck access on reconnect.
- Filter sync payloads by comment visibility; requester caches must never contain internal notes or attachments.
- Keep local and team ticket datasets separate. Controlled migration preserves original references as history and deduplicates by source workspace and UUID.

## 5. Tests and acceptance

Deliver in order: **cloud foundation and permission changes → ticket backend → requester/support UI → notifications and sync → integrated release**.

Required verification:

- Full ticket lifecycle works locally with networking disabled and no account.
- Staff submit general tickets with no registered assets and asset-linked tickets with valid permissions.
- Requesters cannot access another person's ticket, internal note, attachment or unrelated inventory API.
- Technician site scope and assignment rules are enforced; existing approver permissions remain intact.
- Requester confirmation, administrator closure and reopening preserve complete history.
- Ticket changes never silently alter stock, asset condition, issues or work orders.
- Concurrent updates produce clear conflicts; repeated submissions/comments do not duplicate records.
- Attachment access remains correct after assignment, permission changes and reconnect.
- Notification retries do not duplicate queued jobs or expose private content.
- Offline creation, dependent replies/files, restarts, expiry and revoked access preserve recoverable pending work.
- Queue/search/detail endpoints remain paginated and meet the cloud plan's latency targets under 100 concurrent users, including a fixture of 100,000 tickets with substantial conversation history.
- Existing asset workflows, import/export, backups and account-free local operation pass regression checks.

**Default:** ticketing extends the useful offline application. Shared staff collaboration and email alerts become available only when the organisation connects its optional cloud workspace.
