import { describe, expect, test } from "vitest";
import { answered, choose, firstGroups } from "@/lib/domain/observe";

/** Nothing about a unit is stated until the person checking it says so. */
describe("recording what was found", () => {
  test("an unchecked item starts with nothing chosen", () => {
    expect(firstGroups(1, 0)).toEqual([{ quantity: 1, presence: "", condition: "", note: "" }]);
    expect(answered(firstGroups(1, 0))).toBe(false);
  });
  test("units that are checked out start as On loan, because the loan record says so", () => {
    expect(firstGroups(6, 2)).toEqual([
      { quantity: 4, presence: "", condition: "", note: "" },
      { quantity: 2, presence: "loaned", condition: "not_tested", note: "" },
    ]);
    expect(firstGroups(1, 1)).toEqual([{ quantity: 1, presence: "loaned", condition: "not_tested", note: "" }]);
  });
  test("one choice fills in only what follows from it", () => {
    const [blank] = firstGroups(1, 0);
    expect(choose(blank!, { condition: "working" })).toMatchObject({ presence: "present", condition: "working" });
    expect(choose(blank!, { condition: "not_tested" })).toMatchObject({ presence: "", condition: "not_tested" });
    expect(choose(blank!, { presence: "present" })).toMatchObject({ presence: "present", condition: "" });
    for (const presence of ["missing", "loaned", "under_repair"] as const) expect(choose(blank!, { presence })).toMatchObject({ presence, condition: "not_tested" });
    // A missing unit cannot have been tested, whatever was chosen before.
    expect(choose({ ...blank!, presence: "present", condition: "working" }, { presence: "missing" })).toMatchObject({ condition: "not_tested" });
    expect(choose({ ...blank!, presence: "present", condition: "working" }, { presence: "loaned" })).toMatchObject({ condition: "working" });
  });
  test("it can be saved only once every group is answered", () => {
    const [blank] = firstGroups(1, 0);
    expect(answered([choose(blank!, { presence: "present" })])).toBe(false);
    expect(answered([choose(blank!, { condition: "working" })])).toBe(true);
    expect(answered([])).toBe(false);
  });
});
