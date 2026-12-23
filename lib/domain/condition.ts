/**
 * The current condition of an item is the newer of its latest weekly result and its latest assessment.
 * These are pure rules: they say which units a checkout may take, given that condition. Nothing is assumed
 * to be working; a record that does not cover today's units counts nothing as broken and nothing as working.
 */
import { timeZone } from "@/lib/domain/zone";

export const PRESENCES = ["present", "missing", "loaned", "under_repair"] as const;
export const CONDITIONS = ["working", "needs_repair", "not_working", "incomplete", "not_tested"] as const;
export type Presence = (typeof PRESENCES)[number];
export type Condition = (typeof CONDITIONS)[number];

export type ConditionGroup = { quantity: number; functionalKey: string | null };
export type CurrentCondition = {
  source: "weekly" | "assessment";
  /** ISO moment the record was made. */
  at: string;
  /** "the weekly check" or "assessment A-<number>". */
  label: string;
  /** False when the number of units has changed since the record was made. */
  matchesPool: boolean;
  groups: ConditionGroup[];
  /**
   * Units the record shows On loan and not tested (their groups have a null key). They were out, not unknown
   * units in the site, so a hand-out never counts them as not established. Omitted means none (assessments).
   */
  onLoanUnestablished?: number;
};

const WORKING = "functional_condition.working";
const PARTLY = "functional_condition.partially_working";
const INTERMITTENT = "functional_condition.intermittent";
const BROKEN = "functional_condition.not_working";

/** The functional key a weekly result stands for, or null when it establishes nothing. */
export function weeklyFunctionalKey(presence: Presence, condition: Condition): string | null {
  if (presence === "missing" || presence === "under_repair") return BROKEN;
  switch (condition) {
    case "working":
      return WORKING;
    case "needs_repair":
    case "incomplete":
      return PARTLY;
    case "not_working":
      return BROKEN;
    case "not_tested":
      return null;
  }
}

/**
 * The later record decides; on the same moment the assessment decides. Production reads the current condition
 * with the SQL in lib/server/assets/condition.ts (`currentConditionJoin`); this function states the same rule for
 * tests and the client.
 */
export function pickCurrent(weekly: CurrentCondition | null, assessment: CurrentCondition | null): CurrentCondition | null {
  if (!weekly) return assessment;
  if (!assessment) return weekly;
  return Date.parse(weekly.at) > Date.parse(assessment.at) ? weekly : assessment;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** 12 Dec 2026, in the reporting time zone (the same text as the client's formatDate). */
function formatDay(iso: string): string {
  const map = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: timeZone(), year: "numeric", month: "numeric", day: "2-digit" })
      .formatToParts(new Date(iso))
      .map((part) => [part.type, part.value]),
  );
  return `${map.day} ${MONTHS[Number(map.month) - 1]} ${map.year}`;
}

const units = (count: number) => `${count} ${count === 1 ? "unit" : "units"}`;

export type CheckoutCapacityInput = {
  quantity: number;
  checkedOut: number;
  individual: boolean;
  activeWork: number;
  current: CurrentCondition | null;
  requested: number;
};
export type CheckoutCapacity = {
  verdict: "ok" | "reason_needed" | "refused";
  usableFree: number;
  /** Units found working only partly or intermittently. */
  doubtful: number;
  /**
   * Free units whose condition nobody established: every unit when there is no current record or it is stale;
   * otherwise the units the record does not cover plus those in groups that establish nothing, leaving out units
   * the record shows On loan and not tested while that many are still checked out (once returned they are free
   * and count again). Never more than the units
   * that are not checked out.
   */
  unestablished: number;
  why: string;
};

const ESTABLISHED = [WORKING, PARTLY, INTERMITTENT, BROKEN];

