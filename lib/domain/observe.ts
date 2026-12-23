import type { Condition, Presence } from "@/lib/client/types";

/** What a person has entered so far for some units of an item. An empty string is a question they have not answered. */
export type ObservedDraft = { quantity: number; presence: Presence | ""; condition: Condition | ""; note: string };

export const blankGroup = (quantity: number): ObservedDraft => ({ quantity, presence: "", condition: "", note: "" });

/** An unchecked item starts unanswered. Only units the loan records already account for are filled in. */
export function firstGroups(quantity: number, checkedOut: number): ObservedDraft[] {
  const out = Math.min(checkedOut, quantity);
  return [
    ...(quantity - out > 0 ? [blankGroup(quantity - out)] : []),
    ...(out > 0 ? [{ quantity: out, presence: "loaned" as const, condition: "not_tested" as const, note: "" }] : []),
  ];
}

/**
 * One change to a group, with only what must follow from it: a unit whose working state was seen is here, and a unit
 * that is not here was not tested unless the person says otherwise. A missing unit can never have been tested.
 */
export function choose(group: ObservedDraft, change: Partial<ObservedDraft>): ObservedDraft {
  const next = { ...group, ...change };
  if (next.presence === "missing") next.condition = "not_tested";
  else if (next.condition === "" && next.presence !== "" && next.presence !== "present") next.condition = "not_tested";
  else if (next.presence === "" && next.condition !== "" && next.condition !== "not_tested") next.presence = "present";
  return next;
}

/** True once every group says where the units are and how they work. */
export const answered = (groups: ObservedDraft[]) => groups.length > 0 && groups.every((group) => group.presence !== "" && group.condition !== "");
