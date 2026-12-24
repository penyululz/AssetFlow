# Changelog

Patch notes for AssetFlow, newest first. Each version says what was **added**, **changed**, **removed** and **fixed**, in plain words. Dates are when the work was done.

The project started as "LabReport v3", was renamed "Asset Management", and became **AssetFlow** in version 3.1.0. That is why the first version is 3.0, not 1.0.

| Version | Date | In one line |
|---|---|---|
| [3.5.0](#350--24-december-2026) | 24 Dec 2026 | Import the equipment list you already have, download it again, and lending in fewer steps |
| [3.4.0](#340--23-december-2026) | 23 Dec 2026 | Linux and Docker, asset profiles, QR labels and audits, backup history, valuation, reports for any kind of asset, quicker and smaller |
| [3.3.0](#330--15-december-2026) | 15 Dec 2026 | Accounts and tickets removed: one operator, no sign-in, no "someone else must approve" rules |
| [3.2.0](#320--14-december-2026) | 14 Dec 2026 | Automatic and Google Drive backups, a settable time zone, delete for archived things, a simpler menu, faster inventory; the team workspace removed |
| [3.1.1](#311--15-to-23-october-2026) | 15–23 Oct 2026 | Weekly carry-over, tags by product type, work status from the weekly report, a fuller weekly Excel |
| [3.1.0](#310--14-october-2026) | 14 Oct 2026 | The first AssetFlow release: new name, logo and design, and ticketing |
| [3.0](#30--8-to-10-october-2026) | 8–10 Oct 2026 | The first versions: inventory, weekly inspections, reports, and the move to one program on one computer |

---

## 3.5.0 — 24 December 2026

### Added
- **Import the list you already have.** An Excel or .csv list in its own layout can be imported as it is. AssetFlow suggests what each column is, shows what will be recorded and what will be left out before anything is saved, and can add the site, its rooms and the people in charge on the way.
- **Undo an import.** Deletes the records an import of a list added, except those changed or used since.
- **Download the asset list** as Excel or CSV, with the filters you have chosen. The file can be imported into another copy of AssetFlow.
- **Change a loan's return date** without returning it and lending it again. What the date was stays on the loan.
- **Search the loans** by borrower, asset, tag, purpose or CO number, also from the search box at the top.
- **Lend several assets to one person, and take several loans back, in one step.** Either all of them are recorded or none is.
- **Names are offered when you hand something out**, so the same person is written the same way each time.
- **Two filters**: loans past their return date, and assets with units not working or whose number of units changed.

### Changed
- "Import a workbook" is now **Import a list or workbook**. AssetFlow's own workbook is recognised and imported as before.

### Fixed
- **Choose something to lend** showed nothing until assets had been checked, though they could be lent. It now lists exactly what can go out, and choosing an asset opens its hand-out form.
- In Assets, typing a new search right after another one could put the earlier words back in the box. What you type now stays, and choosing a filter applies what stands in the box.
- A list that could not be loaded said it might not have been saved. It now says that it could not be loaded and that nothing was changed.
- AssetFlow's own workbook can be imported before there is a site. Its sites can be added from the import.
- On Home, the lines under what needs attention for units not working, changed numbers and late loans open only what they count, not the whole list.
- **Open the import** in Background work opens a finished import instead of saying it was not a workbook.
- Notes written on several lines are shown on several lines.

---

## 3.4.0 — 23 December 2026

### Added
- **Linux and Docker.** A Debian package and a container run the same single-computer workspace on Linux.
- **Backup history and schedule.** Choose the time and days, see every copy and whether it was checked, try a failed copy again, and test a backup separately before putting it back.
- **Valuation and replacement budgets**, **warranties**, a **supplier list** and **deliveries in parts**.
- **People in charge, photos and documents, QR labels and room-by-room audits.** These and the new current condition are described [in detail](#in-detail-condition-asset-profile-labels-and-audits) below.
- **An asset's full history** in one place.
- **A backup before every upgrade.** Before an upgrade changes the database, a workspace with records is backed up first and the backup checked. A database made by a newer AssetFlow is refused, untouched.
- **A clean start after reinstalling.** Uninstalling puts your records away instead of leaving them in place. A new installation finds them, or a backup in Documents, and asks whether to use them or start empty.

### Changed
- **For any kind of asset.** "Site" replaces "lab" everywhere, and computer details appear only where computers are recorded. A new workspace is called "My workspace". Existing names stay.
- **New Excel and PDF reports**: a title band, key figures and clearer tables. Workbooks made by 3.3 and earlier still import.
- **Quicker and smaller.** The program takes less room on disk, uses less memory on computers with 8 GB or less, and starts sooner.
- **Smoother.** Panels, dialogs, messages and page changes move gently, and stay still if your system asks for reduced motion.
- **Clearer icons.** Each icon now matches what its button does.
- **Simpler screens.** Home shows each subject once. Assets starts with a search box and a few choices; the other filters are behind **Filters**. An asset's page lists what is known and names what is still missing in one line. Buttons in the list are words instead of small icons.
- **All tools** moved to the menu and says in a line what each screen is for.
- **Plainer words.** "Add asset" instead of "Add item"; an asset's tabs are now Condition, Issues and repairs, and Loans; "Lost or damaged" instead of "It cannot be returned normally".
- Menus and headings use the same words: Assets, Loans, Purchases, Maintenance. Search still finds the old names.
- PostgreSQL 17.12 and Electron 45.8.2, with their latest security fixes.
- **Inspections wait for you.** Nothing is chosen in advance, **Same as last time** fills in the last result when you ask, and checklist answers are kept only when you press **Save answers**.
- **A checklist can be retired**, also when it is the only one. Past inspections keep it.
- **Handing out equipment that was never checked** says so on every path, and a finished handout says what to do next.
- **Add supply** starts on a supply, and adding several assets shows the tags they will get before you save.
- **Installer stages.** The installer names each stage and says when the bar may pause.

### Fixed
- **Back up now** follows the backup to its end and says if it failed. It used to say "requested" and stop there.
- **Test or restore a backup** works with a backup made by an older version.
- An asset kept in a room no longer says "No location" in the list.
- The purchase list shows a decision, order or delivery without reloading.
- A short network gap no longer closes an open confirmation or clears a form.
- **Save & add another** no longer shows a leftover "Already used by" hint on the empty form.
- Buttons stay busy after a save until the page shows the new state.
- A list that cannot be loaded says so and offers another try. It no longer looks empty.
- Dates use one style, such as 21 Dec 2026.
- Requests that another website makes in the background are refused, for reads as well as writes.

### Security
- Updated the app, desktop window, Excel libraries and the Node runtime used for packaging.
- Limited desktop pages and password replies to the expected windows. Google consent still opens in the system browser.
- The folders holding the database passwords and settings are now limited to this Windows account, SYSTEM and Administrators.
- Fixed a restore error on newer Node versions while keeping the check that prevents overwriting existing files.
- Patched the archive library used by the desktop packager (tar 8.0.5), which cleared the last high-severity audit finding.
- Packaging now checks Node, npm and the versions of the packages copied into the app. The security check collects fresh npm audits itself when online.

### In detail: condition, asset profile, labels and audits

An item's condition is now worked out in one place, and hand-outs and the weekly check follow it.

The item page is now the asset's profile: who is in charge of it, its brand and its institution's asset number, and its photos and documents.

Every item can carry a printed QR label, scanning a label opens the item, and a site can be audited room by room.

#### Added
- **One current condition.** The newer of the item's latest weekly check and its latest assessment is its condition. The item page shows it in a "Current condition" line, with the counts by band and which record it came from and when. A weekly result written for a different number of units is not used for availability or hand-outs (it still lists an item on Maintenance). A week where nothing was touched, and a week that records the item only as On loan and not tested, are not used at all.
- **Checkout limits.** A hand-out is refused when the units asked for are known not to work, and a unit that works only partly needs a reason, which is kept with the hand-out and shown on it. When the units asked for include ones whose condition nobody established, the form says so.
- **On loan pre-filled.** In the weekly check, units that are checked out start as an On loan group, also when the check starts from last time's result. A result that disagrees with the checkouts shows a warning; it can still be saved.
- **Confirm unchanged is refused** for a result that an assessment is newer than, or whose On loan units are no longer the number checked out. The row says why.
- **People in charge.** A new page, People in charge (under All tools), lists the people who look after assets, with their position, department, phone, email and a note. Search it, add and edit people, tick "Show inactive people", and make a person inactive or active again. A person who is inactive, in charge of nothing and named in no item's history can be deleted. Adding a name that an active person already has shows a warning; it never stops the save. Each person links to their items in Assets.
- **One person in charge per item.** Set from the item page, the Add item, Edit item and Add multiple forms, or for many ticked items at once with **Set person in charge** in Assets. Supplies, archived items and items in transit are left out of the bulk action; if one item is out of date, nothing is changed. Every change is kept in the item's history ("Person in charge changed from A to B.").
- **Brand and asset number.** Brand is a new field beside Model. Asset number is the number your institution gave the asset. It must be different for every item that is not archived, in every site, however it is spaced or capitalised ("HQ-ICT 001" and "hq-ict001" are the same). Restoring an archived item whose number another item now holds restores it with the number cleared, and says so.
- **Photos and documents.** A Photos and documents tab on every item, supplies included: a main photo (shown in the item's header), a serial number photo, other identification photos, and documents (invoice, receipt, manual, warranty certificate, service document, other). Photos are JPEG, PNG or WebP up to 10 MB; documents may also be PDF up to 20 MB. A photo can be made the main photo. Removing one needs a reason and only hides it ("Show removed" lists it); the file is kept. Retired and disposed items take documents only, and archived items cannot be changed. A file already attached to an item has to be uploaded again to attach it again.
- **Assets list.** A Person in charge filter (including "No one in charge"), search over brand, asset number and person, and optional Person in charge, Asset number and Brand columns, hidden until ticked. The item page also shows "In service since" when it was recorded.
- **Import and export.** The workbook gains Asset number and Person in charge columns. A person's name is matched ignoring case and spaces; a name nobody has is added when the import runs, and the preview and the result list the people added. A row is left out, and said, when its number is used by another item or by an earlier row of the workbook, or when its person is inactive. Older workbooks without the columns still import. The report's Asset details sheet gains Brand, Model, Asset number and Person in charge; the Asset_Register tab keeps "Brand / model" so it can be imported again.
- **QR labels.** Print a label from the item page (**Print label**), for every item in a place (**Print labels for items here** on Places, which includes the items in places inside it), or for the items ticked in Assets (**Print labels**). Labels are A4 sheets of 24 (3 across, 8 down, 63.5 x 33.9 mm), with the QR code, tag, name, site and place. Choose the start position (1 to 24) to print on a partly used sheet, and up to 500 labels in one run. Archived items are not labelled and are listed as left out. The PDF is made when you press the button and is not stored. The code holds the item's tag exactly as stored (62 bytes at most; a longer tag gets "Text is too long for a QR label (62 bytes at most).").
- **Scan box.** Assets has a **Scan or type a tag** box that a handheld scanner can type into. A current tag, a former tag (the item page says "<scanned> is a former tag of <current tag>.") or an asset number opens the item; otherwise it says "No item has the tag or asset number <text>.".
- **Audits.** A new Asset audits page (under All tools) checks a site room by room. Each top-level place of the site is a room, and cabinets and shelves inside it count as part of it. Start an audit, open a room, scan or tick what is there, count groups, mark the room done, and finish. One audit can be open per site. Each result is Found, Found (moved), In the wrong place (with **Move it here**), From another site, Unexpected or Already recorded. A finished audit has a dated, printable summary room by room, with a ref like AU-00001; each item in it links to the item's page.
- **Last verified.** Finishing an audit sets Last verified (a date, in the app's time zone) on the items found, moved or found in the wrong place at the audit's own site, and on parts fitted in them. The item page shows "Last verified: <date> (<ref>)" or "Never verified", and its history says "Verified in audit <ref>." Home shows one "Finished audit AU-nnnnn." line, linked to the audit, not one per item. Assets has an optional **Last verified** column (hidden until ticked) and a **Not verified since** filter: 3, 6 or 12 months (which includes items never verified) or Never verified.

#### Changed
- Availability on Assets and the item page, the Maintenance page and the "not working" line on Home all follow the same current condition. Units that are checked out count as accounted for, so lending part of a working group leaves it Available.
- The current-condition lookup reads only the one weekly check that decides, and each page of Assets looks it up for its own rows only, so the list stays quick as weeks of history build up and Maintenance is quicker.
- The upgrade (migration `0035`) adds `checkouts.condition_reason` and `observations.pool_revision`.
- The item page groups its details under Identity, Where and who, Purchase, Specs and custom, and Notes.
- The field called "Brand / model" in the app is now called **Model**. Existing values are not changed, and the workbook column keeps the name "Brand / model".
- The upgrade (migration `0036`) adds the `people` and `item_attachments` tables, `items.brand`, `items.asset_number` and `items.person_id`, a unique index on the asset number, a unique index allowing one current main photo and one current serial photo per item, and search indexes for brand and asset number. Deleting an archived item also removes its attachment links, and never the files.
- **Audits keep the record.** A finished audit's rooms are fixed when it is finished or cancelled. In the results, a group counted short shows "Missing n of q" on its one line, a group counted 0 is Missing, found items that are not active count as "Found but not active", and a cancelled audit shows no Missing. A place named in an audit cannot be deleted; it can stay archived. An audit never changes an item's status.
- The upgrade (migration `0037`) adds the `audits`, `audit_places` and `audit_lines` tables and `items.last_verified_at` and `items.last_verified_audit_id`, and replaces the delete functions for items, sites and places.

---

## 3.3.0 — 15 December 2026

AssetFlow is one program on one computer used by one operator, so what was left of a multi-person design is gone. The app behaves the way the desktop already did; the visible change is mostly fewer controls.

### Removed
- **Tickets.** The Tickets page, "New ticket" and "Tickets about this asset", ticket counts under Needs attention, and the Tickets choice under Settings → Parts of the app shown in the menu. **Existing tickets are deleted** by the upgrade, with their comments, history, attachments and links, and so is the ticket category list. The issues and work orders that were raised from a ticket stay. Copies made before the upgrade (daily backups, Drive backups) still hold the tickets; nothing in the upgraded program reads them. Problems are recorded directly as issues and work orders.
- **Sign-in and staff accounts.** The sign-in, first-setup and change-password pages, the Users page, "Sign out", the "Your session has ended" dialog, passwords, sessions and roles (administrator, technician, approver, requester), site assignments, and the Technicians field on Sites. Everything is done as the built-in "Local workspace". The old addresses now answer "not found".
- **Choosing a staff member.** "A staff member" as a hand-out recipient or licence-seat holder, and the owner pickers on work orders and purchase orders. A person is named in words. Records that already name a staff member still show the name.
- The `@node-rs/argon2` package, which only hashed passwords.

### Changed
- **You may decide your own requests.** A purchase request you made, and a weekly report you submitted, can be approved or reviewed by you. The steps themselves are unchanged: a week is submitted and then approved; a purchase is requested, approved, ordered and received.
- **New hand-outs do not wait for confirmation.** The "Ask them to confirm" choice is gone. A hand-out that was already waiting for a staff member's confirmation can still be confirmed on the Checkouts page (the buttons now read "Confirm handover" and "They do not have it, or it is wrong") or returned in full.
- **Writing off a loss is always offered** on a transfer, and every active site is open to the operator.
- **Workbook import** no longer matches the Owner column to a person; the owner's name is kept in the work order's description.
- The upgrade (migration `0034`) drops the ticket, session, sign-in-attempt and site-assignment tables and the sign-in columns of the users table. Former staff accounts stay, as names only, so the records they made still show who made them. The audit trail keeps its old "ticket" entries.
- The program's start-up check asks `/api/ready`, and every page and request still passes the host check (only `localhost`, `127.0.0.1` and `[::1]`) before the database is read.
- Wording: places that said "an administrator" or "the site" now speak to the one operator.


---

## 3.2.0 — 14 December 2026

### Added
- **Automatic backups.** Once a day, while AssetFlow is open, a backup is made by itself in `Documents\Asset Management backups\Automatic`. The newest 14 are kept; backups you make yourself are never removed.
- **Google Drive backups.** Under Settings → Google Drive backups, each computer signs in with its own Google account (Gmail or work), and a copy of each day's backup goes to that account's Drive, in the folder "AssetFlow backups" (newest 14 kept).
  - The copies are **locked with a backup password**; without it nobody can open them, Google included.
  - AssetFlow can only see the files it puts in the Drive, nothing else.
  - **Back up now** button, and the last backup and upload times shown in Settings.
  - **File → Unlock a Drive backup…** opens a downloaded copy so it can be put back.
  - Guide: [docs/GOOGLE-DRIVE.md](docs/GOOGLE-DRIVE.md).
- **Time zone can be set** under Settings → Time zone for dates and reporting weeks (it used to be fixed to Malaysia time).
- **Delete for archived things.** An administrator can delete an archived item, site, place, licence, custom field or reference value, after a confirmation that lists what goes with it. Anything still in use is refused, and history and the audit trail are kept.
- **Place on Add item, Edit item and Add multiple**, including "Anywhere in the site" for things with no fixed place. Required fields are checked before saving.
- **Needs maintenance page**, listing everything that needs attention in one place.
- **Hide parts of the app** you do not use (Tickets, Transfers, Checkouts, Procurement, Licences) under Settings. Their records are kept.
- A speed-measuring script for large inventories (`scripts/bench-inventory.ts`).

### Changed
- **The menu reads as numbered steps of the work:** 1 Set up where things are, 2 Add your items, 3 Keep them working, 4 Move and lend, 5 Records. Configuration is folded away for administrators.
- **Faster inventory.** Paging and sorting are up to six times quicker (first page with 20,000 items: 0.33 s → 0.05 s). Searches of three or more letters use a search index.
- **Shorter wording** on buttons and messages throughout, for example "Create work order" instead of "Create a work order from these findings".
- IP address, AnyDesk ID and specifications are asked only for IT equipment.
- Background work is no longer in the menu; it opens from the links that need it.
- The Help menu now says "Works offline. Only a linked Google Drive receives backups."

### Removed
- **The team workspace, completely**, at the owner's request: linking a computer to a hosted workspace, pairing computers, the **Team workspace** and **Paired computers** screens, ticket sync, the hidden "cloud" mode and its email queue. Their database tables are dropped. Tickets themselves stay.
- Leftover files from the old network-hosting design, and unused code.

### Fixed
- The wrench icon, which was drawn broken.
- Names cut off on the tablet's narrow menu.
- A test that assumed today was in October 2026.

---

## 3.1.1 — 15 to 23 October 2026

### Added
- **Weekly carry-over.** An item nobody checked that week keeps its last result when the week is submitted, clearly marked "carried over, not re-checked".
- **Asset tags follow the product type**, for example `L1-PC-001` for a desktop computer and `L1-LP-001` for a laptop. Tags already given never change.
- **Change a work order's status from the weekly report** (step 2), without leaving it.
- **Fuller weekly Excel report:** asset details and custom fields, every issue and work order open during the week with its history, and work-order progress.
- A move kit for taking the project to a new computer.

### Changed
- Workbook import gives each item the right product type, so desktops get PC tags.
- Security and reliability repairs from a project audit; Electron 44.

### Fixed
- A flaky accessibility test on the tickets screen.

---

## 3.1.0 — 14 October 2026

### Added
- **The AssetFlow name, logo and design:** a new interface in light and dark, with the Mona Sans typeface bundled (nothing loaded from the internet).
- **Ticketing:** support requests with a requester role, queues, replies and internal notes, attachments, and links to issues and work orders.
- The first parts of an optional team workspace (removed again in 3.2.0).

### Changed
- One find field in place of the old lookup, Add item on every screen, Home led by this week's work.

---

## 3.0 — 8 to 10 October 2026

The first versions, called "LabReport v3" and then "Asset Management".

### Added
- **Inventory** of equipment, tools and supplies per lab, with asset IDs, serial numbers, product types, custom fields, places, and parts fitted inside other equipment.
- **Weekly inspection** with checklists, a preview, submission, review and stored reports that are never rewritten.
- **Issues and work orders**, **dated assessments** with photos and PDFs as evidence, and availability worked out from all of them.
- **Reports**: the weekly report and any-period report, on screen, in Excel and as PDF.
- **Excel in and out in one format**: a workbook for a lab and a week, filled in away from the computer and imported back.
- **Stock**, **transfers** between labs, **check-outs**, **licences and seats**, **purchase requests**, **saved views**, **bulk actions**, **needs attention** and **notifications**, **background jobs**.
- **Backup and restore** from the File menu.

### Changed
- **One program on one computer** (10 Oct 2026): AssetFlow starts its own database and application on the computer only, and stops them when closed. The earlier design for hosting it on a network (services, firewall rules, certificates, discovery) was removed.
- **Truly offline:** the window refuses every request that is not to this computer.
