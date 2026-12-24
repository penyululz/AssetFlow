import { sql } from "drizzle-orm";
import { edition } from "@/lib/edition/server";
import { define, type Handler } from "./save-handler";
import { parseAcquisition, runAcquisition } from "./actions/acquisition";
import { parseSupplier, runSupplier } from "./purchasing/suppliers";
import { parseSchedule, runSchedule, parseOccurrence, runOccurrence } from "./actions/maintenance";
import { parseService, runService } from "./actions/service";
import { fingerprint } from "@/lib/domain/fingerprint";
import { parseFinance, runFinance } from "./actions/finance";
import { parseId, parseLabCreate, parseLabUpdate, runLabArchive, runLabCreate, runLabRestore, runLabUpdate } from "./actions/admin";
import {parseFinding,checkFinding,recordFinding} from "./inspections/inspection-finding";
import { parseAssessmentAmend, parseAssessmentAttach, parseAssessmentBulk, parseAssessmentCreate, parseAssessmentDetach, runAssessmentAmend, runAssessmentAttach, runAssessmentBulk, runAssessmentCreate, runAssessmentDetach } from "./actions/assessments";
import { parseBatchCreate, runBatchCreate } from "./actions/batch";
import { parseNotificationRead, runNotificationRead } from "./reports/attention";
import {
  parseAuditCancel, parseAuditCount, parseAuditFinish, parseAuditMove, parseAuditRecord, parseAuditRoom, parseAuditStart,
  runAuditCancel, runAuditCount, runAuditFinish, runAuditMove, runAuditRecord, runAuditRoomDone, runAuditRoomReopen, runAuditStart,
} from "./inspections/asset-audits";
import { parseCustomFieldCreate, parseCustomFieldRef, parseCustomFieldUpdate, runCustomFieldArchive, runCustomFieldCreate, runCustomFieldUpdate } from "./assets/custom-fields";
import "./job-kinds";
import { parseEnsureItem, runEnsureItem } from "./actions/import-item";
import { parseEnsureWork, runEnsureWork } from "./actions/import-work";
import { parseImportAsset, parseUndoAsset, runImportAsset, runUndoAsset } from "./actions/import-asset";
import { parseJobRef, parseJobStart, runJobCancel, runJobStart } from "./jobs";
import { parseAttachmentAdd, parseAttachmentMain, parseAttachmentRemove, runAttachmentAdd, runAttachmentMain, runAttachmentRemove } from "./assets/item-attachments";
import { parseItemPlace, parsePlaceCreate, parsePlaceRef, parsePlaceUpdate, runItemPlace, runPlaceArchive, runPlaceRestore, runPlaceCreate, runPlaceUpdate } from "./sites/places";
import { parsePersonActivate, parsePersonCreate, parsePersonUpdate, runPersonActivate, runPersonCreate, runPersonUpdate, parseItemPerson, parseItemPersonBulk, runItemPerson, runItemPersonBulk } from "./sites/people";
import {parseAssetDefaults,saveAssetDefaults} from "./actions/asset-defaults";
import { parseSettings, runSettingsUpdate } from "./settings";
import { parseDelete, runDelete } from "./delete";
import { partsGuard, placesGuard } from "./guards";
import { auditSite,lockAuditLine,checkAuditMove } from "./inspections/audit-access";
import { inspectionSite, openSite, checkInspector, checkIndependentReview } from "./inspections/inspection-access";
import { checkServiceCost, checkScheduler, scheduleSite } from "./maintenance/repair-costs";
import { attachmentSite, checkUpload, checkAttachment, checkDirectory, checkAcquisition } from "./assets/asset-evidence";
import { parseBulkEdit, bulkEdit, lockArchive, lockBulk, lockDelete, siteForCreate, parseBulkArchive, bulkArchive } from "./assets/asset-access";
import { viewSite, parseViewDelete, parseViewSave, runViewDelete, runViewSave } from "./assets/views";
import {
  parsePurchaseCancel, parsePurchaseDecide, parsePurchaseOrder, parsePurchaseReceive, parsePurchaseRequest,
  runPurchaseCancel, runPurchaseDecide, runPurchaseOrder, runPurchaseReceive, runPurchaseRequest,
} from "./actions/purchases";
import { parseAttach, parseDetach, runAttach, runDetach } from "./actions/parts";
import {
  parseLicenceRenew, runLicenceRenew,
  parseLicenceCreate, parseLicenceRef, parseLicenceUpdate, parseSeatAssign, parseSeatRelease,
  runLicenceArchive, runLicenceCreate, runLicenceRestore, runLicenceUpdate, runSeatAssign, runSeatRelease,
} from "./actions/licences";
import {
  parseCheckoutCreate, parseCheckoutCreateMany, parseCheckoutDue, parseCheckoutReturnMany, runCheckoutCreateMany, runCheckoutDue, runCheckoutReturnMany, parseCheckoutRecover, parseCheckoutRespond, parseCheckoutReturn, parseRequestCancel, parseRequestCreate, parseRequestDecline, parseRequestReserve,
  runCheckoutCreate, runCheckoutRecover, runCheckoutRespond, runCheckoutReturn, runRequestCancel, runRequestCreate, runRequestDecline, runRequestReserve,
} from "./actions/checkouts";
import {
  parseItemId, parseItemRetire, parseItemTransfer, parseItemUpdate,
  runItemArchive, runItemRestore, runItemRetire, runItemTransfer, runItemUpdate,
} from "./actions/item-edit";
import { parseConfirm, parseObserve, parseOpen, runConfirm, runObserve, runOpen } from "./actions/inspections";
import {
  parseRepairIntake, runRepairIntake,
  parseIssueCreate, parseIssueResolve, parseReopen, parseTransition, parseWorkOrderCreate,
  runIssueCreate, runIssueReopen, runIssueResolve, runTransition, runWorkOrderCreate, runWorkOrderReopen,
} from "./actions/issues";
import { parseRefCreate, parseRefId, parseRefUpdate, runRefArchive, runRefCreate, runRefRestore, runRefUpdate } from "./actions/reference";
import { parseAdjust, parseMove, runAdjust, runDispose, runReceive, runUse } from "./actions/stock";
import {
  parseAnswer, parseDeclare, parseNotes, parseRetire, parseReview, parseSubmit, parseTemplate,
  runAnswer, runDeclare, runNotes, runRetireTemplate, runReview, runSaveTemplate, runSubmit,
} from "./actions/workflow";
import { parseDispatch, parseFinish, parseReceive, parseResolve, runCancel, runClose, runDispatch, runReceive as runTransferReceive, runResolve } from "./actions/transfers";
import { duplicateTag, parseItemCreate, runItemCreate } from "./actions/item-create";
import { can } from "@/lib/domain/permissions";
import type { Actor } from "./auth";
import { rows, type Db, type Tx } from "./db";
import {licenceAccess,licenceSite,licenceFields} from "./purchasing/licences";
import { AppError, conflict, forbidden, pgCode, validation } from "./errors";
import { notSelf, requirePermission, type Principal } from "./principal";
import { UUID } from "./query-helpers";

