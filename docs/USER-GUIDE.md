# How the work flows

A guide for using AssetFlow day to day. The desktop opens into one local workspace with access to every site. There is no email, password, staff account or sign-out step, and there are no tickets: record a problem directly as an issue or a work order.

Home shows what needs doing today, and the menu on the left holds the everyday pages. **All tools**, near the bottom of the menu, lists every page with a line on what it is for, including the ones used less often: Rooms and storage, People in charge, Asset audits, Issues and work orders, Checklists, Reference data, Custom fields and Import a list or workbook.

## Setting up, once

1. **Sites.** Add each site, or create the first one directly from Add asset. A site gets a short code that prefixes its tags.
2. **Organisation name.** Optionally change the default **My workspace** name under Settings, Asset defaults. It does not stop you adding equipment.
3. **Reference lists.** Conditions, issue types, product groups, categories and types are ready to use and can be extended under Reference data. Custom fields for a kind of item (a projector's lamp hours, say) are defined under Custom fields.
4. **Places** (Rooms and storage under All tools). Rooms, store rooms and cabinets inside a site, if you want to record where things are kept. Anything in a store room counts as in storage.
5. **People in charge.** Under People in charge, add the people who look after assets: a name (required), and optionally position, department, phone, email and a note. You can also skip this and add people later, or let an import add them.
6. **The list you already have.** If your equipment is in a spreadsheet, import it as it is: see [Bringing in a list you already keep](#bringing-in-a-list-you-already-keep). It can add the site, its rooms and the people in charge for you, so you can also do this first.
7. **Earlier records.** If you kept weekly reports in Excel, you can bring them in under Import a list or workbook: the workbook is read first, you choose which site each name in the workbook is and which Friday each tab is for, and the weeks arrive as drafts for you to check.

## Every day

**Add an asset.** Choose **Add asset** at the top (or Ctrl+K). Choose equipment, tool or supply. A single asset is one record; a set of identical things is one record with a quantity; a supply is counted in stock. A tag is given automatically unless you type one. The tag starts with the site's code, then the product type's tag prefix, then a number: a desktop computer in site L1 becomes L1-PC-001 and a laptop L1-LP-001, each counting on by itself. An item with no product type, or a type without a prefix, gets the kind letter instead (L1-E-001 for equipment, T for tools, S for supplies). You set or change a type's prefix under Reference data, Product types; a change applies to tags given from then on, and tags already on items never change.

**Find an item.** Search by name, tag, serial, brand, model, asset number, person in charge, IP address or AnyDesk ID. Choose a site or category, or press one of the words under the search box, such as **On loan** or **Needs repair**. **Filters** opens the rest: person in charge (or "No one in charge"), condition, warranty, archived records and saved views. **Columns** can also show the person in charge and the asset number; they are hidden until you tick them. Save a set of filters as a view.

**Download the list.** Above the list in Assets, **Download these as Excel or CSV** gives a file of every asset the filters show, not only the rows on the page: what the record says, then its condition, its availability, who it is lent to and when it was last verified. Custom fields that are filled in get a column each. One file holds up to 20,000 assets.

**Lend something.** On the Loans page, **Choose something to lend** lists only what can go out now, including assets nobody has checked yet; choose one and its form opens. Or, on the asset, Loans, Hand out. Enter the person's name or a place, with a due date if you like. Names used before, and the people in charge, are offered as you type. They do not need an account, and nobody has to confirm the hand-out. A unit that was found not working cannot be handed out, and the form says why. A unit that works only partly can go out if you say why; the reason is kept with the hand-out. If no check or assessment says what condition it is in, the form says so. (A hand-out made by an earlier version that is still waiting to be confirmed is listed on the Loans page, where you can confirm it.) When it comes back, record the return, in whole or in part. If it cannot be found, record what is known and account for the loss.

**Lend several to one person.** In Assets, tick them and choose **Hand out selected**. Each becomes a loan of its own, all with the same person and date. What cannot go is listed with the reason before you save, and if one is refused, none goes out. A group of units is handed out on its own page, where you say how many.

**See what somebody has.** On the Loans page, search for their name. The search also finds an asset's name, its tag, what the loan is for, or its CO number. Tick **Show returned as well** to look through earlier loans.

**Give more time.** On the loan, **Change return date**. The loan goes on; what the date was, who changed it, when and why stay on the loan. A later date is refused if the asset is set aside for somebody else on those days.

**Take several back.** On the Loans page, tick the loans, or **Select all**, and record the returns together, with one note. Everything still out on those loans is recorded as back. If one of them changed in the meantime, nothing is recorded and the list is read again.

**Request an asset.** On the asset, Loans, **Request this item**: how many, what for and, if you like, when it is needed. Open requests are listed under Loans. A request is a note that someone wants the asset. It does not set anything aside.

**Person in charge, brand and asset number.** Each piece of equipment or tool can have one person in charge, a brand beside its model, and the asset number your institution gave it. Set them on Add asset, Edit or Add multiple (under Optional details), or open **Change who is in charge** on the asset itself. Supplies have no person in charge. To give several items to one person, tick them in Assets and use **Set person in charge**: supplies, archived items and items in transit are left out and listed, and if any ticked item changed meanwhile nothing is changed. A change of person is kept in the item's history ("Person in charge changed from A to B."), with the note you gave. The asset number must be different for every item that is not archived, in every site, however it is spaced or capitalised; if it is taken you are told which item has it. Retired and disposed items keep their number. If you restore an archived item whose number another item now holds, it is restored without a number and you are told.

**People in charge.** The People in charge page lists them; search by name, position or department, and tick **Show inactive people** to see those who left. **Make inactive** when someone no longer looks after assets: their items keep them (marked "(inactive)") until you choose someone else, but they cannot be chosen for other items. Adding a name an active person already has shows a warning and still saves. **Delete** is shown for inactive people. It goes ahead only for someone in charge of nothing and named in no item's history; otherwise the confirmation says why, and you keep them inactive. "N items in their charge" opens Assets filtered to that person.

**Photos and documents.** On every item, supplies included, the Photos and documents tab holds a main photo (shown at the top of the item), a serial number photo, other identification photos, and documents: invoice, receipt, manual, warranty certificate, service document or other. **Add photo** takes JPEG, PNG or WebP up to 10 MB; **Add document** also takes PDF up to 20 MB. A caption is optional. **Make main photo** changes which photo is the main one. **Remove** asks why and only hides the entry: tick **Show removed** to see it and its reason; the file itself is kept. Removing the main photo leaves the item without one. A retired or disposed item takes documents only, and an archived item cannot be changed. A file that is already attached to an item cannot be attached again; upload it again. Every change is kept in the item's history.

**Print labels.** Every item can carry a QR label. On the item, **Print label**; on Places, **Print labels for items here** (this includes the items in places inside that place); or tick items in Assets and use **Print labels**. Choose the **start position** (1 to 24) to print on a sheet that is partly used, so the empty slots are skipped, then **Download labels (PDF)**. One run is 500 labels at most, and archived items are left out. A label is 63.5 x 33.9 mm, 24 to an A4 sheet. It carries the tag exactly as stored; a tag longer than 62 bytes cannot be made into a QR code.

**Scan.** Choose **Scan asset** at the top, then scan a label (a handheld scanner types the tag and presses Enter) or type it. The item opens. An old label whose tag has since changed still opens the item and says so. An asset number works too. If nothing matches you are told, and the text stays selected for the next scan.

**Audit a site.** All tools, Asset audits, **Start audit**, choose the site (one open audit per site at a time). The rooms are the site's top-level places; cabinets and shelves inside a room count as part of it. Open a room and scan or type each tag (or tick it in the list of what should be there). A group is counted: say how many were found. An item in the wrong place shows **In the wrong place**, and **Move it here** puts it in this room. Scanning the same item twice says "Already recorded" and names the first room. When a room is done, **Mark room done**; **Reopen room** if you need to add more. **Finish audit** names the rooms not checked, which are shown as Not checked and not as Missing; **Cancel audit** keeps the record, with a reason, and sets nothing.

**What the results mean.** *Found*: expected here and seen. *Found but not active*: seen, but the item is recorded as lost, retired, disposed of or archived; the note says which, and the audit leaves that status for you to change. *Found (moved)*: seen in another place and moved here. *In the wrong place*: seen here but recorded somewhere else. *From another site*: seen, but it belongs to a different site. *Unexpected*: the text matches no item. *Already recorded*: the item, or the same unknown text, was scanned before in this audit; nothing new is written, and the answer names the room where it was recorded. *Missing*: expected in a room marked done and not seen; for a group, "Missing 2 of 5" when fewer were counted, and a group counted 0 is Missing. An item on an active check-out is accounted for, so it is never Missing. *Not checked*: the room was never marked done, so nothing is said about it; a group counted 0 there is listed as Not checked with "found 0 of 5". A cancelled audit lists only what was recorded, so a group counted 0 in it is under Found with "found 0 of 5". *Last verified*: the date an audit last saw the item (or the item it is fitted in) at its own site; Assets can show it as a column and filter by **Not verified since**. An audit never changes an item's status: a missing item stays as it was until you retire it, or find it, yourself. Finishing sets last verified and makes a record you can print; each item in it links to the item's page, where a missing item can be recorded as lost.

**Record a problem.** On the asset, Issues and repairs: raise an issue (what is wrong, how many units). When work is needed, create a work order with a priority and a due date, and move it through its steps until it is completed and tested.

**Check condition.** On the asset, Condition: functional and physical condition for each group of units, issue types, actions needed, a recommendation, and photos or PDFs as evidence. An assessment is never edited; a correction is a new revision and the earlier one is kept. For a shelf of things found alike, tick them in Assets and use Assess selected.

**Move things.** Between sites: Transfers, New transfer. The receiving site records what arrived; a shortfall is recorded as a discrepancy and resolved (found, returned, written off), never quietly dropped. Supplies move by quantity.

**Stock.** On a supply: receive, use, adjust (with a reason), dispose. The balance is always the sum of the movements. To buy more: Purchases, a request, an approval, an order, a delivery that adds to stock.

**Order from a supplier.** In Purchases, open **Suppliers** to save a supplier and its contact details. Untick **Available for new orders** to make a supplier inactive. When recording an order, select a saved supplier or type a one-off name. The name on an old order stays the same if the supplier changes its name.

**Receive equipment or tools.** In Purchases, open the order, choose **Record delivery** and enter only the quantity that arrived. You can record an invoice number for each delivery. If nothing needs registering, save it as it is. Choose **Register equipment** to add up to 100 individual, tagged items per delivery (**Record delivery only** goes back). Enter the shared name, product type, place and any warranty details. Enter each unit's serial number and asset number if known. Leave tags blank for automatic numbering. Save once. Open an item from its tag on the delivery or follow its purchase request link back to the order. To find completed orders, choose **Show closed purchases**.

**Track a warranty.** On an equipment or tool record, open **Details** and look under **Purchase**. For an existing item you can enter supplier, order reference, invoice and price manually. For an item registered on delivery these come from Purchases. Edit the provider, start and end dates, reference and notes for the individual item or group. Choose **Clear warranty fields** and **Save details** to remove the current terms. In Assets choose the **Warranty** filter to find expired warranties, those ending today through 30 days from today, or items without an end date. Supplies are excluded from these filters.

**Value an asset and plan its replacement.** On an equipment or tool record, open **Finance**, then **Edit finance**. Enter the original cost, the date it went into service and, if you use depreciation, the method (straight line or double declining), its useful life in months and what it will be worth at the end. Add a replacement date and a budget if you have them. For a group, enter totals for all its units. **Save revision** keeps the earlier figures, and **As of** shows the book value on another date. Below it, the site's replacement plan lists what is due and adds up the budgets for the dates you choose.

## Every week

Reporting weeks end on Friday.

1. **Check.** Inspections, the site, this week. For each item choose whether it is present and its condition. Nothing is chosen for you; **Same as last time** fills in the last result when that is what you see. Units that are checked out start as an On loan group, so you only record what is in. When you start from last time's result and the number checked out has changed since, the On loan group is adjusted to today's checkouts and the other groups give or take the difference. If a result counts more units as present than are in, or more on loan than are checked out, a warning appears beside the groups; it does not stop you saving, so correct the result or record the return or checkout first. An earlier result can be confirmed as unchanged, which says you looked and it is as it was. It cannot be confirmed when an assessment is newer than it, or when the number checked out has changed since it; record what you find instead. A week that records a unit only as On loan and not tested says nothing about its condition, so the item keeps the condition it had. An item nobody touches before the week is submitted takes its last result automatically, and the report marks it "carried over, not re-checked", with the date and person of that last check. An item with no earlier result, or one whose last result does not cover every unit, still has to be checked before the week can be submitted.
2. **Maintenance and incidents.** Review what was raised, resolved and worked on during the week, or confirm there was nothing. Each open work order can be moved on right here (In progress, Waiting for parts, Waiting for approval, Under testing, On hold, Complete), with the same rules as under Issues and work orders. For a week that has already ended, a change counts from today; that week's report keeps the status each work order had at the end of the week.
3. **Checklist.** Answer the site's checklist; a "fail" or "not applicable" needs a note. An answer is kept when you press **Save answers**.
4. **Preview and submit.** The preview is the report. Submitting stores exactly what you previewed; if anything changed in the meantime you are shown the new preview first.
5. **Review.** Approve the report or return it with a comment yourself; you may review a week you submitted. A returned report is corrected and submitted again as a new revision. Stored revisions are never rewritten.

Reports, for a week or any period, can be read on screen, printed, or downloaded as Excel or PDF. A long export can be prepared in the background and collected from Background work.

## Things that are deliberate

- **Archive first, delete only on purpose.** Records are archived, retired or disposed of, and can be found again. You can then delete an archived item, site, place, licence, custom field or reference value, or an inactive person, with **Delete** next to Restore (or next to Edit, for a person). Archived places are listed when you tick "Show archived places". The confirmation lists what goes with it, such as inspection results, issues and work orders, and says it cannot be undone. Back up the records first (File → Back up the records…) if you may need them. Weekly reports already submitted stay as they were filed, and the activity record keeps a line saying who deleted what.
- **Delete refuses what is still needed.** A place cannot be deleted while anything is kept there, and a site cannot be deleted while it still has items, places, licences or purchase requests, or history of items that moved to another site. A place named in an audit is kept so the audit still says where it looked, and so its site is kept too; both can stay archived, and the refusal names the audit. A reference value in use, or one of AssetFlow's built-in values, can be archived but not deleted. The confirmation says why.
- **Two people editing the same thing.** The second to save is told the record changed and shown both versions; nothing is overwritten silently.
- **A save that might not have gone through** (the network dropped) is not reported as failed. Your entries are kept and the same save is tried again, so it cannot be applied twice.
- **Unknown is not healthy.** Availability figures count only what was checked and found working.

## Bringing in a list you already keep

An equipment list in your own layout can be imported as it is, from an Excel workbook (.xlsx) or a .csv file of up to 5,000 rows. The headings do not have to match anything, there can be a title above them, and you do not need a site first.

1. **Choose the file.** Open Import a list or workbook, choose the file and press **Read the file**.
2. **Say what each column is.** AssetFlow suggests what each column holds from its heading and shows the first values in it. Change any that is wrong. A column set to **Keep in the notes, with its heading** is added to the asset's notes under its heading; one set to **Leave out** is not brought in. Choose the site the list belongs to, or **Add a new site** and name it. If the list has a Site column, that is used instead.
3. **Check what will be added.** Nothing has been saved yet. You see how many records there will be, the first of them as they will be recorded, the new sites, rooms and people, every value that does not fit its field, and every row that will be left out and why. Words that are not one of your product types can be matched to one here.
4. **Import.** The rows are added one at a time. You can leave the page, and stop it part way: what was added stays, and importing the same list again adds only the rest.

Prices and dates are only recorded when they are certain. A price in another currency, or a date that is not a whole date, is kept in the notes in the list's own words. A condition written in your list ("Good") is kept in the notes too, because nobody has checked it in AssetFlow: the asset shows "Not checked yet" until somebody does.

A row that is already here is left out and said: its asset tag, asset number or serial number is on a record, or, when it has none of those, the site already has a record with the same name.

**Undo this import**, on the import's result, deletes the records that import added. A record you have changed since, or that has a loan, a check, a repair or anything else recorded on it, is kept and listed. Sites, rooms and people the import added also stay. To find an earlier import, open Background work and press **Open the import**.

A list downloaded from Assets can be imported into another copy of AssetFlow the same way.

## Recording in Excel and importing it

AssetFlow runs on one computer. For checks done away from it (on site, by someone else, or a first count of a new site), record in the workbook the program makes and import it afterwards.

1. **Get the workbook.** Open Import a list or workbook, choose a site and the week's Friday under "Or get a workbook to fill in", and download it. Its columns are the system's own fields and its drop-downs are your lists as they are now. For a site it already lists everything the site has, each with its asset ID.
2. **Asset_Register tab.** One row per record. Add a row for anything new. **Asset number** and **Person in charge** are optional columns (older workbooks without them still import): the asset number must be different for every item, however it is spaced or capitalised, and a row whose number is taken, by an item or by an earlier row, is left out and said. A person is matched by name ignoring capitals and spaces; a name nobody has is added to People in charge when the import runs, and an inactive person makes the row a problem ("<name> is inactive. Make them active, or change the name."). Import fills these for new records only. **Brand / model** goes into Model. Leave Asset ID empty for something new: the site's next ID is given on import and can be changed on the record afterwards. An ID is never reused for a different asset.
3. **WEEK tab.** For each row choose the Condition and enter the Date checked. If some of a quantity differ, use one row for each (8 Working, 2 Not working), with the same Item and Asset ID. A row with no Condition is left out and said; it is never taken to be working.
4. **When something is wrong.** Issue type raises an issue against the asset for the row's quantity. Action needed, Priority, Owner and Due date raise a work order. A problem already open from an earlier week is not raised again.
5. **Import.** Choose the filled-in workbook under Import a list or workbook. If a site in it is not here yet, choose **Add … as a new site** for it. You are shown, before anything is saved: the records that will be made, the asset ID each gets, the product type each gets (from the equipment type, such as "PC / desktop" for a desktop computer, or from the item's name when that is exactly a product type, such as "Router"), what every fault and action will be recorded as, the people who will be added, and every row that cannot be used and why. Imported weeks are drafts: open each one, check it, and submit it yourself.

What an import never does: change or overwrite an existing record or result, submit a week, resolve an issue, or close a work order.

Older weekly-report workbooks (Room, Equipment / item, Fault category, Required action) are read too. Their fixed phrases are matched to your lists ("No power" to Power Issue, "Technical inspection" to Needs Inspection); words that match nothing are recorded as Unknown Issue with the workbook's wording kept, and the preview says so.

## Giving other people the results

Nobody else connects to the program. They are given files:

- **The week's report.** Reports, open the submitted week, **Download Excel** or **Download PDF**. The Excel file starts with a **Summary**, then an **Asset_Register** tab and a **WEEK** tab laid out exactly like the workbook you fill in (same columns, same words), then the detail: equipment, **Asset details** (product type, brand, model, serial number, asset number, person in charge, specifications, IP address, notes and every custom field), issues and their **Issue history**, work orders and their **Work order progress** (every status change, with its date, note and who made it), the week's activity, assessments and the checklist. The issues and work orders tabs list everything that was open at some point in the week, not only what was still open at its end. These details are kept with the report when the week is submitted, so later edits to a record do not change it. Reports submitted before 23 October 2026 do not have them, and their file says "Not recorded in this report". Because it is in the workbook's own layout, it can be imported into another copy of AssetFlow as it is.
- **A period report.** Reports, Period: any range of weeks for a site, as Excel or PDF, with a summary across the weeks.
- **A backup**, when someone needs everything on another computer: see [installing and backing up](INSTALL.md).

## Backups by themselves, and Google Drive

- **Every day** AssetFlow makes a backup by itself while it is open, in `Documents\Asset Management backups\Automatic`. The newest 14 are kept; backups you make yourself with File → Back up the records… are never removed. Change the days, the time and how many are kept under **File → Backup history and schedule…**, which also lists every copy and whether it was checked.
- **Test one now and then.** **File → Test or restore a backup…** opens a copy separately and shows what is in it. Your records stay as they are unless you go on to replace them.
- **Google Drive (optional, Windows).** Under **Settings → Backups → Set up Google Drive**, sign in with the Google account whose Drive should hold the backups: a personal Gmail or a work account. Each computer signs in with its own account, so each person's backups go to their own Drive. Choose a **backup password** first and write it down: the copies in Drive are locked with it and cannot be opened without it. The copies go to the folder **AssetFlow backups**; the newest 14 are kept there.
- **Back up now**, under Settings → Backups → View backup status, starts one within a minute, and the page says when it has finished or if it failed. It also shows when the last backup was made and when the last copy reached Drive, and says plainly if something did not work.
- **Getting a Drive copy back:** download it from Drive, choose **File → Unlock a Drive backup…**, type the backup password, then choose **Test restore**. [Install](INSTALL.md#test-a-backup-or-put-it-back) has the steps for putting it back.
- The first time, enter the **Google sign-in key** (made once in Google Cloud; see [Google Drive](GOOGLE-DRIVE.md)).

## Time zone

Dates are shown, and each Friday's week ends, in the organisation's time zone. Malaysia time is the starting value; you can choose another under **Settings → Asset defaults → Time zone for dates and reporting weeks**. Reports already submitted keep the dates they were filed with.

## The screen

- The menu is on the left. The button at its top, beside the name, folds it to icons and back; the choice is remembered.
- On a wide screen (1920 × 1080 and up) pages use the full width: tables show more columns without scrolling sideways, and panels sit side by side.
- **File** menu at the top of the window (Windows): back up, test or restore a backup, unlock a Drive backup, backup history and schedule, open the backups folder, open the records folder.
- **Settings → Asset defaults** can hide Transfers, Loans, Purchases or Licences from the menu if you do not use them. Their records are kept.
- Closing the window stops the program.