export function checkoutCapacity(input: CheckoutCapacityInput): CheckoutCapacity {
  const { current } = input;
  const known = current !== null && current.matchesPool;
  const sum = (keys: string[]) =>
    known ? current.groups.filter((group) => group.functionalKey !== null && keys.includes(group.functionalKey)).reduce((total, group) => total + group.quantity, 0) : 0;
  const unusable = sum([BROKEN]);
  const doubtful = sum([PARTLY, INTERMITTENT]);
  const covered = known ? current.groups.reduce((total, group) => total + group.quantity, 0) : 0;
  const free = Math.max(0, input.quantity - input.checkedOut);
  const unknown = known ? Math.max(0, input.quantity - covered) + Math.max(0, covered - sum(ESTABLISHED) - Math.min(current.onLoanUnestablished ?? 0, input.checkedOut)) : input.quantity;
  const unestablished = Math.min(free, unknown);
  const usableFree = Math.max(0, input.quantity - input.checkedOut - unusable);
  const where = current ? `in ${current.label} on ${formatDay(current.at)}` : "";
  const counts = { usableFree, doubtful, unestablished };

  if (input.individual && input.activeWork > 0) {
    return { verdict: "refused", ...counts, why: `Work is under way on it (${input.activeWork} active work ${input.activeWork === 1 ? "order" : "orders"}).` };
  }
  if (input.requested > usableFree) {
    const why = unusable > 0 ? `${units(unusable)} ${unusable === 1 ? "was" : "were"} found not working ${where}.` : `Only ${units(usableFree)} ${usableFree === 1 ? "is" : "are"} free to take.`;
    return { verdict: "refused", ...counts, why };
  }
  if (input.requested > usableFree - doubtful) {
    return { verdict: "reason_needed", ...counts, why: `${units(doubtful)} ${doubtful === 1 ? "was" : "were"} found working only partly or intermittently ${where}.` };
  }
  return { verdict: "ok", ...counts, why: "" };
}

/** What a hand-out form is told about an item. `stopped`: it is out of service, so nothing may go out until it is returned. */
export type HandoutState = Omit<CheckoutCapacityInput, "requested"> & { stopped: boolean };

/**
 * True when the units asked for reach ones whose condition nobody established, so the hand-out form says
 * "Condition not established". Working units are taken first, then doubtful ones, then unknown ones.
 */
export const reachesUnestablished = (capacity: CheckoutCapacity, requested: number) =>
  requested > Math.max(0, capacity.usableFree - capacity.doubtful - capacity.unestablished);

type LoanGroup = { quantity: number; presence: Presence; condition: Condition; note: string };

/**
 * A weekly draft started from an earlier result, brought in line with the units checked out now, without
 * changing the total. More out than the result had On loan: the difference moves out of the present groups,
 * largest first, into an On loan, not tested group (an existing one is adjusted). Fewer out: the difference
 * comes off the On loan groups and goes to the first present group, or to a new present, not tested group.
 * Groups that are used up go.
 */
export function rebalanceLoans<T extends LoanGroup>(groups: T[], checkedOut: number): T[] {
  const loaned = groups.filter((group) => group.presence === "loaned").reduce((sum, group) => sum + group.quantity, 0);
  let diff = checkedOut - loaned;
  if (diff === 0) return groups;
  const next = groups.map((group) => ({ ...group }));
  if (diff > 0) {
    let moved = 0;
    const present = next.filter((group) => group.presence === "present").sort((a, b) => b.quantity - a.quantity);
    for (const group of present) {
      const take = Math.min(group.quantity, diff - moved);
      group.quantity -= take;
      moved += take;
      if (moved === diff) break;
    }
    if (moved === 0) return groups;
    const target = next.find((group) => group.presence === "loaned" && group.condition === "not_tested");
    if (target) target.quantity += moved;
    else next.push({ ...groups[0]!, quantity: moved, presence: "loaned", condition: "not_tested", note: "" });
    return next.filter((group) => group.quantity > 0);
  }
  diff = -diff;
  for (const group of next.filter((entry) => entry.presence === "loaned")) {
    const take = Math.min(group.quantity, diff);
    group.quantity -= take;
    diff -= take;
    if (diff === 0) break;
  }
  const back = loaned - checkedOut;
  const kept = next.filter((group) => group.quantity > 0);
  const first = kept.find((group) => group.presence === "present");
  if (first) first.quantity += back;
  else kept.push({ ...groups[0]!, quantity: back, presence: "present", condition: "not_tested", note: "" });
  return kept;
}

/**
 * The current condition in words, for the item page: "10 working", or "8 working · 2 not working · 1 partly
 * working · 1 not established" for a group (units the record does not cover are not established). A single
 * item gets one word.
 */
export function conditionBands(groups: ConditionGroup[], quantity: number): string {
  const band = (key: string | null) =>
    key === WORKING ? "working" : key === BROKEN ? "not working" : key === PARTLY || key === INTERMITTENT ? "partly working" : "not established";
  const order = ["working", "not working", "partly working", "not established"];
  const counts = new Map<string, number>();
  for (const group of groups) counts.set(band(group.functionalKey), (counts.get(band(group.functionalKey)) ?? 0) + group.quantity);
  const covered = groups.reduce((sum, group) => sum + group.quantity, 0);
  if (quantity > covered) counts.set("not established", (counts.get("not established") ?? 0) + quantity - covered);
  const present = order.filter((name) => (counts.get(name) ?? 0) > 0);
  if (quantity === 1 && present.length <= 1) return present[0] ?? "not established";
  return present.map((name) => `${counts.get(name)} ${name}`).join(" · ") || "not established";
}
