import { sql } from "drizzle-orm";
import { fingerprint } from "@/lib/domain/fingerprint";
import {
  parseAssignmentSet, parseId, parseLabCreate, parseLabUpdate, parsePasswordReset, parseUserCreate, parseUserUpdate,
  runAssignmentSet, runLabArchive, runLabCreate, runLabRestore, runLabUpdate, runPasswordReset, runUserCreate, runUserUpdate,
} from "./actions/admin";
import { parseAssessmentAmend, parseAssessmentAttach, parseAssessmentBulk, parseAssessmentCreate, parseAssessmentDetach, runAssessmentAmend, runAssessmentAttach, runAssessmentBulk, runAssessmentCreate, runAssessmentDetach } from "./actions/assessments";
import { parseBatchCreate, runBatchCreate } from "./actions/batch";
import { parseNotificationRead, runNotificationRead } from "./attention";
import { parseCustomFieldCreate, parseCustomFieldRef, parseCustomFieldUpdate, runCustomFieldArchive, runCustomFieldCreate, runCustomFieldUpdate } from "./custom-fields";
import "./job-kinds";
import { parseEnsureItem, runEnsureItem } from "./actions/import-item";
import { parseEnsureWork, runEnsureWork } from "./actions/import-work";
import { parseJobRef, parseJobStart, runJobCancel, runJobStart } from "./jobs";
import { parseItemPlace, parsePlaceCreate, parsePlaceRef, parsePlaceUpdate, runItemPlace, runPlaceArchive, runPlaceCreate, runPlaceUpdate } from "./places";
import { parseSettings, runSettingsUpdate } from "./settings";
import { parseDelete, runDelete } from "./delete";
import { parseViewDelete, parseViewSave, runViewDelete, runViewSave } from "./views";
import {
  parsePurchaseCancel, parsePurchaseDecide, parsePurchaseOrder, parsePurchaseReceive, parsePurchaseRequest,
  runPurchaseCancel, runPurchaseDecide, runPurchaseOrder, runPurchaseReceive, runPurchaseRequest,
} from "./actions/purchases";
import { parseAttach, parseDetach, runAttach, runDetach } from "./actions/parts";
import {
  parseLicenceCreate, parseLicenceRef, parseLicenceUpdate, parseSeatAssign, parseSeatRelease,
  runLicenceArchive, runLicenceCreate, runLicenceRestore, runLicenceUpdate, runSeatAssign, runSeatRelease,
} from "./actions/licences";
import {
  parseCheckoutCreate, parseCheckoutRecover, parseCheckoutRespond, parseCheckoutReturn, parseRequestCancel, parseRequestCreate,
  runCheckoutCreate, runCheckoutRecover, runCheckoutRespond, runCheckoutReturn, runRequestCancel, runRequestCreate,
} from "./actions/checkouts";
import {
  parseItemId, parseItemRetire, parseItemTransfer, parseItemUpdate,
  runItemArchive, runItemRestore, runItemRetire, runItemTransfer, runItemUpdate,
} from "./actions/item-edit";
import { parseConfirm, parseObserve, parseOpen, runConfirm, runObserve, runOpen } from "./actions/inspections";
import {
  parseIssueCreate, parseIssueResolve, parseReopen, parseTransition, parseWorkOrderCreate,
  runIssueCreate, runIssueReopen, runIssueResolve, runTransition, runWorkOrderCreate, runWorkOrderReopen,
} from "./actions/issues";
import { parseRefCreate, parseRefId, parseRefUpdate, runRefArchive, runRefCreate, runRefRestore, runRefUpdate } from "./actions/reference";
import { parseAdjust, parseMove, runAdjust, runDispose, runReceive, runUse } from "./actions/stock";
import {
  parseAnswer, parseDeclare, parseReview, parseSubmit, parseTemplate,
  runAnswer, runDeclare, runReview, runSaveTemplate, runSubmit,
} from "./actions/workflow";
import { parseDispatch, parseFinish, parseReceive, parseResolve, runCancel, runClose, runDispatch, runReceive as runTransferReceive, runResolve } from "./actions/transfers";
import { duplicateTag, parseItemCreate, runItemCreate } from "./actions/item-create";
import {
  parseTicketAssign, parseTicketComment, parseTicketCreate, parseTicketEnd, parseTicketLink, parseTicketTransition, parseTicketUpdate,
  runTicketAssign, runTicketClose, runTicketComment, runTicketCreate, runTicketLink, runTicketReopen, runTicketTransition, runTicketUpdate,
} from "./actions/tickets";
import type { Actor } from "./auth";
import { parseDeviceApprove, parseDeviceRevoke, runDeviceApprove, runDeviceRevoke } from "./devices";
import { rows, type Db, type Tx } from "./db";
import { AppError, conflict, forbidden, pgCode, validation } from "./errors";

