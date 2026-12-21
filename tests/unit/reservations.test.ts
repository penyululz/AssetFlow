import { describe, expect, test } from "vitest";
import { overlaps, reservable, windowProblem } from "@/lib/domain/reservations";

describe("dated reservations", () => {
  test("windows are inclusive at both ends", () => {
    expect(overlaps({ from: "2027-01-03", until: "2027-01-05" }, { from: "2027-01-05", until: "2027-01-07" })).toBe(true);
    expect(overlaps({ from: "2027-01-03", until: "2027-01-04" }, { from: "2027-01-05", until: "2027-01-07" })).toBe(false);
    expect(overlaps({ from: "2027-01-01", until: "2027-01-31" }, { from: "2027-01-10", until: "2027-01-10" })).toBe(true);
  });
  test("pending requests are not part of the count, and capacity never goes below nothing", () => {
    expect(reservable({ quantity: 5, checkedOut: 1, unusable: 1, reserved: 2 })).toBe(1);
    expect(reservable({ quantity: 2, checkedOut: 2, unusable: 1, reserved: 1 })).toBe(0);
  });
  test("a window must be in order, not in the past, and at most a year", () => {
    expect(windowProblem({ from: "2027-01-05", until: "2027-01-03" }, "2027-01-01")).toMatch(/before/);
    expect(windowProblem({ from: "2026-12-31", until: "2027-01-03" }, "2027-01-01")).toMatch(/past/);
    expect(windowProblem({ from: "2027-01-01", until: "2028-01-01" }, "2027-01-01")).toMatch(/year/);
    expect(windowProblem({ from: "2027-01-01", until: "2027-12-31" }, "2027-01-01")).toBeNull();
    expect(windowProblem({ from: "2027-01-01", until: "2027-01-01" }, "2027-01-01")).toBeNull();
  });
});