/**
 * Unique indexes where a clash means another write just got there first, and running the request again gives
 * the handler's own answer: "already taken" for an asset number, "Already recorded" for an audit line.
 */
const RETRY_ON_UNIQUE = new Set(["suppliers_normalized_uq", "items_asset_number_uq", "audit_lines_item_uq", "audit_lines_unexpected_uq"]);

/** Whether the database stopped a write only because another one got in its way, so that running it again is safe. */
export function isRetryable(pg: { code?: string; constraint?: string }, attempt: number): boolean {
  if (attempt >= 5) return false;
  return pg.code === "40001" || pg.code === "40P01" || (pg.code === "23505" && RETRY_ON_UNIQUE.has(pg.constraint ?? ""));
}

/** The site of an item, with the item locked for the rest of the save. Null when there is no such item. */
async function itemSite(tx: Tx, itemId: string): Promise<string | null> {
  return rows<{ labId: string }>(await tx.execute(sql`select lab_id as "labId" from items where id = ${itemId} for update`))[0]?.labId ?? null;
}

/** Hold the parent asset while checking site access, then lock the dependent record. */
async function siteVia(tx: Tx, table: "checkouts" | "checkout_requests" | "work_orders", id: string): Promise<string | null> {
  const found = await tx.execute(sql`select i.lab_id as "labId" from ${sql.raw(table)} r join items i on i.id = r.item_id where r.id = ${id} for update of i,r`);
  return rows<{ labId: string }>(found)[0]?.labId ?? null;
}
const byItem = (tx: Tx, input: unknown) => itemSite(tx, (input as { itemId: string }).itemId);
async function transferEnds(tx:Tx,input:{id:string}) {
  await partsGuard(tx);
  return rows<{origin:string;destination:string}>(await tx.execute(sql`
    select from_lab_id as origin,to_lab_id as destination from transfer_orders where id=${input.id} for update`))[0];
}
const bySender=async(tx:Tx,input:{id:string})=>(await transferEnds(tx,input))?.origin ?? null;
async function purchaseOwner(tx:Tx,{id}:{id:string}){
  return rows<{lab:string;author:string}>(await tx.execute(sql`
    select lab_id as lab,requester_id as author from purchase_requests where id=${id} for update`))[0];
}
const byPurchase=async(tx:Tx,input:{id:string})=>(await purchaseOwner(tx,input))?.lab ?? null;
const byLicence=(tx:Tx,input:{id:string})=>licenceSite(tx,input.id,true);
const byCheckout = (tx: Tx, input: unknown) => siteVia(tx, "checkouts", (input as { id: string }).id);
/** Lock the asset, then the issue, and only then trust the site it belongs to. */
const byIssue = async (tx: Tx, input: { id: string }) => {
  const item = rows<{ id: string; lab: string }>(await tx.execute(sql`
    select i.id,i.lab_id as lab from items i join issues s on s.item_id=i.id where s.id=${input.id} for update of i`))[0];
  if (!item) return null;
  const locked = await tx.execute(sql`select id from issues where id=${input.id} and item_id=${item.id} for update`);
  return locked.rowCount ? item.lab : null;
};
const byWorkOrder = async (tx: Tx, input: unknown) => {
  const id = (input as { id:string }).id;
  // Lock the asset first, as for creation and transfers, then verify its order still belongs to it.
  const item = rows<{id:string; lab:string}>(await tx.execute(sql`
    select i.id,i.lab_id as lab from items i join work_orders w on w.item_id=i.id where w.id=${id} for update of i`))[0];
  if (!item) return null;
  const locked = await tx.execute(sql`select id from work_orders where id=${id} and item_id=${item.id} for update`);
  return locked.rowCount ? item.lab : null;
};

