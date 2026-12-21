import { requireEvidence } from "../maintenance/repair-state";
import { sql } from "drizzle-orm";
import { tidyName } from "@/lib/domain/names";
import { isDate, todayIn } from "@/lib/domain/weeks";
import { COMPLETED, NEEDS_REASON, PENDING, REOPEN_TO, TERMINAL, TRANSITIONS } from "@/lib/domain/work-status";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { conflict, notFound, validation, type Issue as FieldIssue } from "../errors";
import { listIssues, listWorkOrders, type Issue, type WorkOrder } from "../maintenance/issues";
import { isUuid } from "../query-helpers";

const text = (value: unknown, max = 500) => (typeof value === "string" ? tidyName(value).slice(0, max) || null : null);
const uuidList = (value: unknown) => (Array.isArray(value) && value.every(isUuid) ? [...new Set(value as string[])] : null);
const stale = (what: string) => conflict("VERSION_CONFLICT", `Someone else changed this ${what}. Review the latest version before saving again.`);

export type Option = { id: string; seed_key: string | null; label: string; archived: boolean };

/** Loads choices and checks every one belongs to the expected list. */
export async function optionsOf(tx: Tx, field: string, ids: string[], path: string, allowArchived: string[] = []): Promise<Option[]> {
  if (ids.length === 0) return [];
  const found = rows<Option & { field: string }>(
    await tx.execute(sql`
      select id, field, seed_key, label, archived_at is not null as archived from ref_options
      where id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`),
  );
  if (found.length !== ids.length || found.some((option) => option.field !== field)) throw validation([{ path, message: "Choose from the list." }]);
  // An archived choice cannot be newly chosen, but one that is already on the record does not block an unrelated change.
  const archived = found.find((option) => option.archived && !allowArchived.includes(option.id));
  if (archived) throw validation([{ path, message: `${archived.label} is archived and cannot be chosen for new records.` }]);
  return found;
}

/** "No Issue" and "No Action Needed" are statements that there is nothing else: they cannot sit beside another choice. */
export function exclusive(chosen: Option[], exclusiveKey: string, path: string) {
  const sole = chosen.find((option) => option.seed_key === exclusiveKey);
  if (sole && chosen.length > 1) throw validation([{ path, message: `${sole.label} cannot be combined with another choice.` }]);
}

type ItemState = { id: string; lab_id: string; quantity: number; tracking: string };
async function itemFor(tx: Tx, actor: Actor, itemId: string): Promise<ItemState> {
  const item = rows<ItemState>(await tx.execute(sql`select id, lab_id, quantity, tracking from items where id = ${itemId} for update`))[0];
  if (!item) throw notFound("That item no longer exists.");
  return item;
}

const event = (tx: Tx, actor: Actor, issueId: string, kind: string, quantity: number | null, note: string | null) =>
  tx.execute(sql`insert into issue_events (issue_id, kind, quantity, note, actor_id) values (${issueId}, ${kind}, ${quantity}, ${note}, ${actor.id})`);
const audit = (tx: Tx, actor: Actor, action: string, entity: string, id: string, labId: string, detail: Record<string, unknown>) =>
  tx.execute(sql`
    insert into audit_events (actor_id, action, entity, entity_id, lab_id, detail) values (${actor.id}, ${action}, ${entity}, ${id}, ${labId}, ${JSON.stringify(detail)}::jsonb)`);
const oneIssue = async (tx: Tx, actor: Actor, id: string) => ({ issue: (await listIssues(tx, actor, { ids: [id] }))[0] as Issue });
const oneOrder = async (tx: Tx, actor: Actor, id: string) => ({ workOrder: (await listWorkOrders(tx, actor, { ids: [id] }))[0] as WorkOrder });

// ---- issue.create -----------------------------------------------------------

export type IssueCreateInput = { itemId: string; summary: string; issueTypeIds: string[]; affectedQuantity: number; firstIdentified: string | null };

