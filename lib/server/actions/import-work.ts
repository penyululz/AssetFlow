/**
 * import.ensureWork: the one step by which an import raises the problem a workbook row reports, and the
 * work it asks for.
 *
 * Looking and making happen in one transaction with the item locked, so importing the same workbook twice,
 * or two weeks that both mention the same fault, never raises it twice:
 *  - a problem is the same problem if the item already has an OPEN issue of exactly the same issue types.
 *    It keeps its identity and its original date however many weekly tabs mention it;
 *  - work is the same work if the item already has an unfinished work order with the same title FOR THAT
 *    SAME PROBLEM (or, for work that reports no problem, one that is linked to none). The same title under a
 *    different problem is different work.
 * What is found is left exactly as it is. Nothing is resolved, closed or reassigned by an import.
 */
import { sql } from "drizzle-orm";
import { TERMINAL } from "@/lib/domain/work-status";
import { requireAdministrator } from "../access";
import type { Actor } from "../auth";
import { rows, type Tx } from "../db";
import { notFound, validation } from "../errors";
import { parseIssueCreate, parseWorkOrderCreate, runIssueCreate, runWorkOrderCreate, type IssueCreateInput, type WorkOrderCreateInput } from "./issues";

export type EnsureWorkInput = { itemId: string; issue: IssueCreateInput | null; work: WorkOrderCreateInput | null };
export type EnsureWorkResult = { issueId: string | null; issueCreated: boolean; workOrderId: string | null; workCreated: boolean };

export function parseEnsureWork(payload: unknown): EnsureWorkInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  if (typeof source.itemId !== "string" || !/^[0-9a-f-]{36}$/i.test(source.itemId) || (!source.issue && !source.work)) throw validation([{ path: "itemId", message: "The import step is incomplete." }]);
  return {
    itemId: source.itemId,
    issue: source.issue ? parseIssueCreate({ ...(source.issue as Record<string, unknown>), itemId: source.itemId }) : null,
    work: source.work ? parseWorkOrderCreate({ ...(source.work as Record<string, unknown>), itemId: source.itemId, issueId: null, assessmentId: null }) : null,
  };
}

export async function runEnsureWork(tx: Tx, actor: Actor, input: EnsureWorkInput): Promise<EnsureWorkResult> {
  requireAdministrator(actor, "import a workbook");
  // Held to the end of the transaction: nothing else can raise an issue or work on this item in between.
  if (!rows(await tx.execute(sql`select id from items where id = ${input.itemId} for update`))[0]) throw notFound("That item no longer exists.");
  const result: EnsureWorkResult = { issueId: null, issueCreated: false, workOrderId: null, workCreated: false };

  if (input.issue) {
    const wanted = [...input.issue.issueTypeIds].sort().join(",");
    const open = rows<{ id: string; types: string }>(
      await tx.execute(sql`
        select s.id, string_agg(l.option_id::text, ',' order by l.option_id::text) as types
        from issues s join issue_type_links l on l.issue_id = s.id
        where s.item_id = ${input.itemId} and s.status = 'open' group by s.id, s.number order by s.number`),
    ).find((issue) => issue.types === wanted);
    if (open) result.issueId = open.id;
    else {
      result.issueId = (await runIssueCreate(tx, actor, input.issue)).issue.id;
      result.issueCreated = true;
    }
  }

  if (input.work) {
    const unfinished = rows<{ id: string }>(
      await tx.execute(sql`
        select w.id from work_orders w join ref_options s on s.id = w.status_id
        where w.item_id = ${input.itemId} and lower(w.title) = lower(${input.work.title})
          and w.issue_id is not distinct from ${result.issueId}::uuid
          and (s.seed_key is null or s.seed_key not in (${sql.join(TERMINAL.map((key) => sql`${key}`), sql`, `)}))
        order by w.number limit 1`),
    )[0];
    if (unfinished) result.workOrderId = unfinished.id;
    else {
      result.workOrderId = (await runWorkOrderCreate(tx, actor, { ...input.work, issueId: result.issueId })).workOrder.id;
      result.workCreated = true;
    }
  }
  return result;
}