/** Only the person a handover names may confirm it, and never the person who handed it out (spec 5.6). */
async function checkRespond(tx: Tx, principal: Principal, input: unknown) {
  if (principal.kind === "local") return;
  const checkout = rows<{ recipient: string | null; giver: string }>(
    await tx.execute(sql`select recipient_user_id as recipient, checked_out_by as giver from checkouts where id = ${(input as { id: string }).id}`),
  )[0];
  if (!checkout || checkout.recipient !== principal.actor.id) throw forbidden("Only the person it was handed to can confirm it.", "NOT_ALLOWED");
  notSelf(principal, checkout.giver, "hand it out for you to confirm it");
}

/** A request is cancelled by the person who made it. */
async function checkOwnRequest(tx: Tx, principal: Principal, input: unknown) {
  if (principal.kind === "local") return;
  const request = rows<{ requester: string }>(await tx.execute(sql`select requester_id as requester from checkout_requests where id = ${(input as { id: string }).id}`))[0];
  if (!request || request.requester !== principal.actor.id) throw forbidden("You can only cancel your own requests.", "NOT_ALLOWED");
}

/** Every write the application can perform. Adding an action here is the only way to add a write. */
const handlers: Record<string, Handler<unknown>> = {
  "item.create": define({ parse: parseItemCreate, run: runItemCreate, permission:"inventory.create",site:siteForCreate,
    check:async(tx,p,input)=>{
      if(p.kind==="account"&&input.personId){
        requirePermission(p,"inventory.edit",input.labId);
        await checkDirectory(tx,p);
      }
    } }),
  "item.update": define({ parse: parseItemUpdate, run: runItemUpdate, permission: "inventory.edit",
    site:async(tx,input)=>{if(input.placeId!==undefined)await placesGuard(tx);return itemSite(tx,input.id);},
    check:async(tx,p,input)=>{if(p.kind==="account"&&input.personId!==undefined)await checkDirectory(tx,p);}
  }),
  "finance.save": define({ parse: parseFinance, run: runFinance,permission:"finance.edit",site:(tx,input)=>itemSite(tx,input.id),
    check:async(tx,p,input)=>{if(p.kind==="account") requirePermission(p,"finance.view",await itemSite(tx,input.id));} }),
  "item.archive": define({ parse: parseItemId, run: runItemArchive, permission:"inventory.archive",site:lockArchive }),
  "item.restore": define({ parse: parseItemId, run: runItemRestore, permission:"inventory.archive",site:lockArchive }),
  "item.transfer": define({ parse: parseItemTransfer, run: runItemTransfer }),
  "item.batchCreate": define({ parse: parseBatchCreate, run: runBatchCreate, permission:"inventory.create",site:siteForCreate }),
  "item.bulkEdit": define({parse:parseBulkEdit,run:bulkEdit,permission:"inventory.edit",site:lockBulk}),
  "item.bulkArchive": define({parse:parseBulkArchive,run:bulkArchive,permission:"inventory.archive",site:lockBulk}),
  "stock.receive": define({ parse: parseMove, run: runReceive, permission:"stock.adjust", site:byItem }),
  "stock.use": define({ parse: parseMove, run: runUse, permission:"stock.adjust", site:byItem }),
  "stock.adjust": define({ parse: parseAdjust, run: runAdjust, permission:"stock.adjust", site:byItem }),
  "stock.dispose": define({ parse: parseMove, run: runDispose, permission:"stock.adjust", site:byItem }),
  "item.retire": define({ parse: parseItemRetire, run: runItemRetire }),
  "assessment.create": define({ parse: parseAssessmentCreate, run: runAssessmentCreate }),
  "assessment.amend": define({ parse: parseAssessmentAmend, run: runAssessmentAmend }),
  "assessment.attach": define({ parse: parseAssessmentAttach, run: runAssessmentAttach }),
  "assessment.detach": define({ parse: parseAssessmentDetach, run: runAssessmentDetach }),
  "item.attachment.add": define({ parse: parseAttachmentAdd, run: runAttachmentAdd, permission:"inventory.edit", site:byItem, check:checkUpload }),
  "item.attachment.main": define({ parse: parseAttachmentMain, run: runAttachmentMain, permission:"inventory.edit", site:attachmentSite, check:checkAttachment }),
  "item.attachment.remove": define({ parse: parseAttachmentRemove, run: runAttachmentRemove, permission:"inventory.edit", site:attachmentSite, check:checkAttachment }),
  "item.person": define({ parse: parseItemPerson, run: runItemPerson, permission:"inventory.edit", site:(tx,input)=>itemSite(tx,input.id), check:checkDirectory }),
  "item.person.bulk": define({ parse: parseItemPersonBulk, run: runItemPersonBulk, permission:"inventory.edit", site:lockBulk, check:checkDirectory }),
  "assessment.bulk": define({ parse: parseAssessmentBulk, run: runAssessmentBulk }),
  "checkout.create": define({ parse: parseCheckoutCreate, run: runCheckoutCreate, permission: "loans.handout", site: async(tx,input)=>{await partsGuard(tx);return byItem(tx,input);} }),
  "checkout.return": define({ parse: parseCheckoutReturn, run: runCheckoutReturn, permission: "loans.handout", site: byCheckout, check:async(tx,p,input)=>{
    if(input.damaged) requirePermission(p,"repairs.work",await byCheckout(tx,input));
  } }),
  "checkout.due": define({ parse: parseCheckoutDue, run: runCheckoutDue, permission: "loans.handout", site: byCheckout }),
  "checkout.createMany": define({ parse: parseCheckoutCreateMany, run: runCheckoutCreateMany }),
  "checkout.returnMany": define({ parse: parseCheckoutReturnMany, run: runCheckoutReturnMany }),
  "checkout.respond": define({ parse: parseCheckoutRespond, run: runCheckoutRespond, permission: "loans.request", site: byCheckout, check: checkRespond }),
  "checkout.recover": define({ parse: parseCheckoutRecover, run: runCheckoutRecover, permission: "loans.handout", site: byCheckout }),
  "request.create": define({ parse: parseRequestCreate, run: runRequestCreate, permission: "loans.request", site: byItem }),
  // Staff set units aside for approved dates, or decline with a reason. Both act on the request's site now.
  "request.reserve": define({ parse: parseRequestReserve, run: runRequestReserve, permission: "loans.handout", site: (tx, input) => siteVia(tx, "checkout_requests", input.id) }),
  "request.decline": define({ parse: parseRequestDecline, run: runRequestDecline, permission: "loans.handout", site: (tx, input) => siteVia(tx, "checkout_requests", input.id) }),
  "request.cancel": define({ parse: parseRequestCancel, run: runRequestCancel, permission: "loans.request", site: (tx, input) => siteVia(tx, "checkout_requests", input.id), check: checkOwnRequest }),
  "licence.create": define({ parse: parseLicenceCreate, run: runLicenceCreate,permission:"licences.manage",site:async(_,input)=>input.labId,check:licenceFields }),
  "licence.update": define({ parse: parseLicenceUpdate, run: runLicenceUpdate,permission:"licences.manage",site:byLicence,check:licenceFields }),
  "licence.renew": define({ parse: parseLicenceRenew, run: runLicenceRenew,permission:"licences.manage",site:byLicence }),
  "licence.archive": define({ parse: parseLicenceRef, run: runLicenceArchive,permission:"licences.manage",site:byLicence }),
  "licence.restore": define({ parse: parseLicenceRef, run: runLicenceRestore,permission:"licences.manage",site:byLicence }),
  "seat.assign": define({ parse: parseSeatAssign, run: runSeatAssign,permission:"licences.manage",site:async(tx,input)=>{
    await partsGuard(tx);
    return licenceSite(tx,input.licenceId,true);
  },check:async(tx,p,input)=>{
    if(p.kind==="account" && input.itemId) requirePermission(p,"inventory.view",await licenceSite(tx,input.licenceId));
  } }),
  "seat.release": define({ parse: parseSeatRelease, run: runSeatRelease,permission:"licences.manage",site:async(tx,input)=>
    rows<{lab:string}>(await tx.execute(sql`select l.lab_id as lab from licence_seats s join licences l on l.id=s.licence_id where s.id=${input.id} for update of l`))[0]?.lab ?? null }),
  "item.attach": define({ parse: parseAttach, run: runAttach, permission:"inventory.edit", site:(tx,input)=>lockBulk(tx,{items:[input,{...input,id:input.parentId}]}) }),
  "item.detach": define({ parse: parseDetach, run: runDetach, permission:"inventory.edit", site:lockArchive }),
  "item.acquisition": define({ parse: parseAcquisition, run: runAcquisition, permission:"inventory.edit", site:(tx,input)=>itemSite(tx,input.id), check:checkAcquisition }),
  "supplier.save": define({ parse: parseSupplier, run: runSupplier,permission:"purchasing.order",site:async(_,input)=>input.labId ?? null,
    check:async(_,p)=>{if(p.kind==="account") requirePermission(p,"reference.manage",null);} }),
  "purchase.request": define({ parse: parsePurchaseRequest, run: runPurchaseRequest, permission:"purchasing.request",site:async(_,input)=>input.labId,check:async(_,p,input)=>{
    if(p.kind!=="account") return;
    if(input.itemId || input.issueId || input.workOrderId) requirePermission(p,"inventory.view",input.labId);
    if(input.workOrderId) requirePermission(p,"repairs.work",input.labId);
  } }),
  "purchase.decide": define({ parse: parsePurchaseDecide, run: runPurchaseDecide, permission:"purchasing.approve",site:byPurchase,check:async(tx,p,input)=>{
    notSelf(p,(await purchaseOwner(tx,input))?.author ?? null,"review your purchase request");
  } }),
  "purchase.order": define({ parse: parsePurchaseOrder, run: runPurchaseOrder,permission:"purchasing.order",site:byPurchase,check:async(tx,p,input)=>{
    if(p.kind==="account" && input.unitCostMinor!==null){
      const site=await byPurchase(tx,input);
      requirePermission(p,"finance.view",site);
      requirePermission(p,"finance.edit",site);
    }
  } }),
  "purchase.receive": define({ parse: parsePurchaseReceive, run: runPurchaseReceive,permission:"purchasing.receive",site:byPurchase,check:async(tx,p,input)=>{
    if(p.kind==="account" && input.registration){
      const site=await byPurchase(tx,input);
      requirePermission(p,"inventory.create",site);
      requirePermission(p,"inventory.view",site);
    }
  } }),
  "purchase.cancel": define({ parse: parsePurchaseCancel, run: runPurchaseCancel, permission:"purchasing.request",site:byPurchase,check:async(tx,p,input)=>{
    if(p.kind==="account" && (await purchaseOwner(tx,input))?.author!==p.actor.id) throw forbidden("Only the requester can withdraw it.","NOT_ALLOWED");
  } }),
  // Marks only the person's own notifications: the save itself is limited to them.
  "notification.read": define({ parse: parseNotificationRead, run: runNotificationRead, permission: "session" }),
  "settings.assets": define({parse:parseAssetDefaults,run:saveAssetDefaults,permission:"settings.workspace",
    check:async(_,p,input)=>{if(input.prefix)requirePermission(p,"reference.manage",null);}
  }),
  "settings.update": define({ parse: parseSettings, run: runSettingsUpdate, permission: "settings.workspace" }),
  "place.create": define({ parse: parsePlaceCreate, run: runPlaceCreate, permission: "sites.manage" }),
  "place.update": define({ parse: parsePlaceUpdate, run: runPlaceUpdate, permission: "sites.manage" }),
  "place.restore": define({ parse: parsePlaceRef, run: runPlaceRestore, permission: "sites.manage" }),
  "place.archive": define({ parse: parsePlaceRef, run: runPlaceArchive, permission: "sites.manage" }),
  "person.create": define({ parse: parsePersonCreate, run: runPersonCreate, permission: "people.edit" }),
  "person.update": define({ parse: parsePersonUpdate, run: runPersonUpdate, permission: "people.edit" }),
  "person.activate": define({ parse: parsePersonActivate, run: runPersonActivate, permission: "people.edit" }),
  "item.place": define({ parse: parseItemPlace, run: runItemPlace, permission:"inventory.edit", site:async(tx,input)=>{await placesGuard(tx);return itemSite(tx,input.id);} }),
  "import.ensureItem": define({ parse: parseEnsureItem, run: runEnsureItem }),
  "import.asset": define({ parse: parseImportAsset, run: runImportAsset }),
  "import.undoAsset": define({ parse: parseUndoAsset, run: runUndoAsset }),
  "import.ensureWork": define({ parse: parseEnsureWork, run: runEnsureWork }),
  "job.start": define({ parse: parseJobStart, run: runJobStart, permission: "session" }),
  "job.cancel": define({ parse: parseJobRef, run: runJobCancel, permission:"session" }),
  "customField.create": define({ parse: parseCustomFieldCreate, run: runCustomFieldCreate, permission: "reference.manage" }),
  "customField.update": define({ parse: parseCustomFieldUpdate, run: runCustomFieldUpdate, permission: "reference.manage" }),
  "customField.archive": define({ parse: parseCustomFieldRef, run: runCustomFieldArchive, permission: "reference.manage" }),
  "view.save": define({ parse: parseViewSave, run: runViewSave, permission:"inventory.view",site:async (_tx,input)=>new URLSearchParams(input.query).has("lab") ? viewSite(input.query) : null }),
  "view.delete": define({ parse: parseViewDelete, run: runViewDelete, permission:"inventory.view",site:async (_tx,input)=>input.lab ?? null }),
  "issue.create": define({ parse: parseIssueCreate, run: runIssueCreate, permission: "repairs.work", site: byItem }),
  "issue.resolve": define({ parse: parseIssueResolve, run: runIssueResolve, permission: "repairs.work", site: byIssue }),
  "issue.reopen": define({ parse: parseReopen, run: runIssueReopen, permission: "repairs.work", site: byIssue }),
  // Hosted schedules need their own grant at the asset's site. Occurrences are raised only by the scheduler identity.
  "maintenance.save": define({ parse: parseSchedule, run: runSchedule, permission: "maintenance.schedule", site: scheduleSite, check: checkScheduler }),
  "maintenance.generate": define({ parse: parseOccurrence, run: runOccurrence }),
  "workorder.service": define({ parse: parseService, run: runService, permission: "repairs.work", site: byWorkOrder, check: checkServiceCost }),
  "workorder.intake": define({
    parse:parseRepairIntake,run:runRepairIntake,permission:"repairs.work",site:byItem,
    check:async(tx,p,input)=>requirePermission(p,"inventory.view",await itemSite(tx,input.itemId)),
  }),
  "workorder.create": define({ parse: parseWorkOrderCreate, run: (tx, actor, input) => runWorkOrderCreate(tx, actor, input), permission: "repairs.work", site: byItem }),
  "workorder.transition": define({ parse: parseTransition, run: runTransition, permission: "repairs.work", site: byWorkOrder }),
  "workorder.reopen": define({ parse: parseReopen, run: runWorkOrderReopen, permission: "repairs.work", site: byWorkOrder }),
  // Weekly inspections (lib/server/inspections/inspection-access.ts): recorded at one site, decided there by someone else.
  "inspection.open": define({ parse: parseOpen, run: runOpen, permission: "inspections.perform", site: openSite, check: checkInspector }),
  "inspection.answer": define({ parse: parseAnswer, run: runAnswer, permission: "inspections.perform", site: inspectionSite, check: checkInspector }),
  "inspection.notes": define({ parse: parseNotes, run: runNotes, permission: "inspections.perform", site: inspectionSite, check: checkInspector }),
  "inspection.declare": define({ parse: parseDeclare, run: runDeclare, permission: "inspections.perform", site: inspectionSite, check: checkInspector }),
  "inspection.submit": define({ parse: parseSubmit, run: runSubmit, isolation: "repeatable read", permission: "inspections.perform", site: inspectionSite, check: checkInspector }),
  "inspection.review": define({ parse: parseReview, run: runReview, permission: "inspections.review", site: inspectionSite, check: checkIndependentReview }),
  "checklist.saveTemplate": define({ parse: parseTemplate, run: runSaveTemplate, permission: "reference.manage" }),
  "checklist.retire": define({ parse: parseRetire, run: runRetireTemplate, permission: "reference.manage" }),
  "inspection.finding": define({parse:parseFinding,run:recordFinding,permission:"inspections.perform",site:inspectionSite,check:checkFinding}),
  "inspection.observe": define({ parse: parseObserve, run: runObserve, permission: "inspections.perform", site: inspectionSite, check: checkInspector }),
  "inspection.confirmUnchanged": define({ parse: parseConfirm, run: runConfirm, permission: "inspections.perform", site: inspectionSite, check: checkInspector }),
  "ref.create": define({ parse: parseRefCreate, run: runRefCreate, permission: "reference.manage" }),
  "ref.update": define({ parse: parseRefUpdate, run: runRefUpdate, permission: "reference.manage" }),
  "ref.archive": define({ parse: parseRefId, run: runRefArchive, permission: "reference.manage" }),
  "ref.restore": define({ parse: parseRefId, run: runRefRestore, permission: "reference.manage" }),
  "transfer.dispatch": define({ parse: parseDispatch, run: runDispatch, permission:"transfers.dispatch", site:async(tx,input)=>{
    await partsGuard(tx);
    return input.fromLabId;
  } }),
  "transfer.receive": define({ parse: parseReceive, run: runTransferReceive, permission:"transfers.receive", site:async(tx,input)=>(await transferEnds(tx,input))?.destination ?? null }),
  "transfer.close": define({ parse: parseFinish, run: runClose, permission:"transfers.dispatch", site:bySender }),
  "transfer.cancel": define({ parse: parseFinish, run: runCancel, permission:"transfers.dispatch", site:bySender }),
  "transfer.resolve": define({ parse: parseResolve, run: runResolve, permission:"session", oneSite:true, site:bySender, check:async(tx,p,input)=>{
    if(p.kind!=="account") return;
    const ends=await transferEnds(tx,input);
    if(!ends) throw forbidden("Transfer unavailable.","NOT_ALLOWED");
    if(input.kind==="reported_lost" && can(p.grants,"transfers.receive",ends.destination)) return;
    requirePermission(p,"transfers.dispatch",ends.origin);
  } }),
  "lab.create": define({ parse: parseLabCreate, run: runLabCreate, permission: "sites.manage" }),
  "lab.update": define({ parse: parseLabUpdate, run: runLabUpdate, permission: "sites.manage" }),
  "lab.archive": define({ parse: parseId, run: runLabArchive, permission: "sites.manage" }),
  "lab.restore": define({ parse: parseId, run: runLabRestore, permission: "sites.manage" }),
  // Room-by-room audits (lib/server/inspections/asset-audits.ts).
  "audit.start": define({ parse: parseAuditStart, run: runAuditStart, permission:"audits.perform",site:siteForCreate }),
  "audit.record": define({ parse: parseAuditRecord, run: runAuditRecord, permission:"audits.perform",site:auditSite }),
  "audit.count": define({ parse: parseAuditCount, run: runAuditCount, permission:"audits.perform",site:lockAuditLine }),
  "audit.move": define({ parse: parseAuditMove, run: runAuditMove, permission:"audits.perform",site:lockAuditLine, check:checkAuditMove }),
  "audit.room.done": define({ parse: parseAuditRoom, run: runAuditRoomDone, permission:"audits.perform",site:auditSite }),
  "audit.room.reopen": define({ parse: parseAuditRoom, run: runAuditRoomReopen, permission:"audits.perform",site:auditSite }),
  "audit.finish": define({ parse: parseAuditFinish, run: runAuditFinish, permission:"audits.perform",site:auditSite }),
  "audit.cancel": define({ parse: parseAuditCancel, run: runAuditCancel, permission:"audits.perform",site:auditSite }),
  // Deleting an archived thing for good (lib/server/delete.ts): never on something in use.
  "item.delete": define({ parse: parseDelete, run: runDelete("item"), permission:"inventory.delete",site:lockDelete }),
  "lab.delete": define({ parse: parseDelete, run: runDelete("lab") }),
  "place.delete": define({ parse: parseDelete, run: runDelete("place") }),
  "licence.delete": define({ parse: parseDelete, run: runDelete("licence") }),
  "customField.delete": define({ parse: parseDelete, run: runDelete("customField") }),
  "person.delete": define({ parse: parseDelete, run: runDelete("person") }),
  "ref.delete": define({ parse: parseDelete, run: runDelete("ref") }),
};

