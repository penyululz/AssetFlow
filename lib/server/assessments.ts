import { sql, type SQL } from "drizzle-orm";
import type { Actor } from "./auth";
import { rows, type Tx } from "./db";
import { notFound } from "./errors";
import { requireLabRead } from "./inventory";

export type AssessmentGroup = {
  quantity: number;
  /** Null when not recorded. Nothing is assumed to be working or in good condition. */
  functional: string | null;
  functionalId: string | null;
  functionalKey: string | null;
  physical: string | null;
  physicalId: string | null;
  physicalKey: string | null;
  note: string | null;
};

export type Assessment = {
  id: string;
  chainId: string;
  ref: string;
  revision: number;
  /** False for a revision that a later amendment replaced. */
  current: boolean;
  itemId: string;
  inspectionId: string | null;
  assessedAt: string;
  assessor: string;
  scope: string | null;
  notes: string | null;
  recommendation: string | null;
  recommendationId: string | null;
  groups: AssessmentGroup[];
  actions: { id: string; label: string; key: string | null }[];
  issueTypes: { id: string; label: string; key: string | null; evidence: "suspected" | "confirmed" | null }[];
  amendReason: string | null;
  /** How many units the record held when this was assessed; group counts are out of this number. Null for older assessments. */
  assessedQuantity: number | null;
  recordedAt: string;
  /** Work orders raised from this assessment (any revision of it). */
  workOrders: string[];
  /** Photos and documents attached as evidence. They belong to the assessment through all its revisions. */
  attachments: Attachment[];
};
export type Attachment = { id: string; fileId: string; name: string; mime: string; size: number; caption: string | null; addedBy: string; addedAt: string };