type Handler<I> = {
  parse: (payload: unknown) => I;
  run: (tx: Tx, actor: Actor, input: I) => Promise<Record<string, unknown>>;
  /**
   * "repeatable read" makes every statement of the write see one and the same committed state of the
   * database. Used where a write reads many tables and stores what it read (submitting a report).
   */
  isolation?: "repeatable read";
};
const define = <I>(handler: Handler<I>) => handler as Handler<unknown>;

/** Every write the application can perform. Adding an action here is the only way to add a write. */
const handlers: Record<string, Handler<unknown>> = {
  "item.create": define({ parse: parseItemCreate, run: runItemCreate }),
  "item.update": define({ parse: parseItemUpdate, run: runItemUpdate }),
  "item.archive": define({ parse: parseItemId, run: runItemArchive }),
  "item.restore": define({ parse: parseItemId, run: runItemRestore }),
  "item.transfer": define({ parse: parseItemTransfer, run: runItemTransfer }),
  "item.batchCreate": define({ parse: parseBatchCreate, run: runBatchCreate }),
  "stock.receive": define({ parse: parseMove, run: runReceive }),
  "stock.use": define({ parse: parseMove, run: runUse }),
  "stock.adjust": define({ parse: parseAdjust, run: runAdjust }),
  "stock.dispose": define({ parse: parseMove, run: runDispose }),
  "item.retire": define({ parse: parseItemRetire, run: runItemRetire }),
  "assessment.create": define({ parse: parseAssessmentCreate, run: runAssessmentCreate }),
  "assessment.amend": define({ parse: parseAssessmentAmend, run: runAssessmentAmend }),
  "assessment.attach": define({ parse: parseAssessmentAttach, run: runAssessmentAttach }),
  "assessment.detach": define({ parse: parseAssessmentDetach, run: runAssessmentDetach }),
  "assessment.bulk": define({ parse: parseAssessmentBulk, run: runAssessmentBulk }),
  "checkout.create": define({ parse: parseCheckoutCreate, run: runCheckoutCreate }),
  "checkout.return": define({ parse: parseCheckoutReturn, run: runCheckoutReturn }),
  "checkout.respond": define({ parse: parseCheckoutRespond, run: runCheckoutRespond }),
  "checkout.recover": define({ parse: parseCheckoutRecover, run: runCheckoutRecover }),
  "request.create": define({ parse: parseRequestCreate, run: runRequestCreate }),
  "request.cancel": define({ parse: parseRequestCancel, run: runRequestCancel }),
  "licence.create": define({ parse: parseLicenceCreate, run: runLicenceCreate }),
  "licence.update": define({ parse: parseLicenceUpdate, run: runLicenceUpdate }),
  "licence.archive": define({ parse: parseLicenceRef, run: runLicenceArchive }),
  "licence.restore": define({ parse: parseLicenceRef, run: runLicenceRestore }),
  "seat.assign": define({ parse: parseSeatAssign, run: runSeatAssign }),
  "seat.release": define({ parse: parseSeatRelease, run: runSeatRelease }),
  "item.attach": define({ parse: parseAttach, run: runAttach }),
  "item.detach": define({ parse: parseDetach, run: runDetach }),
  "purchase.request": define({ parse: parsePurchaseRequest, run: runPurchaseRequest }),
  "purchase.decide": define({ parse: parsePurchaseDecide, run: runPurchaseDecide }),
  "purchase.order": define({ parse: parsePurchaseOrder, run: runPurchaseOrder }),
  "purchase.receive": define({ parse: parsePurchaseReceive, run: runPurchaseReceive }),
  "purchase.cancel": define({ parse: parsePurchaseCancel, run: runPurchaseCancel }),
  "notification.read": define({ parse: parseNotificationRead, run: runNotificationRead }),
  "settings.update": define({ parse: parseSettings, run: runSettingsUpdate }),
  "place.create": define({ parse: parsePlaceCreate, run: runPlaceCreate }),
  "place.update": define({ parse: parsePlaceUpdate, run: runPlaceUpdate }),
  "place.archive": define({ parse: parsePlaceRef, run: runPlaceArchive }),
  "item.place": define({ parse: parseItemPlace, run: runItemPlace }),
  "import.ensureItem": define({ parse: parseEnsureItem, run: runEnsureItem }),
  "import.ensureWork": define({ parse: parseEnsureWork, run: runEnsureWork }),
  "job.start": define({ parse: parseJobStart, run: runJobStart }),
  "job.cancel": define({ parse: parseJobRef, run: runJobCancel }),
  "customField.create": define({ parse: parseCustomFieldCreate, run: runCustomFieldCreate }),
  "customField.update": define({ parse: parseCustomFieldUpdate, run: runCustomFieldUpdate }),
  "customField.archive": define({ parse: parseCustomFieldRef, run: runCustomFieldArchive }),
  "view.save": define({ parse: parseViewSave, run: runViewSave }),
  "view.delete": define({ parse: parseViewDelete, run: runViewDelete }),
  "issue.create": define({ parse: parseIssueCreate, run: runIssueCreate }),
  "issue.resolve": define({ parse: parseIssueResolve, run: runIssueResolve }),
  "issue.reopen": define({ parse: parseReopen, run: runIssueReopen }),
  "workorder.create": define({ parse: parseWorkOrderCreate, run: runWorkOrderCreate }),
  "workorder.transition": define({ parse: parseTransition, run: runTransition }),
  "workorder.reopen": define({ parse: parseReopen, run: runWorkOrderReopen }),
  "inspection.open": define({ parse: parseOpen, run: runOpen }),
  "inspection.answer": define({ parse: parseAnswer, run: runAnswer }),
  "inspection.declare": define({ parse: parseDeclare, run: runDeclare }),
  "inspection.submit": define({ parse: parseSubmit, run: runSubmit, isolation: "repeatable read" }),
  "inspection.review": define({ parse: parseReview, run: runReview }),
  "checklist.saveTemplate": define({ parse: parseTemplate, run: runSaveTemplate }),
  "inspection.observe": define({ parse: parseObserve, run: runObserve }),
  "inspection.confirmUnchanged": define({ parse: parseConfirm, run: runConfirm }),
  "ref.create": define({ parse: parseRefCreate, run: runRefCreate }),
  "ref.update": define({ parse: parseRefUpdate, run: runRefUpdate }),
  "ref.archive": define({ parse: parseRefId, run: runRefArchive }),
  "ref.restore": define({ parse: parseRefId, run: runRefRestore }),
  "transfer.dispatch": define({ parse: parseDispatch, run: runDispatch }),
  "transfer.receive": define({ parse: parseReceive, run: runTransferReceive }),
  "transfer.close": define({ parse: parseFinish, run: runClose }),
  "transfer.cancel": define({ parse: parseFinish, run: runCancel }),
  "transfer.resolve": define({ parse: parseResolve, run: runResolve }),
  "ticket.create": define({ parse: parseTicketCreate, run: runTicketCreate }),
  "ticket.update": define({ parse: parseTicketUpdate, run: runTicketUpdate }),
  "ticket.assign": define({ parse: parseTicketAssign, run: runTicketAssign }),
  "ticket.transition": define({ parse: parseTicketTransition, run: runTicketTransition }),
  "ticket.close": define({ parse: parseTicketEnd, run: runTicketClose }),
  "ticket.reopen": define({ parse: parseTicketEnd, run: runTicketReopen }),
  "ticket.comment": define({ parse: parseTicketComment, run: runTicketComment }),
  "ticket.link": define({ parse: parseTicketLink, run: runTicketLink }),
  "device.approve": define({ parse: parseDeviceApprove, run: runDeviceApprove }),
  "device.revoke": define({ parse: parseDeviceRevoke, run: runDeviceRevoke }),
  "lab.create": define({ parse: parseLabCreate, run: runLabCreate }),
  "lab.update": define({ parse: parseLabUpdate, run: runLabUpdate }),
  "lab.archive": define({ parse: parseId, run: runLabArchive }),
  "lab.restore": define({ parse: parseId, run: runLabRestore }),
  "user.update": define({ parse: parseUserUpdate, run: runUserUpdate }),
  "user.resetPassword": define({ parse: parsePasswordReset, run: runPasswordReset }),
  "user.create": define({ parse: parseUserCreate, run: runUserCreate }),
  "assignment.set": define({ parse: parseAssignmentSet, run: runAssignmentSet }),
  // Deleting an archived thing for good (lib/server/delete.ts): administrators only, never on something in use.
  "item.delete": define({ parse: parseDelete, run: runDelete("item") }),
  "lab.delete": define({ parse: parseDelete, run: runDelete("lab") }),
  "place.delete": define({ parse: parseDelete, run: runDelete("place") }),
  "licence.delete": define({ parse: parseDelete, run: runDelete("licence") }),
  "customField.delete": define({ parse: parseDelete, run: runDelete("customField") }),
  "ref.delete": define({ parse: parseDelete, run: runDelete("ref") }),
};

