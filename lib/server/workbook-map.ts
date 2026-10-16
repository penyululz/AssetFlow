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
  /** More than one person has the owner's name, so none was chosen. */
  ownerAmbiguous: boolean;
  /** The workbook says this has been dealt with: nothing is raised for it. */
  resolved: boolean;
  /**
   * Why what the row reports cannot be raised although it reports something: a choice the mapping needs
   * (the equivalent issue type, Unknown Issue, or a priority) has been archived. Said, never dropped quietly.
   */
  unavailable: string | null;
};

const text = (value: string | null | undefined) => (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();

export function mapRow(row: { fault: string | null; action: string | null; owner: string | null; status: string | null; priority: string | null }, lists: Lists): Mapped {
  const fault = key(row.fault);
  let issueType: Choice | null = null;
  let unknownFault = false;
  let unavailable: string | null = null;
  if (row.fault) {
    const exact = byLabel(lists.issueTypes, row.fault);
    // "No Issue", whatever an administrator has renamed it to, is the statement that there is no problem: it is
    // recognised by what it is, not by its words, and is never turned into an unknown problem.
    if (exact) issueType = exact.seedKey === "issue_types.no_issue" ? null : exact;
    else if (fault in FAULTS) {
      issueType = bySeed(lists.issueTypes, FAULTS[fault]) ?? null;
      if (FAULTS[fault] && !issueType) unavailable = `the issue type that "${row.fault}" stands for is archived`;
    } else {
      issueType = bySeed(lists.issueTypes, "issue_types.unknown_issue") ?? null;
      unknownFault = Boolean(issueType);
      if (!issueType) unavailable = `"${row.fault}" matches no issue type, and Unknown Issue is archived`;
    }
  }
  const stated = row.action ? (byLabel(lists.actions, row.action) ?? bySeed(lists.actions, ACTIONS[key(row.action)])) : undefined;
  // Likewise "No Action Needed" under any name: no work is asked for.
  const noAction = stated?.seedKey === "required_actions.no_action_needed";
  const implied = bySeed(lists.actions, IMPLIED_ACTION[fault]);
  const action = noAction ? null : (stated ?? implied ?? null);
  const workTitle = noAction ? null : row.action ? row.action.slice(0, 160) : implied ? implied.label : null;
  const priority = (row.priority ? byLabel(lists.priorities, row.priority) : undefined) ?? bySeed(lists.priorities, "priority.medium") ?? null;
  if (workTitle && !priority && !unavailable) unavailable = row.priority ? `"${row.priority}" is not a priority, and Medium is archived` : "it gives no priority, and Medium is archived";
  // The owner: the person with exactly that login; otherwise the one person with exactly that name. Two people
  // with the name: nobody is chosen.
  let owner: Mapped["owner"] = null;
  let ownerAmbiguous = false;
  if (row.owner) {
    const login = lists.people.find((one) => text(one.login) === text(row.owner));
    const named = lists.people.filter((one) => text(one.name) === text(row.owner));
    if (login) owner = { id: login.id, name: login.name };
    else if (named.length === 1) owner = { id: named[0]!.id, name: named[0]!.name };
    else ownerAmbiguous = named.length > 1;
  }
  return { issueType, unknownFault, action, workTitle, priority, owner, ownerAmbiguous, resolved: ["resolved", "closed", "completed", "done", "fixed"].includes(key(row.status)), unavailable };
}

/**
 * Equipment-type words of the labs' own workbooks that stand for exactly one product type. Group words such as
 * Cable, Network device, Hand tool or Power accessory each cover several types, so they are not listed here.
 */
const TYPES: Record<string, string> = {
  "pc desktop": "product_type.computing.desktop_computer",
  "desktop pc": "product_type.computing.desktop_computer",
  desktop: "product_type.computing.desktop_computer",
  pc: "product_type.computing.desktop_computer",
  notebook: "product_type.computing.laptop",
  "laptop computer": "product_type.computing.laptop",
  switch: "product_type.networking.network_switch",
  "access point": "product_type.networking.wireless_access_point",
};

/**
 * The product type a register row's item is given, and what decided it. In order:
 *   1. the equipment type is the label of a product type in use;
 *   2. the equipment type is one of the workbooks' own words listed above;
 *   3. the item's own name is exactly the label of a product type (a "Router" listed under "Network device").
 * Otherwise none: nothing is guessed from part of a name. The import preview shows the result for every item.
 */
export function productTypeOf(text: string | null, lists: Lists, itemName: string | null = null): { choice: Choice; by: "type" | "name" } | null {
  const stated = text ? (lists.productTypes.find((choice) => key(choice.label) === key(text)) ?? bySeed(lists.productTypes, TYPES[key(text)])) : undefined;
  if (stated) return { choice: stated, by: "type" };
  const named = itemName ? lists.productTypes.find((choice) => key(choice.label) === key(itemName)) : undefined;
  return named ? { choice: named, by: "name" } : null;
}