const iso = (column: string) => sql.raw(`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);

type Row = Omit<Assessment, "groups" | "actions" | "issueTypes" | "workOrders" | "recommendation" | "attachments"> & { labels: Record<string, string>; recommendationNow: string | null };

/** Loads assessments with their groups and findings. Labels are the ones stored with the revision, so a later rename does not rewrite history. */
async function load(tx: Tx, where: SQL, order: SQL): Promise<Assessment[]> {
  const found = rows<Row>(
    await tx.execute(sql`
      select a.id, a.chain_id as "chainId", 'ASM-' || lpad(a.number::text, greatest(5, length(a.number::text)), '0') as ref, a.revision, a.superseded_at is null as current,
        a.item_id as "itemId", a.inspection_id as "inspectionId", ${iso("a.assessed_at")} as "assessedAt", u.name as assessor, a.scope, a.notes,
        a.recommendation_id as "recommendationId", r.label as "recommendationNow", a.labels, a.amend_reason as "amendReason", a.assessed_quantity as "assessedQuantity", ${iso("a.created_at")} as "recordedAt"
      from assessments a join users u on u.id = a.assessor_id left join ref_options r on r.id = a.recommendation_id
      where ${where} ${order}`),
  );
  if (found.length === 0) return [];
  const ids = sql`(${sql.join(found.map((entry) => sql`${entry.id}::uuid`), sql`, `)})`;
  const groups = rows<AssessmentGroup & { assessmentId: string }>(
    await tx.execute(sql`
      select g.assessment_id as "assessmentId", g.quantity, g.note,
        g.functional_condition_id as "functionalId", f.label as functional, f.seed_key as "functionalKey",
        g.physical_condition_id as "physicalId", p.label as physical, p.seed_key as "physicalKey"
      from assessment_groups g left join ref_options f on f.id = g.functional_condition_id left join ref_options p on p.id = g.physical_condition_id
      where g.assessment_id in ${ids} order by g.sort_order, g.id`),
  );
  const findings = rows<{ assessmentId: string; id: string; field: string; label: string; key: string | null; evidence: "suspected" | "confirmed" | null }>(
    await tx.execute(sql`
      select x.assessment_id as "assessmentId", o.id, o.field, o.label, o.seed_key as key, x.evidence
      from assessment_findings x join ref_options o on o.id = x.option_id where x.assessment_id in ${ids} order by o.sort_order`),
  );
  const chains = sql`(${sql.join([...new Set(found.map((entry) => entry.chainId))].map((id) => sql`${id}::uuid`), sql`, `)})`;
  const orders = rows<{ chainId: string; ref: string }>(
    await tx.execute(sql`
      select a.chain_id as "chainId", 'WO-' || lpad(w.number::text, greatest(5, length(w.number::text)), '0') as ref
      from work_orders w join assessments a on a.id = w.assessment_id where a.chain_id in ${chains} order by w.number`),
  );
  const attachments = rows<Attachment & { chainId: string }>(
    await tx.execute(sql`
      select x.chain_id as "chainId", x.id, x.file_id as "fileId", f.name, f.mime, f.size, x.caption, u.name as "addedBy", ${iso("x.added_at")} as "addedAt"
      from assessment_attachments x join files f on f.id = x.file_id join users u on u.id = x.added_by
      where x.chain_id in ${chains} and x.removed_at is null order by x.added_at, x.id`),
  );
  return found.map(({ labels, recommendationNow, ...entry }) => {
    const label = (id: string | null, now: string | null) => (id ? (labels[id] ?? now) : null);
    return {
      ...entry,
      recommendation: label(entry.recommendationId, recommendationNow),
      groups: groups
        .filter((group) => group.assessmentId === entry.id)
        .map(({ assessmentId: _assessmentId, ...group }) => ({ ...group, functional: label(group.functionalId, group.functional), physical: label(group.physicalId, group.physical) })),
      actions: findings.filter((finding) => finding.assessmentId === entry.id && finding.field === "required_actions").map((finding) => ({ id: finding.id, label: labels[finding.id] ?? finding.label, key: finding.key })),
      issueTypes: findings
        .filter((finding) => finding.assessmentId === entry.id && finding.field === "issue_types")
        .map((finding) => ({ id: finding.id, label: labels[finding.id] ?? finding.label, key: finding.key, evidence: finding.evidence })),
      workOrders: orders.filter((order) => order.chainId === entry.chainId).map((order) => order.ref),
      attachments: attachments.filter((attachment) => attachment.chainId === entry.chainId).map(({ chainId: _chainId, ...attachment }) => attachment),
    };
  });
}

/**
 * The order that decides which assessment is "the latest": the time it was made, then the time it was
 * recorded, then its id, so two assessments at the same minute always come out the same way round.
 */
const LATEST_FIRST = sql`order by a.assessed_at desc, a.created_at desc, a.id desc`;

/** Every assessment of an item, latest first. With `history`, superseded revisions are included after their current one. */
export async function listAssessments(tx: Tx, actor: Actor, itemId: string, options: { history?: boolean } = {}): Promise<Assessment[]> {
  const item = rows<{ lab_id: string }>(await tx.execute(sql`select lab_id from items where id = ${itemId}`))[0];
  if (!item) throw notFound("That item no longer exists.");
  await requireLabRead(tx, actor, item.lab_id);
  return load(tx, sql`a.item_id = ${itemId} ${options.history ? sql`` : sql`and a.superseded_at is null`}`, sql`order by a.assessed_at desc, a.created_at desc, a.revision desc, a.id desc`);
}

/** One assessment revision, without a permission check: for use inside a write that has already checked. */
export async function readAssessment(tx: Tx, id: string): Promise<Assessment> {
  const found = (await load(tx, sql`a.id = ${id}`, sql``))[0];
  if (!found) throw notFound("That assessment no longer exists.");
  return found;
}

/**
 * The latest applicable assessment of each item: the current revision with the latest assessment time
 * that is not after `asOf` (a YYYY-MM-DD date in Malaysia time; today when omitted). Condition, findings
 * and recommendation therefore always come from one and the same assessment.
 */
export async function latestAssessments(tx: Tx, itemIds: string[], asOf?: string): Promise<Map<string, Assessment>> {
  const ids = itemIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (ids.length === 0) return new Map();
  const cutoff = asOf ? sql`and (a.assessed_at at time zone 'Asia/Kuala_Lumpur')::date <= ${asOf}::date` : sql``;
  const picked = rows<{ id: string }>(
    await tx.execute(sql`
      select distinct on (a.item_id) a.id from assessments a
      where a.item_id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}) and a.superseded_at is null ${cutoff}
      order by a.item_id, a.assessed_at desc, a.created_at desc, a.id desc`),
  );
  if (picked.length === 0) return new Map();
  const found = await load(tx, sql`a.id in (${sql.join(picked.map((entry) => sql`${entry.id}::uuid`), sql`, `)})`, LATEST_FIRST);
  return new Map(found.map((entry) => [entry.itemId, entry]));
}