export function parseIssueCreate(payload: unknown): IssueCreateInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  const summary = text(source.summary, 300);
  const types = uuidList(source.issueTypeIds);
  if (!isUuid(source.itemId)) issues.push({ path: "itemId", message: "Choose the item this is about." });
  if (!summary) issues.push({ path: "summary", message: "Describe what is wrong." });
  if (!types || types.length === 0) issues.push({ path: "issueTypeIds", message: "Choose at least one issue type." });
  if (!Number.isInteger(source.affectedQuantity) || (source.affectedQuantity as number) < 1) issues.push({ path: "affectedQuantity", message: "Enter how many units are affected, 1 or more." });
  if (source.firstIdentified != null && source.firstIdentified !== "" && !isDate(source.firstIdentified)) issues.push({ path: "firstIdentified", message: "Enter the date it was first noticed." });
  if (issues.length) throw validation(issues);
  return { itemId: source.itemId as string, summary: summary!, issueTypeIds: types!, affectedQuantity: source.affectedQuantity as number, firstIdentified: isDate(source.firstIdentified) ? source.firstIdentified : null };
}

export async function runIssueCreate(tx: Tx, actor: Actor, input: IssueCreateInput) {
  const item = await itemFor(tx, actor, input.itemId);
  const types = await optionsOf(tx, "issue_types", input.issueTypeIds, "issueTypeIds");
  exclusive(types, "issue_types.no_issue", "issueTypeIds");
  if (types.some((option) => option.seed_key === "issue_types.no_issue")) {
    throw validation([{ path: "issueTypeIds", message: "No Issue is a finding, not a problem to track. Record it in the assessment instead." }]);
  }
  if (input.affectedQuantity > item.quantity) {
    throw validation([{ path: "affectedQuantity", message: `This record has ${item.quantity} ${item.quantity === 1 ? "unit" : "units"}. More than that cannot be affected.` }]);
  }
  const today = todayIn();
  const first = input.firstIdentified ?? today;
  if (first > today) throw validation([{ path: "firstIdentified", message: "The date it was first noticed cannot be in the future." }]);
  const created = rows<{ id: string }>(
    await tx.execute(sql`
      insert into issues (item_id, summary, affected_quantity, first_identified, created_by)
      values (${item.id}, ${input.summary}, ${input.affectedQuantity}, ${first}, ${actor.id}) returning id`),
  )[0]!;
  for (const type of types) await tx.execute(sql`insert into issue_type_links (issue_id, option_id) values (${created.id}, ${type.id})`);
  await event(tx, actor, created.id, "raised", input.affectedQuantity, input.summary);
  await audit(tx, actor, "issue.create", "issue", created.id, item.lab_id, { itemId: item.id, affected: input.affectedQuantity });
  return oneIssue(tx, actor, created.id);
}

// ---- issue.resolve / issue.reopen -------------------------------------------

type IssueState = { id: string; item_id: string; lab_id: string; affected_quantity: number; resolved_quantity: number; status: string; version: number };
async function lockIssue(tx: Tx, actor: Actor, id: string, expectedVersion: number): Promise<IssueState> {
  const issue = rows<IssueState>(
    await tx.execute(sql`
      select s.id, s.item_id, i.lab_id, s.affected_quantity, s.resolved_quantity, s.status, s.version
      from issues s join items i on i.id = s.item_id where s.id = ${id} for update of i, s`),
  )[0];
  if (!issue) throw notFound("That issue no longer exists.");
  if (issue.version !== expectedVersion) throw stale("issue");
  return issue;
}

export type IssueResolveInput = { id: string; expectedVersion: number; quantity: number; note: string };
function parseIssueRef(source: Record<string, unknown>, issues: FieldIssue[], what: string) {
  if (!isUuid(source.id)) issues.push({ path: "id", message: `That ${what} no longer exists.` });
  if (!Number.isInteger(source.expectedVersion)) issues.push({ path: "expectedVersion", message: "The page is out of date. Reload and try again." });
}

