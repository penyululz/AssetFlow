/** The words for what an activity or history line records. One list, so a change reads the same wherever it is shown. */
export const ACTIVITY_LABEL: Record<string, string> = {
  "item.create": "Added",
  "item.batchCreate": "Added several",
  "item.received": "Registered on delivery",
  "item.import": "Imported from a list",
  "item.update": "Details changed",
  "item.acquisition": "Purchase or warranty details changed",
  "item.archive": "Archived",
  "item.restore": "Restored",
  "item.delete": "Deleted",
  "item.retire": "Lifecycle changed",
  "item.person": "Person in charge changed",
  "item.person.bulk": "Person in charge changed",
  "item.place": "Place changed",
  "item.verified": "Verified in an audit",
  "item.attach": "Part attached",
  "item.detach": "Part detached",
  "item.attachment.add": "Photo or document added",
  "item.attachment.main": "Main photo changed",
  "item.attachment.remove": "Photo or document removed",
  "item.splitOut": "Units sent on a transfer",
  "item.splitIn": "Units added from a transfer",
  "item.splitCreate": "Created from part of another group",
  "item.writeOff": "Written off as lost",
  "item.transfer": "Moved to this site",
  "item.transferOut": "Moved to another site",
  "stock.receive": "Stock received",
  "stock.use": "Stock used",
  "stock.adjust": "Count corrected",
  "stock.dispose": "Stock disposed of",
  "stock.transfer_out": "Stock sent on a transfer",
  "stock.transfer_in": "Stock received from a transfer",
  "lab.create": "Site created",
  "lab.update": "Site edited",
  "lab.archive": "Site archived",
  "lab.restore": "Site restored",
  "lab.delete": "Site deleted",
  "checklist.saveTemplate": "Checklist changed",
  "checklist.retire": "Checklist retired",
  "workorder.create": "Work order created",
  "workorder.reopen": "Work order reopened",
  "workorder.service": "Service recorded",
  "workorder.transition": "Work order status changed",
};

/** A new kind of change that has no words here yet still reads as words: "item.newThing" becomes "New thing". */
export function activityLabel(action: string): string {
  const known = ACTIVITY_LABEL[action];
  if (known) return known;
  const words = action.slice(action.indexOf(".") + 1).replace(/[._]/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