/**
 * The writes a requester's account may send. Each one checks again, inside itself, that the ticket is the
 * person's own. Any action not named here is refused for a requester before it is even read.
 */
const REQUESTER_ACTIONS = new Set(["ticket.create", "ticket.comment", "ticket.close", "ticket.reopen", "notification.read", "device.approve", "device.revoke"]);

export type MutationRequest = { action: string; requestId: string; payload: unknown };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Runs one write exactly once per (user, request ID).
 *
 * The request row, the change itself, its audit event and the stored result all
 * commit in one transaction. A retry of the same request returns the stored
 * result; a concurrent duplicate waits for the first and then does the same.
 */
/**
 * `guard`, when given, runs first inside the transaction and returns the person to run the change as. Background
 * work uses it to hold its job and to re-read the person's account, so a step is only done by the worker that
 * owns the job, for someone who is still allowed it.
 */
export async function executeMutation(db: Db, actor: Actor, request: MutationRequest, guard?: (tx: Tx) => Promise<Actor>): Promise<Record<string, unknown>> {
  const action = typeof request?.action === "string" ? request.action : "";
  const requestId = typeof request?.requestId === "string" ? request.requestId.toLowerCase() : "";
  const handler = Object.hasOwn(handlers, action) ? handlers[action] : undefined;
  if (!handler) throw validation([{ path: "action", message: "This kind of save is not supported." }]);
  if (!UUID.test(requestId)) throw validation([{ path: "requestId", message: "The save was sent without a request ID." }]);
  if (actor.role === "requester" && !REQUESTER_ACTIONS.has(action)) throw forbidden("Your account is for tickets. It cannot make this change.", "REQUESTER");

  const print = fingerprint(action, request.payload);
  const input = handler.parse(request.payload);

  for (let attempt = 0; ; attempt++) {
  try {
    return await db.transaction(async (tx) => {
      const as = guard ? await guard(tx) : actor;
      if (as.id !== actor.id) throw conflict("MUTATION_CHANGED", "This save changed after it was sent. Start again.");
      const claimed = await tx.execute(sql`
        insert into mutation_requests (actor_id, request_id, action, fingerprint)
        values (${actor.id}, ${requestId}, ${action}, ${print})
        on conflict (actor_id, request_id) do nothing returning 1`);
      if (claimed.rows.length === 0) {
        const earlier = rows<{ fingerprint: string; result: Record<string, unknown> | null }>(
          await tx.execute(sql`select fingerprint, result from mutation_requests where actor_id = ${actor.id} and request_id = ${requestId}`),
        )[0];
        if (!earlier || earlier.fingerprint !== print || !earlier.result) {
          throw conflict("MUTATION_CHANGED", "This save changed after it was sent. Start again.");
        }
        return earlier.result;
      }
      const result = await handler.run(tx, as, input);
      await tx.execute(sql`
        update mutation_requests set result = ${JSON.stringify(result)}::jsonb
        where actor_id = ${actor.id} and request_id = ${requestId}`);
      return result;
    }, handler.isolation ? { isolationLevel: handler.isolation } : undefined);
  } catch (error) {
    if (error instanceof AppError) throw error;
    const pg = pgCode(error);
    // The database stopped this transaction because another one got in its way (a serialization failure
    // or a deadlock). Nothing was saved, so the very same request is simply run again. If it keeps
    // happening the error goes out as an unknown failure, never as "not saved".
    if ((pg.code === "40001" || pg.code === "40P01") && attempt < 5) {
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