export function parseIssueResolve(payload: unknown): IssueResolveInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  parseIssueRef(source, issues, "issue");
  const note = text(source.note);
  if (!Number.isInteger(source.quantity) || (source.quantity as number) < 1) issues.push({ path: "quantity", message: "Enter how many units are now resolved, 1 or more." });
  if (!note) issues.push({ path: "note", message: "Say what was done and how it was checked." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, quantity: source.quantity as number, note: note! };
}

/** Records that some or all affected units are resolved. The original number affected is never rewritten. */
export async function runIssueResolve(tx: Tx, actor: Actor, input: IssueResolveInput) {
  const issue = await lockIssue(tx, actor, input.id, input.expectedVersion);
  const outstanding = issue.affected_quantity - issue.resolved_quantity;
  if (issue.status !== "open") throw conflict("ISSUE_RESOLVED", "This issue is already resolved. Reopen it if the problem has come back.");
  if (input.quantity > outstanding) {
    throw conflict("OVER_RESOLUTION", `Only ${outstanding} affected ${outstanding === 1 ? "unit is" : "units are"} still outstanding.`, [{ path: "quantity", message: `Only ${outstanding} still outstanding.` }]);
  }
  const all = input.quantity === outstanding;
  await tx.execute(sql`
    update issues set resolved_quantity = resolved_quantity + ${input.quantity}, status = ${all ? "resolved" : "open"}, resolved_at = ${all ? sql`now()` : sql`null`} where id = ${issue.id}`);
  await event(tx, actor, issue.id, all ? "resolved" : "partly_resolved", input.quantity, input.note);
  await audit(tx, actor, "issue.resolve", "issue", issue.id, issue.lab_id, { quantity: input.quantity, all });
  return oneIssue(tx, actor, issue.id);
}

export type IssueReopenInput = { id: string; expectedVersion: number; note: string };
export function parseReopen(payload: unknown): IssueReopenInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  parseIssueRef(source, issues, "record");
  const note = text(source.note);
  if (!note) issues.push({ path: "note", message: "Say why it is being reopened." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, note: note! };
}

/** The problem came back. The issue keeps its ID, its original date and everything recorded so far. */
export async function runIssueReopen(tx: Tx, actor: Actor, input: IssueReopenInput) {
  const issue = await lockIssue(tx, actor, input.id, input.expectedVersion);
  if (issue.status === "open") throw conflict("ISSUE_OPEN", "This issue is already open.");
  await tx.execute(sql`update issues set status = 'open', resolved_quantity = 0, resolved_at = null where id = ${issue.id}`);
  await event(tx, actor, issue.id, "reopened", issue.affected_quantity, input.note);
  await audit(tx, actor, "issue.reopen", "issue", issue.id, issue.lab_id, { note: input.note });
  return oneIssue(tx, actor, issue.id);
}

/** A fault and the work it requires must either both be recorded or neither. */
export function parseRepairIntake(payload:unknown){
  const s=(payload??{}) as Record<string,unknown>;
  if(!isUuid(s.labId)||!Number.isInteger(s.expectedVersion)){
    throw validation([{path:"itemId",message:"Select the asset again."}]);
  }
  if(typeof s.summary!=="string"||s.summary.trim().length>160){
    throw validation([{path:"summary",message:"Use a short summary of up to 160 characters."}]);
  }
  const issue=parseIssueCreate({itemId:s.itemId,summary:s.summary,issueTypeIds:[s.issueTypeId],affectedQuantity:s.affectedQuantity});
  const order=parseWorkOrderCreate({itemId:issue.itemId,title:issue.summary,priorityId:s.priorityId,requiresTest:true});
  return {itemId:issue.itemId,labId:s.labId,expectedVersion:s.expectedVersion as number,issue,order};
}

export async function runRepairIntake(tx:Tx,actor:Actor,input:ReturnType<typeof parseRepairIntake>){
  const current=await tx.execute(sql`
    select id from items where id=${input.itemId} and lab_id=${input.labId} and version=${input.expectedVersion}
      and archived_at is null and lifecycle='active' and transit_order_id is null and tracking<>'stock'
    for update`);
  if(!current.rowCount)throw conflict("VERSION_CONFLICT","This asset has changed. Select the asset again.");
  const {issue}=await runIssueCreate(tx,actor,input.issue);
  return runWorkOrderCreate(tx,actor,{...input.order,issueId:issue.id});
}

