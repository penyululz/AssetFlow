> **ABANDONED (14 December 2026).** The owner chose to remove the team workspace completely: no hosted workspace, no pairing, no sync, no email queue. This plan is kept for history only. Automatic backups now go to each computer's own Google Drive instead (`docs/GOOGLE-DRIVE.md`).

# AssetFlow: fully functional offline app, with optional cloud sharing

Prepared 12 October 2026. This is an implementation plan, not a record of completed changes.

## 1. Product behaviour

**The existing offline application remains the default and keeps every current feature.** Installing and using AssetFlow locally requires no account, internet connection, hosting or subscription.

Cloud collaboration is an optional addition.

| | Local workspace | Shared team workspace |
|---|---|---|
| Records live in | PostgreSQL on that PC | Central hosted PostgreSQL |
| Account required | No | Invited staff account |
| Internet required | No | For shared transactions and syncing |
| Existing features | All remain available offline | Available according to staff permissions |
| Hosting required | No | One deployment for the organisation |
| Sharing | Existing workbook import/export | Shared records and automatic sync |

Preserve the current local records folder and database. Never convert, upload or replace existing records automatically.

The shared pilot serves **one organisation**, targeting **100 concurrent users and 100,000 assets**, subject to load testing.

## 2. Optional connection and workspace separation

- Add **Connect to a team workspace** in settings. Keep the existing navigation and controls.
- Clearly label the active workspace: **Local — this computer** or **Team — organisation name**.
- Keep local records and the team's offline cache in separate databases/data directories. Changes in one workspace must not silently affect the other.
- Remember the selected workspace. A disconnected team workspace must show its offline status rather than silently opening local records.
- Allow users to return to their full local workspace at any time. Signing out of the team must not remove local records.
- First team connection requires online sign-in and device pairing. Use an expiring pairing code approved in the authenticated browser, then bind the device to that staff member.
- Offer a reviewed, backed-up migration from local records into the team workspace. Preserve IDs, history and files. Do not automatically merge independently maintained stock balances.
- Keep browser access online-only. Windows provides local operation and the team's offline cache.

## 3. Cloud architecture and hosting

Use **Supabase PostgreSQL, Auth and private Storage**, with **Render application hosting and a separate worker**, located in Singapore.

```mermaid
flowchart TD
    Local[Full local workspace] --> LocalDB[(Existing local PostgreSQL)]
    Team[Windows team workspace] -->|HTTPS sync| LB[Render load balancer]
    Browser[Browser users] --> LB
    LB --> Apps[Two AssetFlow application instances]
    Apps --> Pool[Database connection pooler]
    Pool --> DB[(Shared PostgreSQL)]
    Apps --> Storage[Private shared files]
    Worker[Import, export and sync worker] --> Pool
    Worker --> Storage
```

- Use invitation-only email accounts, password recovery and optional MFA. Map identities to existing application users and enforce administrator, technician, approver and site permissions on the server.
- Configure Amazon SES for production invitation/recovery email. Supabase's default mail service is intended for development. [SMTP guidance](https://supabase.com/docs/guides/auth/auth-smtp).
- Keep business access behind AssetFlow's API. No database credentials or privileged service keys go into the desktop installer or browser.
- Introduce explicit local, connected-client and cloud modes. Cloud mode must fail closed when authentication configuration is missing; it must never select the automatic local administrator.
- Replace local-only cookie, network and request-origin assumptions with HTTPS sessions, trusted proxy handling and shared rate limiting.
- Start with two Render `1c-2g` application instances, one `1c-2g` worker and Supabase Pro with Small database compute. The planning base is approximately **US$105/month**, excluding email, backups, domain, tax and usage; verify the converted total against the **RM600 ceiling** before provisioning. [Render compute pricing](https://render.com/articles/production-rails-hosting-guide), [Supabase pricing](https://supabase.com/pricing).
- Use the managed connection pooler, initially limiting each application to ten connections and the worker to five. Run migrations through a separate owner connection.
- Retain the existing database job queue and claim protection; execute heavy imports/exports in the worker, initially one at a time.
- Use indexed, paginated queries and bounded responses. Deploy identical application builds across instances and keep authenticated operational data out of public caches.
- Use Render's built-in load balancer and manual scaling initially. Extra application instances distribute request processing; database bottlenecks still require query tuning or more database capacity. [Render scaling](https://render.com/docs/scaling), [database pooling](https://supabase.com/docs/guides/database/connecting-to-postgres).

## 4. Team offline sync and recovery

These restrictions apply **only to the connected team workspace**. Local mode retains all existing offline operations.

- Allow team asset registration, descriptive edits, inspection findings and issue reports offline.
- Require connectivity for team quantity changes, stock movements, handouts/returns, transfers, workflow transitions, report submission and approval. Keep controls visible with an explanation.
- Authorise seven days of offline work after successful connection. Preserve pending work after expiry and require reconnection before further team changes.
- Cache authorised sites and reference data; fetch attachments on demand. Protect device credentials with Windows secure storage.
- Store offline edits in a durable outbox and show **Pending sync**, last successful sync and conflicts.
- Add versioned bootstrap, pull and push sync APIs with resumable cursors, bounded batches and per-operation acknowledgements.
- Reuse mutation request IDs, expected versions and server validation. Resolve temporary IDs and dependent attachments before replaying related changes.
- Keep server snapshots separate from pending edits. Publish versioned changes and deletion/access-removal markers through a transactional outbox after commit, using one ordered publisher.
- Preserve both versions of conflicting edits and require authorised review. Never silently overwrite another person's work.
- Recheck permissions on reconnect. Retain rejected changes for review; expired cursors trigger a fresh cache download without deleting pending work.
- Use daily database backups plus nightly independent database exports and uploaded-file backups to private S3 storage, retaining 30 daily copies. Target recovery within eight hours with up to 24 hours of data loss. Database backups alone do not cover stored files. [Backup limitations](https://supabase.com/docs/guides/platform/backups).
- After restoration, change the server sync generation so devices refresh safely.

## 5. Delivery and acceptance

Deliver in stages: **preserve and verify local mode → optional shared online workspace → Windows pairing/cache → offline sync → pilot release**.

Required checks:

- Install and run the full local application with networking disabled: no login, cloud dependency or unavailable existing feature.
- Connect, switch workspaces and sign out without altering local records.
- Verify invitations, recovery, roles, site restrictions and device revocation.
- Verify conflicts, duplicate retries, interrupted uploads, restarts, expired permissions and cursor refresh without losing pending work.
- Verify concurrent shared stock operations cannot over-allocate inventory.
- Recheck imports, exports, inspections, reporting, backups and restoration.
- Load-test 100 concurrent users for 30 minutes against 100,000 assets and substantial history, including two queued maximum-size imports. Target normal list reads below one second and ordinary writes below two seconds at the 95th percentile.
- Rehearse migration and complete database/file restoration before a small staff pilot.

**Default:** every existing installation remains a complete offline application. Cloud hosting is purchased and configured only when the organisation chooses shared internet access.
