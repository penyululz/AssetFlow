/**
 * How the words in a workbook's columns become this system's own choices.
 *
 * A workbook says "No power" and "Technical inspection"; the system has an Issue Type list and an Actions
 * list that an administrator can rename and extend. The rule, in order:
 *   1. the text is the label of a choice in use (ignoring case and punctuation): that choice;
 *   2. the text is one of the fixed phrases of the labs' older workbooks, listed below: its equivalent;
 *   3. otherwise nothing is guessed. A fault becomes "Unknown Issue" with the workbook's words kept in its
 *      summary; an action becomes a work order with the workbook's words as its title and no action chosen.
 * The import shows every one of these before anything is saved.
 */
import { sql } from "drizzle-orm";
import { rows, type Db } from "./db";

const key = (text: string | null | undefined) => (text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export type Choice = { id: string; seedKey: string | null; label: string };
export type Lists = { issueTypes: Choice[]; actions: Choice[]; priorities: Choice[]; productTypes: Choice[]; people: { id: string; name: string; login: string }[] };

export async function loadLists(db: Db): Promise<Lists> {
  const options = rows<{ id: string; field: string; seed_key: string | null; label: string }>(
    await db.execute(sql`select id, field, seed_key, label from ref_options where field in ('issue_types', 'required_actions', 'priority', 'product_type') and archived_at is null order by field, sort_order, label`),
  );
  const of = (field: string) => options.filter((option) => option.field === field).map((option) => ({ id: option.id, seedKey: option.seed_key, label: option.label }));
  const people = rows<{ id: string; name: string; login: string }>(await db.execute(sql`select id, name, login from users where active order by name`));
  return { issueTypes: of("issue_types"), actions: of("required_actions"), priorities: of("priority"), productTypes: of("product_type"), people };
}

/** The fixed phrases of the labs' older workbooks. `null` for a fault: it is not a problem with the item (it asks for a test). */
const FAULTS: Record<string, string | null> = {
  "no power": "issue_types.power_issue",
  "power outlet": "issue_types.power_issue",
  "display no image": "issue_types.display_issue",
  "screen damage": "issue_types.physical_damage",
  "battery depleted missing": "issue_types.battery_issue",
  "missing component accessory": "issue_types.missing_accessories",
  "requires functional test": null,
};
const IMPLIED_ACTION: Record<string, string> = { "requires functional test": "required_actions.needs_testing" };
const ACTIONS: Record<string, string> = {
  "technical inspection": "required_actions.needs_inspection",
  "functional test": "required_actions.needs_testing",
  repair: "required_actions.needs_repair",
  "purchase required": "required_actions.missing_parts",
  replace: "required_actions.needs_replacement",
  clean: "required_actions.needs_cleaning",
  dispose: "required_actions.needs_disposal",
};

const byLabel = (list: Choice[], text: string) => list.find((choice) => key(choice.label) === key(text)) ?? list.find((choice) => key(choice.label) === `needs ${key(text)}`);
const bySeed = (list: Choice[], seedKey: string | null | undefined) => (seedKey ? list.find((choice) => choice.seedKey === seedKey) : undefined);
const none = (choice: Choice | undefined, seedKey: string) => (choice?.seedKey === seedKey ? undefined : choice);

export type Mapped = {
  /** The issue type the fault will be recorded as; null when the row reports no problem with the item. */
  issueType: Choice | null;
  /** True when the fault's words matched nothing and it is recorded as Unknown Issue. */
  unknownFault: boolean;
  /** The action chosen on the work order; null when the workbook's words matched none (they are still its title). */
  action: Choice | null;
  /** The work order's title; null when the row asks for no work. */
  workTitle: string | null;
  priority: Choice | null;
  owner: { id: string; name: string } | null;
  /** The workbook says this has been dealt with: nothing is raised for it. */
  resolved: boolean;
};

export function mapRow(row: { fault: string | null; action: string | null; owner: string | null; status: string | null; priority: string | null }, lists: Lists): Mapped {
  const fault = key(row.fault);
  let issueType: Choice | null = null;
  let unknownFault = false;
  if (row.fault) {
    const exact = none(byLabel(lists.issueTypes, row.fault), "issue_types.no_issue");
    if (exact) issueType = exact;
    else if (fault in FAULTS) issueType = bySeed(lists.issueTypes, FAULTS[fault]) ?? null;
    else {
      issueType = bySeed(lists.issueTypes, "issue_types.unknown_issue") ?? null;
      unknownFault = true;
    }
  }
  const stated = row.action ? none(byLabel(lists.actions, row.action) ?? bySeed(lists.actions, ACTIONS[key(row.action)]), "required_actions.no_action_needed") : undefined;
  const implied = bySeed(lists.actions, IMPLIED_ACTION[fault]);
  const action = stated ?? implied ?? null;
  const workTitle = row.action ? row.action.slice(0, 160) : implied ? implied.label : null;
  const person = row.owner ? lists.people.find((one) => key(one.name) === key(row.owner) || key(one.login) === key(row.owner)) : undefined;
  return {
    issueType,
    unknownFault,
    action,
    workTitle,
    priority: (row.priority ? byLabel(lists.priorities, row.priority) : undefined) ?? bySeed(lists.priorities, "priority.medium") ?? null,
    owner: person ? { id: person.id, name: person.name } : null,
    resolved: ["resolved", "closed", "completed", "done", "fixed"].includes(key(row.status)),
  };
}

export const productTypeOf = (text: string | null, lists: Lists) => (text ? (byLabel(lists.productTypes, text) ?? null) : null);