// ---- workorder.create -------------------------------------------------------

export type WorkOrderCreateInput = {
  itemId: string;
  issueId: string | null;
  assessmentId: string | null;
  title: string;
  description: string | null;
  actionIds: string[];
  priorityId: string;
  dueDate: string | null;
  requiresTest: boolean;
};

export function parseWorkOrderCreate(payload: unknown): WorkOrderCreateInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  const title = text(source.title, 160);
  const actions = uuidList(source.actionIds ?? []);
  if (!isUuid(source.itemId)) issues.push({ path: "itemId", message: "Choose the item this work is on." });
  if (!title) issues.push({ path: "title", message: "Give the work a short title." });
  if (!actions) issues.push({ path: "actionIds", message: "Choose actions from the list." });
  if (!isUuid(source.priorityId)) issues.push({ path: "priorityId", message: "Choose a priority." });
  if (source.issueId != null && source.issueId !== "" && !isUuid(source.issueId)) issues.push({ path: "issueId", message: "Choose an issue from the list." });
  if (source.assessmentId != null && source.assessmentId !== "" && !isUuid(source.assessmentId)) issues.push({ path: "assessmentId", message: "That assessment no longer exists." });
  // Nothing new is written to a work order's owner: there are no staff accounts to give it to. An owner recorded
  // before stays shown. Who will do the work goes in the description.
  if (source.ownerId != null && source.ownerId !== "") issues.push({ path: "ownerId", message: "A work order no longer has an owner chosen from a list. Write who will do it in the description." });
  if (source.dueDate != null && source.dueDate !== "" && !isDate(source.dueDate)) issues.push({ path: "dueDate", message: "Enter the due date." });
  if (issues.length) throw validation(issues);
  return {
    itemId: source.itemId as string,
    issueId: isUuid(source.issueId) ? source.issueId : null,
    assessmentId: isUuid(source.assessmentId) ? source.assessmentId : null,
    title: title!,
    description: text(source.description, 2000),
    actionIds: actions!,
    priorityId: source.priorityId as string,
    dueDate: isDate(source.dueDate) ? source.dueDate : null,
    requiresTest: source.requiresTest === true,
  };
}

export async function runWorkOrderCreate(tx: Tx, actor: Actor, input: WorkOrderCreateInput, scheduleId: string | null = null) {
  const item = await itemFor(tx, actor, input.itemId);
  const actions = await optionsOf(tx, "required_actions", input.actionIds, "actionIds");
  exclusive(actions, "required_actions.no_action_needed", "actionIds");
  if (actions.some((option) => option.seed_key === "required_actions.no_action_needed")) {
    throw validation([{ path: "actionIds", message: "No Action Needed means there is no work to order." }]);
  }
  await optionsOf(tx, "priority", [input.priorityId], "priorityId");
  if (input.issueId) {
    const linked = rows<{ item_id: string }>(await tx.execute(sql`select item_id from issues where id = ${input.issueId}`))[0];
    if (!linked || linked.item_id !== item.id) throw validation([{ path: "issueId", message: "Choose an issue recorded against this item." }]);
  }
  if (input.assessmentId) {
    const source = rows<{ item_id: string }>(await tx.execute(sql`select item_id from assessments where id = ${input.assessmentId}`))[0];
    if (!source || source.item_id !== item.id) throw validation([{ path: "assessmentId", message: "Choose an assessment of this item." }]);
  }
  const pending = rows<{ id: string }>(await tx.execute(sql`select id from ref_options where seed_key = ${PENDING}`))[0]!;
  const created = rows<{ id: string }>(
    await tx.execute(sql`
      insert into work_orders (item_id, issue_id, assessment_id, title, description, priority_id, status_id, due_date, requires_test, created_by, schedule_id)
      values (${item.id}, ${input.issueId}, ${input.assessmentId}, ${input.title}, ${input.description}, ${input.priorityId}, ${pending.id}, ${input.dueDate}, ${input.requiresTest}, ${actor.id}, ${scheduleId})
      returning id`),
  )[0]!;
  for (const action of actions) await tx.execute(sql`insert into work_order_actions (work_order_id, option_id) values (${created.id}, ${action.id})`);
  await tx.execute(sql`insert into work_order_events (work_order_id, to_status_id, note, actor_id) values (${created.id}, ${pending.id}, ${input.title}, ${actor.id})`);
  await audit(tx, actor, "workorder.create", "workorder", created.id, item.lab_id, { itemId: item.id, title: input.title });
  return oneOrder(tx, actor, created.id);
}

