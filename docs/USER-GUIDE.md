# How the work flows

A guide for the people who use Asset Management day to day. Three kinds of account exist: **administrator** (everything, including people and labs), **technician** (the labs they are assigned to) and **approver** (reviews weekly reports and purchase requests).

## Setting up, once

1. **Labs.** An administrator adds each lab. A lab gets a short code that prefixes its tags.
2. **People.** An administrator adds each person with a temporary password, and assigns technicians to their labs. Everyone chooses their own password the first time they sign in.
3. **Reference lists.** Conditions, issue types, product groups, categories and types are ready to use and can be extended under Reference data. Custom fields for a kind of item (a projector's lamp hours, say) are defined under Custom fields.
4. **Places.** Rooms, store rooms and cabinets inside a lab, if you want to record where things are kept. Anything in a store room counts as in storage.
5. **Earlier records.** If you kept weekly reports in Excel, an administrator can bring them in under Import a workbook: the workbook is read first, you choose which lab each room is and which Friday each tab is for, and the weeks arrive as drafts for you to check.

## Every day

**Add an item.** Inventory, Add item (or Ctrl+K). Choose equipment, tool or supply. A single asset is one record; a set of identical things is one record with a quantity; a supply is counted in stock. A tag is given automatically unless you type one.

**Find an item.** Search by name, tag, serial, model, IP address or AnyDesk ID. Filter by lab, kind, condition, place. Save a set of filters as a view.

**Hand something out.** On the item, Custody, Hand out. To a person, a staff member or a place, with a due date if you like. A staff member can be asked to confirm they received it. When it comes back, record the return, in whole or in part. If the recipient says they never had it, the item stays recorded as out until someone finds it or an administrator accounts for it as lost.

**Record a problem.** On the item, Issues and work: raise an issue (what is wrong, how many units). When work is needed, create a work order with a priority, an owner and a due date, and move it through its steps until it is completed and tested.

**Assess condition.** On the item, Assess: functional and physical condition for each group of units, issue types, actions needed, a recommendation, and photos or PDFs as evidence. An assessment is never edited; a correction is a new revision and the earlier one is kept. For a shelf of things found alike, tick them in Inventory and use Assess selected.

**Move things.** Between labs: Transfers, New transfer. The receiving lab records what arrived; a shortfall is recorded as a discrepancy and resolved (found, returned, written off), never quietly dropped. Supplies move by quantity.

**Stock.** On a supply: receive, use, adjust (with a reason), dispose. The balance is always the sum of the movements. To buy more: Procurement, a request, an approval, an order, a delivery that adds to stock.

## Every week

Reporting weeks end on Friday.

1. **Check.** My Labs, the week. For each item record whether it is present and its condition. Units you did not check stay "not checked"; nothing is assumed. An earlier result can be confirmed as unchanged, which says exactly that.
2. **Maintenance and incidents.** Review what was raised, resolved and worked on during the week, or confirm there was nothing.
3. **Checklist.** Answer the lab's checklist; a "fail" or "not applicable" needs a note.
4. **Preview and submit.** The preview is the report. Submitting stores exactly what you previewed; if anything changed in the meantime you are shown the new preview first.
5. **Review.** An approver approves it or returns it with a comment. A returned report is corrected and submitted again as a new revision. Stored revisions are never rewritten.

Reports, for a week or any period, can be read on screen, printed, or downloaded as Excel or PDF. A long export can be prepared in the background and collected from Background work.

## Things that are deliberate

- **Nothing is deleted.** Records are archived, retired or disposed of, and can be found again.
- **Two people editing the same thing.** The second to save is told the record changed and shown both versions; nothing is overwritten silently.
- **A save that might not have gone through** (the network dropped) is not reported as failed. Your entries are kept and the same save is tried again, so it cannot be applied twice.
- **Unknown is not healthy.** Availability figures count only what was checked and found working.

## Recording in Excel and importing it

Asset Management runs on one computer. For checks done away from it (in the lab, by someone else, or a first count of a new lab), record in the workbook the program makes and import it afterwards.

1. **Get the workbook.** An administrator opens Import a workbook, chooses a lab and the week's Friday under "Get a workbook to fill in", and downloads it. Its columns are the system's own fields and its drop-downs are your lists as they are now. For a lab it already lists everything the lab has, each with its asset ID.
2. **Asset_Register tab.** One row per record. Add a row for anything new. Leave Asset ID empty for something new: the lab's next ID is given on import and can be changed on the record afterwards. An ID is never reused for a different asset.
3. **WEEK tab.** For each row choose the Condition and enter the Date checked. If some of a quantity differ, use one row for each (8 Working, 2 Not working), with the same Item and Asset ID. A row with no Condition is left out and said; it is never taken to be working.
4. **When something is wrong.** Issue type raises an issue against the asset for the row's quantity. Action needed, Priority, Owner and Due date raise a work order. A problem already open from an earlier week is not raised again.
5. **Import.** Import a workbook shows, before anything is saved: the records that will be made, the asset ID each gets, what every fault and action will be recorded as, and every row that cannot be used and why. Imported weeks are drafts: open each one, check it, and submit it yourself.

What an import never does: change or overwrite an existing record or result, submit a week, resolve an issue, or close a work order.

Older weekly-report workbooks (Room, Equipment / item, Fault category, Required action) are read too. Their fixed phrases are matched to your lists ("No power" to Power Issue, "Technical inspection" to Needs Inspection); words that match nothing are recorded as Unknown Issue with the workbook's wording kept, and the preview says so.
## Giving other people the results

Nobody else connects to the program. They are given files:

- **The week's report.** Reports, open the submitted week, **Download Excel** or **Download PDF**. The Excel file starts with a **Summary**, then an **Asset_Register** tab and a **WEEK** tab laid out exactly like the workbook you fill in (same columns, same words), then the detail: equipment, issues, work orders, the week's activity, assessments and the checklist. Because it is in the workbook's own layout, it can be imported into another copy of Asset Management as it is.
- **A period report.** Reports, Period: any range of weeks for a lab, as Excel or PDF, with a summary across the weeks.
- **A backup**, when someone needs everything on another computer: see [installing and backing up](INSTALL.md).
## The screen

- The menu is on the left. The button at its top, beside the name, folds it to icons and back; the choice is remembered.
- On a wide screen (1920 × 1080 and up) pages use the full width: tables show more columns without scrolling sideways, and panels sit side by side.
- **File** menu at the top of the window: back up, put a backup back, open the backups folder, open the records folder.
- Closing the window stops the program.