export type MutationRequest = { action: string; requestId: string; payload: unknown };

/**
 * Runs one write exactly once per (user, request ID).
 *
 * The request row, the change itself, its audit event and the stored result all
 * commit in one transaction. A retry of the same request returns the stored
 * result; a concurrent duplicate waits for the first and then does the same.
 */
/**
 * `guard`, when given, runs first inside the transaction and returns the person to run the change as. Background
 * work uses it to hold its job and to re-read the person, so a step is only done by the worker that
 * owns the job, for someone who is still an active author.
 */
/** The permission check of one save, inside its transaction, after the record it touches is locked. */
async function allowed(tx: Tx, principal: Principal, handler: Handler<unknown>, input: unknown): Promise<void> {
  if (!handler.permission) return;
  const inventoryAccess = handler.permission === "stock.adjust" || handler.permission.startsWith("inventory.") || handler.permission === "audits.perform";
  if (principal.kind === "local" && inventoryAccess) return;
  const labId = handler.site ? await handler.site(tx, input) : null;
  if (handler.permission !== "session") requirePermission(principal, handler.permission, labId);
  if (handler.permission === "licences.manage") await licenceAccess(tx, principal, labId);
  if (handler.check) await handler.check(tx, principal, input);
}

/** The save an action names. An edition may add its own, or replace one of these. */
function handlerFor(action: string): Handler<unknown> | undefined {
  const extra = edition.handlers();
  if (Object.hasOwn(extra, action)) return extra[action];
  return Object.hasOwn(handlers, action) ? handlers[action] : undefined;
}