// ---- workorder.transition / workorder.reopen --------------------------------

type OrderState = {
  repair_cycle: number; item_kind: string;
  item_id: string; down: boolean; test_passed: boolean | null;
  id: string; lab_id: string; status_id: string; status_key: string | null; requires_test: boolean; test_result: string | null;
  outcome: string | null; completion_note: string | null; completed_by: string | null; completed_at: string | null; version: number;
};
export async function lockOrder(tx: Tx, actor: Actor, id: string, expectedVersion: number): Promise<OrderState> {
  const order = rows<OrderState>(
    await tx.execute(sql`
      select w.id, w.item_id, w.repair_cycle, i.kind as item_kind, w.downtime_since is not null as down, w.test_passed, i.lab_id, w.status_id, st.seed_key as status_key, w.requires_test, w.test_result, w.outcome, w.completion_note,
        w.completed_by, to_char(w.completed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as completed_at, w.version
      from work_orders w join items i on i.id = w.item_id join ref_options st on st.id = w.status_id where w.id = ${id} for update of i, w`),
  )[0];
  if (!order) throw notFound("That work order no longer exists.");
  if (order.version !== expectedVersion) throw stale("work order");
  return order;
}

export type TransitionInput = { id: string; expectedVersion: number; to: string; note: string | null; outcome: string | null; testResult: string | null };

export function parseTransition(payload: unknown): TransitionInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: FieldIssue[] = [];
  parseIssueRef(source, issues, "work order");
  if (typeof source.to !== "string" || !/^work_status\.[a-z_]+$/.test(source.to)) issues.push({ path: "to", message: "Choose the next status." });
  if (issues.length) throw validation(issues);
  return { id: source.id as string, expectedVersion: source.expectedVersion as number, to: source.to as string, note: text(source.note), outcome: text(source.outcome), testResult: text(source.testResult, 1000) };
}

/**
 * Moves a work order to its next status under the transition map. Finishing a work order records
 * that its own scope is done; it never changes the item's condition or resolves an issue by itself.
 */
