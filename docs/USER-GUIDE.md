# How the work flows

A guide for using AssetFlow day to day. The desktop opens into one local workspace with access to every lab. There is no email, password, staff-account setup or sign-out step.

## Setting up, once

1. **Labs.** Add each lab, or create the first one directly from Add item. A lab gets a short code that prefixes its tags.
2. **Organisation name.** Optionally change the default **My lab** name in Settings. It does not stop you adding equipment.
3. **Reference lists.** Conditions, issue types, product groups, categories and types are ready to use and can be extended under Reference data. Custom fields for a kind of item (a projector's lamp hours, say) are defined under Custom fields.
4. **Places.** Rooms, store rooms and cabinets inside a lab, if you want to record where things are kept. Anything in a store room counts as in storage.
5. **Earlier records.** If you kept weekly reports in Excel, an administrator can bring them in under Import a workbook: the workbook is read first, you choose which lab each room is and which Friday each tab is for, and the weeks arrive as drafts for you to check.

## Every day

**Add an item.** Inventory, Add item (or Ctrl+K). Choose equipment, tool or supply. A single asset is one record; a set of identical things is one record with a quantity; a supply is counted in stock. A tag is given automatically unless you type one. The tag starts with the site's code, then the product type's tag prefix, then a number: a desktop computer in site L1 becomes L1-PC-001 and a laptop L1-LP-001, each counting on by itself. An item with no product type, or a type without a prefix, gets the kind letter instead (L1-E-001 for equipment, T for tools, S for supplies). An administrator sets or changes a type's prefix under Reference data, Product types; a change applies to tags given from then on, and tags already on items never change.

**Find an item.** Search by name, tag, serial, model, IP address or AnyDesk ID. Filter by lab, kind, condition, place. Save a set of filters as a view.

**Hand something out.** On the item, Custody, Hand out. Enter the person's name or a place, with a due date if you like. They do not need an account. When it comes back, record the return, in whole or in part. If it cannot be found, record what is known and account for the loss.

**Record a problem.** On the item, Issues and work: raise an issue (what is wrong, how many units). When work is needed, create a work order with a priority, an owner and a due date, and move it through its steps until it is completed and tested.

**Assess condition.** On the item, Assess: functional and physical condition for each group of units, issue types, actions needed, a recommendation, and photos or PDFs as evidence. An assessment is never edited; a correction is a new revision and the earlier one is kept. For a shelf of things found alike, tick them in Inventory and use Assess selected.

**Move things.** Between labs: Transfers, New transfer. The receiving lab records what arrived; a shortfall is recorded as a discrepancy and resolved (found, returned, written off), never quietly dropped. Supplies move by quantity.

**Stock.** On a supply: receive, use, adjust (with a reason), dispose. The balance is always the sum of the movements. To buy more: Procurement, a request, an approval, an order, a delivery that adds to stock.

## Every week

Reporting weeks end on Friday.

1. **Check.** Labs, the week. For each item record whether it is present and its condition. An earlier result can be confirmed as unchanged, which says you looked and it is as it was. An item nobody touches before the week is submitted takes its last result automatically, and the report marks it "carried over, not re-checked", with the date and person of that last check. An item with no earlier result, or one whose last result does not cover every unit, still has to be checked before the week can be submitted.
2. **Maintenance and incidents.** Review what was raised, resolved and worked on during the week, or confirm there was nothing. Each open work order can be moved on right here (In progress, Waiting for parts, Waiting for approval, Under testing, On hold, Complete), with the same rules as under Issues and work orders. For a week that has already ended, a change counts from today; that week's report keeps the status each work order had at the end of the week.
3. **Checklist.** Answer the lab's checklist; a "fail" or "not applicable" needs a note.
4. **Preview and submit.** The preview is the report. Submitting stores exactly what you previewed; if anything changed in the meantime you are shown the new preview first.
5. **Review.** Approve the report or return it with a comment yourself; a second account is not required. A returned report is corrected and submitted again as a new revision. Stored revisions are never rewritten.

Reports, for a week or any period, can be read on screen, printed, or downloaded as Excel or PDF. A long export can be prepared in the background and collected from Background work.

## Things that are deliberate

- **Archive first, delete only on purpose.** Records are archived, retired or disposed of, and can be found again. An administrator can then delete an archived item, site, place, licence, custom field or reference value with **Delete** next to Restore. Archived places are listed when you tick "Show archived places". The confirmation lists what goes with it, such as inspection results, issues and work orders, and says it cannot be undone. Back up the records first (File → Back up the records…) if you may need them. Weekly reports already submitted stay as they were filed, and the activity record keeps a line saying who deleted what.
- **Delete refuses what is still needed.** A place cannot be deleted while anything is kept there, and a site cannot be deleted while it still has items, places, licences, tickets or purchase requests, or history of items that moved to another site. A reference value in use, or one of AssetFlow's built-in values, can be archived but not deleted. The confirmation says why.
- **Two people editing the same thing.** The second to save is told the record changed and shown both versions; nothing is overwritten silently.
- **A save that might not have gone through** (the network dropped) is not reported as failed. Your entries are kept and the same save is tried again, so it cannot be applied twice.
- **Unknown is not healthy.** Availability figures count only what was checked and found working.

## Recording in Excel and importing it

AssetFlow runs on one computer. For checks done away from it (in the lab, by someone else, or a first count of a new lab), record in the workbook the program makes and import it afterwards.

1. **Get the workbook.** An administrator opens Import a workbook, chooses a lab and the week's Friday under "Get a workbook to fill in", and downloads it. Its columns are the system's own fields and its drop-downs are your lists as they are now. For a lab it already lists everything the lab has, each with its asset ID.
2. **Asset_Register tab.** One row per record. Add a row for anything new. Leave Asset ID empty for something new: the lab's next ID is given on import and can be changed on the record afterwards. An ID is never reused for a different asset.
3. **WEEK tab.** For each row choose the Condition and enter the Date checked. If some of a quantity differ, use one row for each (8 Working, 2 Not working), with the same Item and Asset ID. A row with no Condition is left out and said; it is never taken to be working.
4. **When something is wrong.** Issue type raises an issue against the asset for the row's quantity. Action needed, Priority, Owner and Due date raise a work order. A problem already open from an earlier week is not raised again.
5. **Import.** Import a workbook shows, before anything is saved: the records that will be made, the asset ID each gets, the product type each gets (from the equipment type, such as "PC / desktop" for a desktop computer, or from the item's name when that is exactly a product type, such as "Router"), what every fault and action will be recorded as, and every row that cannot be used and why. Imported weeks are drafts: open each one, check it, and submit it yourself.

What an import never does: change or overwrite an existing record or result, submit a week, resolve an issue, or close a work order.

Older weekly-report workbooks (Room, Equipment / item, Fault category, Required action) are read too. Their fixed phrases are matched to your lists ("No power" to Power Issue, "Technical inspection" to Needs Inspection); words that match nothing are recorded as Unknown Issue with the workbook's wording kept, and the preview says so.
## Giving other people the results

Nobody else connects to the program. They are given files:

- **The week's report.** Reports, open the submitted week, **Download Excel** or **Download PDF**. The Excel file starts with a **Summary**, then an **Asset_Register** tab and a **WEEK** tab laid out exactly like the workbook you fill in (same columns, same words), then the detail: equipment, **Asset details** (product type, serial number, specifications, IP address, notes and every custom field), issues and their **Issue history**, work orders and their **Work order progress** (every status change, with its date, note and who made it), the week's activity, assessments and the checklist. The issues and work orders tabs list everything that was open at some point in the week, not only what was still open at its end. These details are kept with the report when the week is submitted, so later edits to a record do not change it. Reports submitted before 23 October 2026 do not have them, and their file says "Not recorded in this report". Because it is in the workbook's own layout, it can be imported into another copy of AssetFlow as it is.
- **A period report.** Reports, Period: any range of weeks for a lab, as Excel or PDF, with a summary across the weeks.
- **A backup**, when someone needs everything on another computer: see [installing and backing up](INSTALL.md).
## Backups by themselves, and Google Drive

- **Every day** AssetFlow makes a backup by itself while it is open, in `Documents\Asset Management backups\Automatic`. The newest 14 are kept; backups you make yourself with File → Back up the records… are never removed.
- **Google Drive (optional).** Under **Settings → Google Drive backups**, sign in with the Google account whose Drive should hold the backups: a personal Gmail or a work account. Each computer signs in with its own account, so each person's backups go to their own Drive. Choose a **backup password** first and write it down: the copies in Drive are locked with it and cannot be opened without it. The copies go to the folder **AssetFlow backups**; the newest 14 are kept there.
- **Back up now** under Settings makes one within a minute. Settings also shows when the last backup was made and when the last copy reached Drive, and says plainly if something did not work.
- **Getting a Drive copy back:** download it from Drive, choose **File → Unlock a Drive backup…**, type the backup password, then **File → Put a backup back…** and pick the unlocked folder.
- The first time, an administrator enters the **Google sign-in key** (made once in Google Cloud; see [Google Drive](GOOGLE-DRIVE.md)).

## Time zone

Dates are shown, and each Friday's week ends, in the organisation's time zone. Malaysia time is the starting value; an administrator can choose another under **Settings → Time zone for dates and reporting weeks**. Reports already submitted keep the dates they were filed with.

## The screen

- The menu is on the left. The button at its top, beside the name, folds it to icons and back; the choice is remembered.
- On a wide screen (1920 × 1080 and up) pages use the full width: tables show more columns without scrolling sideways, and panels sit side by side.
- **File** menu at the top of the window: back up, put a backup back, unlock a Drive backup, open the backups folder, open the records folder.
- Closing the window stops the program.