export async function executeMutation(db: Db, principal: Principal, request: MutationRequest, guard?: (tx: Tx) => Promise<Actor>): Promise<Record<string, unknown>> {
  const actor = principal.actor;
  const action = typeof request?.action === "string" ? request.action : "";
  const requestId = typeof request?.requestId === "string" ? request.requestId.toLowerCase() : "";
  const handler = handlerFor(action);
  const saves = principal.kind === "local" ? null : edition.saves;
  if (principal.kind !== "local" && !saves) throw forbidden("This save needs a shared workspace.", "NOT_ALLOWED");
  if (!handler) throw validation([{ path: "action", message: "This kind of save is not supported." }]);
  if (principal.kind === "account" && !handler.permission) throw forbidden("This part of AssetFlow is not available in a shared workspace yet.", "NOT_YET_AVAILABLE");
  if (!UUID.test(requestId)) throw validation([{ path: "requestId", message: "The save was sent without a request ID." }]);

  const print = fingerprint(action, request.payload);
  const hosted = principal.kind === "account";
  const shared = hosted ? saves : null;
  shared?.precheck(action, request.payload);
  const input = handler.parse(request.payload);
  const check = (tx: Tx) => (shared ? shared.allowed(tx, principal, handler, input) : allowed(tx, principal, handler, input));
  for (let attempt = 0; ; attempt++) {
  try {
    return await db.transaction(async (tx) => {
      // Every audit row this save writes records the session and the way in (migration 0041 reads these settings).
      await tx.execute(sql`select set_config('assetflow.session_id', ${principal.sessionId ?? ""}, true), set_config('assetflow.ingress', ${principal.ingress}, true)`);
      await saves?.begin(tx, principal, action);
      const as = guard ? await guard(tx) : actor;
      if (as.id !== actor.id) throw conflict("MUTATION_CHANGED", "This save changed after it was sent. Start again.");
      const claimed = await tx.execute(sql`
        insert into mutation_requests (actor_id, request_id, action, fingerprint)
        values (${actor.id}, ${requestId}, ${action}, ${print})
        on conflict (actor_id, request_id) do nothing returning 1`);
      if (claimed.rows.length === 0) {
        // A replay is answered only to someone who could make the save now (T-F4).
        if (!shared?.replaysItself(action)) await check(tx);
        const earlier = rows<{ fingerprint: string; result: Record<string, unknown> | null }>(
          await tx.execute(sql`select fingerprint, result from mutation_requests where actor_id = ${actor.id} and request_id = ${requestId}`),
        )[0];
        if (!earlier || earlier.fingerprint !== print || !earlier.result) {
          throw conflict("MUTATION_CHANGED", "This save changed after it was sent. Start again.");
        }
        return shared ? shared.replay(tx, principal, action, input, earlier.result) : earlier.result;
      }
      await check(tx);
      await shared?.reviewed(tx, principal, action, input, request.payload);
      const done = await handler.run(tx, as, input, hosted);
      const result = shared ? shared.reply(action, done, actor) : done;
      await saves?.deliver(tx, action);
      const kept = handler.conceal ? Object.fromEntries(Object.entries(result).filter(([key]) => !handler.conceal!.includes(key))) : result;
      await tx.execute(sql`
        update mutation_requests set result = ${JSON.stringify(kept)}::jsonb
        where actor_id = ${actor.id} and request_id = ${requestId}`);
      return result;
    }, handler.isolation ? { isolationLevel: handler.isolation } : undefined);
  } catch (error) {
    if (error instanceof AppError) {
      throw shared ? shared.refusal(action, error) : error;
    }
    const pg = pgCode(error);
    // The database stopped this transaction because another one got in its way (a serialization failure
    // or a deadlock), or two people took the same asset number at the same moment. Nothing was saved, so the
    // very same request is simply run again; the second time round the handler sees the number is taken and
    // gives its own message, never the database's. If it keeps happening the error goes out as an unknown
    // failure, never as "not saved".
    if (isRetryable(pg, attempt)) {
      await new Promise((resolve) => setTimeout(resolve, 15 * (attempt + 1) + Math.floor(Math.random() * 25)));
      continue;
    }
    // Two people typed the same manual tag at the same moment: the unique index decides.
    if (pg.code === "23505" && (pg.constraint === "items_tag_lower_uq" || pg.constraint === "item_tags_pkey")) {
      throw duplicateTag((input as { tag?: string }).tag ?? "");
    }
    throw error;
  }
  }
}

/** Lets the sender ask "did my save go through?" after a timeout. Null means it did not. */
export async function lookupMutation(db: Db, actor: Actor, requestId: string): Promise<{ action: string; result: Record<string, unknown> } | null> {
  if (!UUID.test(requestId)) return null;
  const found = rows<{ action: string; result: Record<string, unknown> | null }>(
    await db.execute(sql`select action, result from mutation_requests where actor_id = ${actor.id} and request_id = ${requestId.toLowerCase()}`),
  )[0];
  return found?.result ? { action: found.action, result: found.result } : null;
}
