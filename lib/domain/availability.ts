/**
 * Availability is a summary worked out from recorded facts. It is never typed in and never assumed:
 * an item that has not been assessed has no availability, it is not "Available".
 *
 * Facts used, in this order: the item's lifecycle, whether it is in transit, work that is under way on
 * it, where it is kept, and its current condition (the newer of its weekly check and its latest assessment).
 * "In Use" comes from checkouts: it is shown when every unit is checked out. Units that are checked out also
 * count as accounted for, so lending part of a working group leaves it Available. "In Storage" comes from the
 * item being recorded as kept in a store room.
 */
export const AVAILABILITY = {
  available: "Available",
  in_use: "In Use",
  limited_use: "Limited Use",
  out_of_service: "Out of Service",
  under_maintenance: "Under Maintenance",
  in_storage: "In Storage",
  missing: "Missing",
  disposed: "Disposed",
} as const;
export type AvailabilityKey = keyof typeof AVAILABILITY;

export type AvailabilityFacts = {
  lifecycle: "active" | "retired" | "disposed" | "lost";
  inTransit: boolean;
  quantity: number;
  /** Work orders on the item that are being worked on, tested or waiting for parts. */
  activeWork: number;
  /** Units in someone's hands. Omitted means none. */
  checkedOut?: number;
  /** True when the item is recorded as kept in a store room. Omitted means it is not. */
  inStorage?: boolean;
  /** False when the number of units in the record has changed since the latest assessment. Omitted means it has not. */
  matchesPool?: boolean;
  /** Groups of the latest assessment, or null when the item has never been assessed. */
  groups: { quantity: number; functionalKey: string | null }[] | null;
  /** Where the groups came from, for example "the weekly check on 12-Dec-2026". Omitted means "the latest assessment". */
  source?: string;
};

export type Availability = { key: AvailabilityKey | null; label: string; reason: string };

const of = (key: AvailabilityKey, reason: string): Availability => ({ key, label: AVAILABILITY[key], reason });
const unknown = (reason: string): Availability => ({ key: null, label: "Not established", reason });
const units = (count: number) => `${count} ${count === 1 ? "unit" : "units"}`;

export function deriveAvailability(facts: AvailabilityFacts): Availability {
  if (facts.lifecycle === "disposed") return of("disposed", "Recorded as disposed.");
  if (facts.lifecycle === "lost") return of("missing", "Written off after it could not be found.");
  if (facts.lifecycle === "retired") return of("out_of_service", "Retired from service.");
  if (facts.inTransit) return unknown("In transit between sites, so neither site has it.");
  const out = facts.checkedOut ?? 0;
  // Custody is a fact in its own right: whatever its condition, a unit that is with someone is not on the shelf.
  if (out >= facts.quantity && out > 0) return of("in_use", facts.quantity === 1 ? "Checked out." : `All ${units(facts.quantity)} are checked out.`);
  if (facts.activeWork > 0) return of("under_maintenance", `${facts.activeWork} work ${facts.activeWork === 1 ? "order is" : "orders are"} under way.`);
  // Kept in a store room: it is in storage, whatever its condition. Its condition is shown beside this, not instead of it.
  if (facts.inStorage) return of("in_storage", "Recorded as kept in a store room.");
  if (!facts.groups) return unknown("Not assessed yet.");
  const from = facts.source ?? "the latest assessment";
  // An assessment describes the units that were there when it was made. After the pool has changed it is
  // still evidence, but it no longer says which of today's units work.
  if (facts.matchesPool === false || facts.groups.reduce((sum, group) => sum + group.quantity, 0) > facts.quantity) {
    return unknown(
      facts.source
        ? `The number of units changed after ${from}. Check or assess the units that are there now.`
        : "The number of units changed after the latest assessment. Assess the units that are there now.",
    );
  }

  const count = (keys: string[]) => facts.groups!.filter((group) => group.functionalKey !== null && keys.includes(group.functionalKey)).reduce((sum, group) => sum + group.quantity, 0);
  const working = count(["functional_condition.working"]);
  const partly = count(["functional_condition.partially_working", "functional_condition.intermittent"]);
  const broken = count(["functional_condition.not_working"]);
  const covered = facts.groups.reduce((sum, group) => sum + group.quantity, 0);
  const established = working + partly + broken;
  if (established === 0) return unknown(`${from.charAt(0).toUpperCase()}${from.slice(1)} did not establish whether it works.`);
  if (working === facts.quantity) return of("available", facts.quantity === 1 ? `Working in ${from}.` : `All ${units(facts.quantity)} working in ${from}.`);
  // Units that are checked out are accounted for: lending part of a working group does not make it limited.
  if (partly === 0 && broken === 0 && working + Math.min(out, facts.quantity - working) >= facts.quantity) {
    return of("available", `${working} of ${units(facts.quantity)} working in ${from}; ${out} checked out.`);
  }
  if (working === 0 && partly === 0 && broken === covered && covered === facts.quantity) return of("out_of_service", facts.quantity === 1 ? `Not working in ${from}.` : `None of the ${units(facts.quantity)} working in ${from}.`);
  if (working > 0 || partly > 0) {
    const rest = facts.quantity - working;
    return of("limited_use", facts.quantity === 1 ? "Works only partly or intermittently." : `${working} of ${units(facts.quantity)} working; ${rest} not working, limited or not established.`);
  }
  // Some units are known not to work and nothing is known to work, but not every unit was covered.
  return unknown(`${units(broken)} not working; the other ${units(facts.quantity - broken)} not established.`);
}

/** The word a list shows for it. Something unknown says why it is unknown, never that it is fine. */
export const availabilityWord = (availability: Availability, item: { inTransit: boolean; condition: unknown; assessment: unknown }) =>
  availability.key ? availability.label : item.inTransit ? "In transit" : item.condition || item.assessment ? "Needs checking" : "Not checked yet";
