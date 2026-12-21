import { describe, expect, test } from "vitest";
import { CONDITIONS, PRESENCES, checkoutCapacity, conditionBands, pickCurrent, reachesUnestablished, rebalanceLoans, weeklyFunctionalKey, type CurrentCondition } from "@/lib/domain/condition";

const W = "functional_condition.working";
const P = "functional_condition.partially_working";
const N = "functional_condition.not_working";

const current = (groups: CurrentCondition["groups"], extra: Partial<CurrentCondition> = {}): CurrentCondition => ({
  source: "weekly",
  at: "2026-12-12T09:00:00.000Z",
  label: "the weekly check",
  matchesPool: true,
  groups,
  ...extra,
});
const ask = (input: Partial<Parameters<typeof checkoutCapacity>[0]>) =>
  checkoutCapacity({ quantity: 1, checkedOut: 0, individual: false, activeWork: 0, current: null, requested: 1, ...input });

describe("the current condition and what a checkout may take", () => {
  test("weekly results map onto functional keys", () => {
    for (const condition of CONDITIONS) {
      expect(weeklyFunctionalKey("missing", condition)).toBe(N);
      expect(weeklyFunctionalKey("under_repair", condition)).toBe(N);
    }
    expect(weeklyFunctionalKey("present", "working")).toBe(W);
    expect(weeklyFunctionalKey("present", "needs_repair")).toBe(P);
    expect(weeklyFunctionalKey("present", "incomplete")).toBe(P);
    expect(weeklyFunctionalKey("present", "not_working")).toBe(N);
    expect(weeklyFunctionalKey("present", "not_tested")).toBeNull();
    expect(weeklyFunctionalKey("loaned", "working")).toBe(W);
    expect(PRESENCES).toContain("loaned");
  });

  test("the newer record decides and an assessment wins a tie", () => {
    const weekly = current([], { source: "weekly", at: "2026-12-12T09:00:00.000Z" });
    const older = current([], { source: "assessment", at: "2026-12-10T09:00:00.000Z", label: "assessment A-1" });
    expect(pickCurrent(weekly, older)).toBe(weekly);
    const newer = current([], { source: "assessment", at: "2026-12-14T09:00:00.000Z", label: "assessment A-2" });
    expect(pickCurrent(weekly, newer)).toBe(newer);
    const tie = current([], { source: "assessment", at: weekly.at, label: "assessment A-3" });
    expect(pickCurrent(weekly, tie)).toBe(tie);
    expect(pickCurrent(weekly, null)).toBe(weekly);
    expect(pickCurrent(null, tie)).toBe(tie);
    expect(pickCurrent(null, null)).toBeNull();
  });

  test("broken units are not free", () => {
    const groups = [{ quantity: 8, functionalKey: W }, { quantity: 2, functionalKey: N }];
    const base = { quantity: 10, checkedOut: 4, current: current(groups) };
    expect(ask({ ...base, requested: 4 })).toMatchObject({ verdict: "ok", usableFree: 4 });
    const refused = ask({ ...base, requested: 5 });
    expect(refused).toMatchObject({ verdict: "refused", usableFree: 4 });
    expect(refused.why).toBe("2 units were found not working in the weekly check on 12 Dec 2026.");
  });

  test("doubtful units need a reason", () => {
    const groups = [{ quantity: 2, functionalKey: W }, { quantity: 1, functionalKey: P }];
    expect(ask({ quantity: 3, current: current(groups), requested: 2 }).verdict).toBe("ok");
    const doubtful = ask({ quantity: 3, current: current(groups), requested: 3 });
    expect(doubtful.verdict).toBe("reason_needed");
    expect(doubtful.why).toContain("the weekly check");
    expect(doubtful.why).toContain("12 Dec 2026");
  });

  test("active work refuses an individual item, not a group", () => {
    expect(ask({ individual: true, activeWork: 1 }).verdict).toBe("refused");
    expect(ask({ individual: false, activeWork: 1, quantity: 5 }).verdict).toBe("ok");
  });

  test("nothing known is not a refusal", () => {
    expect(ask({ current: null, requested: 1 })).toMatchObject({ verdict: "ok", usableFree: 1 });
  });

  test("a stale record counts nothing as broken", () => {
    const stale = current([{ quantity: 1, functionalKey: N }], { matchesPool: false });
    expect(ask({ current: stale, requested: 1 }).verdict).toBe("ok");
  });

  test("units nobody established are counted, so the form can say so", () => {
    // Nothing recorded, or a record of a different number of units: every unit is not established.
    expect(ask({ quantity: 4, current: null }).unestablished).toBe(4);
    expect(ask({ quantity: 4, current: current([{ quantity: 4, functionalKey: W }], { matchesPool: false }) }).unestablished).toBe(4);
    // Units the record does not cover, and units in groups that establish nothing.
    const partial = ask({ quantity: 10, current: current([{ quantity: 6, functionalKey: W }, { quantity: 2, functionalKey: null }]) });
    expect(partial).toMatchObject({ unestablished: 4, doubtful: 0 });
    expect(ask({ quantity: 3, current: current([{ quantity: 3, functionalKey: W }]) }).unestablished).toBe(0);
    // An assessment option that is neither working, partly working nor not working establishes nothing either.
    expect(ask({ quantity: 2, current: current([{ quantity: 1, functionalKey: W }, { quantity: 1, functionalKey: "functional_condition.untested" }]) }).unestablished).toBe(1);
    expect(ask({ quantity: 3, current: current([{ quantity: 2, functionalKey: W }, { quantity: 1, functionalKey: P }]) })).toMatchObject({ unestablished: 0, doubtful: 1 });
  });

  test("the form warns once the request reaches units nobody established", () => {
    // 10 units: 6 working, 2 not established, 2 not covered. Six can go without reaching an unknown unit.
    const groups = [{ quantity: 6, functionalKey: W }, { quantity: 2, functionalKey: null }];
    const reaches = (requested: number) => reachesUnestablished(ask({ quantity: 10, current: current(groups), requested }), requested);
    expect(reaches(6)).toBe(false);
    expect(reaches(7)).toBe(true);
    // Nothing recorded: any request reaches an unknown unit.
    expect(reachesUnestablished(ask({ quantity: 3, current: null, requested: 1 }), 1)).toBe(true);
    // Every unit working: never.
    expect(reachesUnestablished(ask({ quantity: 3, current: current([{ quantity: 3, functionalKey: W }]), requested: 3 }), 3)).toBe(false);
    // The threshold does not go below nothing when units are out.
    expect(reachesUnestablished(ask({ quantity: 10, checkedOut: 8, current: current(groups), requested: 1 }), 1)).toBe(true);
  });
  test("units recorded On loan and not tested are checked out, not unknown units in the site", () => {
    // 6 present and working, 4 On loan and not tested, and 4 are checked out: the 6 in the site are all known to work.
    const lent = current([{ quantity: 6, functionalKey: W }, { quantity: 4, functionalKey: null }], { onLoanUnestablished: 4 });
    for (let requested = 1; requested <= 6; requested++) {
      const capacity = ask({ quantity: 10, checkedOut: 4, current: lent, requested });
      expect(capacity, `requested ${requested}`).toMatchObject({ verdict: "ok", usableFree: 6, unestablished: 0 });
      expect(reachesUnestablished(capacity, requested), `requested ${requested}`).toBe(false);
    }
    // Never more unknown units than are free: with 8 of 10 out, at most 2 can be unknown.
    expect(ask({ quantity: 10, checkedOut: 8, current: null }).unestablished).toBe(2);
    expect(ask({ quantity: 10, checkedOut: 8, current: current([{ quantity: 6, functionalKey: W }, { quantity: 4, functionalKey: null }]) }).unestablished).toBe(2);
  });
  test("units recorded On loan and not tested count as unknown again once they are returned", () => {
    // Same record, but all 4 are back (checkedOut 0): nobody established them, so a request of 7 or more reaches them.
    const lent = current([{ quantity: 6, functionalKey: W }, { quantity: 4, functionalKey: null }], { onLoanUnestablished: 4 });
    const reaches = (requested: number) => reachesUnestablished(ask({ quantity: 10, checkedOut: 0, current: lent, requested }), requested);
    expect(reaches(6)).toBe(false);
    expect(reaches(7)).toBe(true);
  });
});

