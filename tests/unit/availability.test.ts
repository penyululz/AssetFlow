import { describe, expect, test } from "vitest";
import { deriveAvailability, type AvailabilityFacts } from "@/lib/domain/availability";

const base: AvailabilityFacts = { lifecycle: "active", inTransit: false, quantity: 1, activeWork: 0, groups: null };
const W = "functional_condition.working";
const N = "functional_condition.not_working";
const key = (facts: Partial<AvailabilityFacts>) => deriveAvailability({ ...base, ...facts }).key;

describe("availability is derived from facts and never assumed", () => {
  test("an item that was never assessed is not Available", () => {
    expect(deriveAvailability(base)).toEqual({ key: null, label: "Not established", reason: "Not assessed yet." });
  });
  test("untested, unknown or unrecorded conditions do not establish availability", () => {
    for (const functionalKey of ["functional_condition.untested", "functional_condition.unknown", null]) expect(key({ groups: [{ quantity: 1, functionalKey }] })).toBeNull();
  });
  test("working, not working and partly working single items", () => {
    expect(key({ groups: [{ quantity: 1, functionalKey: W }] })).toBe("available");
    expect(key({ groups: [{ quantity: 1, functionalKey: N }] })).toBe("out_of_service");
    expect(key({ groups: [{ quantity: 1, functionalKey: "functional_condition.intermittent" }] })).toBe("limited_use");
  });
  test("a group is Available only when every unit is working", () => {
    expect(key({ quantity: 25, groups: [{ quantity: 25, functionalKey: W }] })).toBe("available");
    const mixed = deriveAvailability({ ...base, quantity: 25, groups: [{ quantity: 19, functionalKey: W }, { quantity: 5, functionalKey: N }] });
    expect(mixed).toMatchObject({ key: "limited_use", reason: "19 of 25 units working; 6 not working, limited or not established." });
    // 24 working and 1 never looked at is not "all working"
    expect(key({ quantity: 25, groups: [{ quantity: 24, functionalKey: W }] })).toBe("limited_use");
    expect(key({ quantity: 25, groups: [{ quantity: 25, functionalKey: N }] })).toBe("out_of_service");
    // 5 broken, 20 not covered: nothing is known to work, but it is not all out of service either
    expect(key({ quantity: 25, groups: [{ quantity: 5, functionalKey: N }] })).toBeNull();
  });
  test("lifecycle, transit and work under way come before the assessment", () => {
    const working = [{ quantity: 1, functionalKey: W }];
    expect(key({ lifecycle: "disposed", groups: working })).toBe("disposed");
    expect(key({ lifecycle: "lost", groups: working })).toBe("missing");
    expect(key({ lifecycle: "retired", groups: working })).toBe("out_of_service");
    expect(key({ inTransit: true, groups: working })).toBeNull();
    expect(key({ activeWork: 1, groups: working })).toBe("under_maintenance");
    // custody: all units out is In Use whatever the assessment says; some out is not
    expect(key({ checkedOut: 1, groups: null })).toBe("in_use");
    expect(key({ quantity: 10, checkedOut: 10, activeWork: 2, groups: null })).toBe("in_use");
    expect(key({ quantity: 10, checkedOut: 4, groups: [{ quantity: 10, functionalKey: W }] })).toBe("available");
  });
  test("audit A01: an assessment of a pool that has since changed does not establish availability", () => {
    // 15 assessed as 10 working + 5 not working, then the record is reduced to 10
    const old = [{ quantity: 10, functionalKey: W }, { quantity: 5, functionalKey: N }];
    expect(deriveAvailability({ ...base, quantity: 10, groups: old })).toMatchObject({ key: null, reason: "The number of units changed after the latest assessment. Assess the units that are there now." });
    // 20 of 25 assessed as working, then the record shrinks to 20: the sum fits, but it is not the same pool
    expect(key({ quantity: 20, matchesPool: false, groups: [{ quantity: 20, functionalKey: W }] })).toBeNull();
    expect(key({ quantity: 20, matchesPool: true, groups: [{ quantity: 20, functionalKey: W }] })).toBe("available");
  });
});