export async function runTransition(tx: Tx, actor: Actor, input: TransitionInput, hosted = false) {
  const order = await lockOrder(tx, actor, input.id, input.expectedVersion);
  const allowed = order.status_key ? (TRANSITIONS[order.status_key] ?? []) : [];
  if (!allowed.includes(input.to)) {
    throw conflict(
      "TRANSITION_NOT_ALLOWED",
      order.status_key && TERMINAL.includes(order.status_key)
        ? "This work order is finished. Reopen it, with a reason, to work on it again."
        : "That step is not allowed from the current status.",
    );
  }
  const target = rows<{ id: string }>(await tx.execute(sql`select id from ref_options where seed_key = ${input.to} and archived_at is null`))[0];
  if (!target) throw validation([{ path: "to", message: "That status is not available." }]);

  const issues: FieldIssue[] = [];
  if (NEEDS_REASON.includes(input.to) && !input.note) {
    issues.push({ path: "note", message: input.to.endsWith("waiting_for_parts") ? "Say which parts it is waiting for." : input.to.endsWith("waiting_for_approval") ? "Say whose approval it is waiting for." : "Give the reason." });
  }
  // A free-text entry cannot replace a recorded pass/fail check.
  if (order.test_passed !== null && input.testResult && input.testResult !== order.test_result) {
    issues.push({ path: "testResult", message: "Record a new service test to change this result." });
  }
  const testResult = input.testResult ?? order.test_result;
  if (input.to === COMPLETED && order.down && order.test_passed === null) {
    issues.push({ path: "testResult", message: "Record the service test as passed or failed before completing this repair." });
  }
  if (input.to === COMPLETED) {
    if (!input.note) issues.push({ path: "note", message: "Say what was done." });
    if (!input.outcome) issues.push({ path: "outcome", message: "Record the outcome, for example Repaired, or Found beyond repair." });
    if (!order.down && order.requires_test && !testResult) issues.push({ path: "testResult", message: "This work needs a test result before it can be completed." });
  }
  if (issues.length) throw validation(issues);

  const done = input.to === COMPLETED;
  if (hosted && done) {
    if (!order.down || order.status_key !== "work_status.under_testing") throw conflict("TEST_REQUIRED","Enter testing before completing a repair.");
    await requireEvidence(tx,order.id,order.lab_id,actor.id,false);
  }
  await tx.execute(sql`
    update work_orders set status_id = ${target.id},
      hold_reason = ${NEEDS_REASON.includes(input.to) ? input.note : null},
      test_result = ${testResult},
      outcome = ${done ? input.outcome : sql`outcome`},
      completion_note = ${done ? input.note : sql`completion_note`},
      completed_by = ${done ? actor.id : sql`completed_by`},
      completed_at = ${done ? sql`now()` : sql`completed_at`}
    where id = ${order.id}`);
  await tx.execute(sql`
    insert into work_order_events (work_order_id, from_status_id, to_status_id, note, actor_id) values (${order.id}, ${order.status_id}, ${target.id}, ${input.note}, ${actor.id})`);
  await audit(tx, actor, "workorder.transition", "workorder", order.id, order.lab_id, { to: input.to });
  return oneOrder(tx, actor, order.id);
}

/** Takes a completed order back to In Progress, or a cancelled one back to Pending. Always with a reason. */
export async function runWorkOrderReopen(tx: Tx, actor: Actor, input: IssueReopenInput) {
  const order = await lockOrder(tx, actor, input.id, input.expectedVersion);
  const to = order.status_key ? REOPEN_TO[order.status_key] : undefined;
  if (!to) throw conflict("NOT_FINISHED", "Only a completed or cancelled work order can be reopened.");
  const target = rows<{ id: string }>(await tx.execute(sql`select id from ref_options where seed_key = ${to}`))[0]!;
  // What was recorded when it was finished belongs to that cycle. It is kept in the history and the audit
  // trail, and cleared from the order so it cannot stand in for a new test or a new outcome.
  const earlier = [order.outcome && `outcome: ${order.outcome}`, order.test_result && `test result: ${order.test_result}`, order.completion_note && `what was done: ${order.completion_note}`].filter(Boolean);
  await tx.execute(sql`
    update work_orders set repair_cycle = repair_cycle + 1, status_id = ${target.id}, hold_reason = null, test_result = null, test_passed = null, outcome = null, completion_note = null, completed_by = null, completed_at = null
    where id = ${order.id}`);
  await tx.execute(sql`
    insert into work_order_events (work_order_id, from_status_id, to_status_id, note, actor_id)
    values (${order.id}, ${order.status_id}, ${target.id}, ${`Reopened: ${input.note}${earlier.length ? ` (earlier ${earlier.join("; ")})` : ""}`.slice(0, 4000)}, ${actor.id})`);
  await audit(tx, actor, "workorder.reopen", "workorder", order.id, order.lab_id, {
    note: input.note,
    previous: { outcome: order.outcome, testResult: order.test_result, completionNote: order.completion_note, completedBy: order.completed_by, completedAt: order.completed_at },
  });
  return oneOrder(tx, actor, order.id);
}