describe("a draft started from an earlier result follows today's checkouts", () => {
  const g = (quantity: number, presence: "present" | "loaned" | "missing", condition: "working" | "not_working" | "not_tested", note = "") => ({ quantity, presence, condition, note });
  const total = (groups: { quantity: number }[]) => groups.reduce((sum, group) => sum + group.quantity, 0);

  test("nothing changes when the On loan units match", () => {
    const groups = [g(4, "present", "working"), g(2, "loaned", "not_tested")];
    expect(rebalanceLoans(groups, 2)).toEqual(groups);
  });
  test("more out: units move from the largest present group into an On loan, not tested group", () => {
    const moved = rebalanceLoans([g(2, "present", "not_working", "No power"), g(8, "present", "working")], 3);
    expect(moved).toEqual([g(2, "present", "not_working", "No power"), g(5, "present", "working"), g(3, "loaned", "not_tested")]);
    // An existing On loan, not tested group is adjusted rather than a second one added.
    expect(rebalanceLoans([g(6, "present", "working"), g(1, "loaned", "not_tested")], 3)).toEqual([g(4, "present", "working"), g(3, "loaned", "not_tested")]);
    // A present group that is used up goes; a single asset that went out is simply On loan.
    expect(rebalanceLoans([g(1, "present", "working")], 1)).toEqual([g(1, "loaned", "not_tested")]);
    // Taken from the largest present groups first, across groups if needed; missing units are never moved.
    const across = rebalanceLoans([g(3, "present", "working"), g(2, "present", "not_working"), g(1, "missing", "not_tested")], 4);
    expect(across).toEqual([g(1, "present", "not_working"), g(1, "missing", "not_tested"), g(4, "loaned", "not_tested")]);
    expect(total(across)).toBe(6);
  });
  test("fewer out: units come off the On loan groups and go to the first present group", () => {
    expect(rebalanceLoans([g(4, "present", "working"), g(2, "loaned", "not_tested")], 0)).toEqual([g(6, "present", "working")]);
    expect(rebalanceLoans([g(4, "present", "working"), g(3, "loaned", "not_tested")], 1)).toEqual([g(6, "present", "working"), g(1, "loaned", "not_tested")]);
    // With no present group, a present, not tested group takes them.
    expect(rebalanceLoans([g(1, "loaned", "working")], 0)).toEqual([g(1, "present", "not_tested")]);
    expect(rebalanceLoans([g(2, "missing", "not_tested"), g(3, "loaned", "not_tested")], 1)).toEqual([g(2, "missing", "not_tested"), g(1, "loaned", "not_tested"), g(2, "present", "not_tested")]);
  });
  test("the total never changes, even when more are out than are present", () => {
    const groups = [g(1, "present", "working"), g(2, "missing", "not_tested")];
    const moved = rebalanceLoans(groups, 3);
    expect(total(moved)).toBe(3);
    expect(moved).toEqual([g(2, "missing", "not_tested"), g(1, "loaned", "not_tested")]);
  });
});

describe("the current condition in words", () => {
  test("a single item is one word", () => {
    expect(conditionBands([{ quantity: 1, functionalKey: W }], 1)).toBe("working");
    expect(conditionBands([{ quantity: 1, functionalKey: N }], 1)).toBe("not working");
    expect(conditionBands([{ quantity: 1, functionalKey: "functional_condition.intermittent" }], 1)).toBe("partly working");
    expect(conditionBands([{ quantity: 1, functionalKey: null }], 1)).toBe("not established");
    expect(conditionBands([], 1)).toBe("not established");
  });
  test("a group is counted by band, with uncovered units not established", () => {
    expect(conditionBands([{ quantity: 10, functionalKey: W }], 10)).toBe("10 working");
    expect(conditionBands([{ quantity: 1, functionalKey: P }, { quantity: 6, functionalKey: W }, { quantity: 2, functionalKey: N }, { quantity: 2, functionalKey: W }], 12)).toBe("8 working · 2 not working · 1 partly working · 1 not established");
  });
});
