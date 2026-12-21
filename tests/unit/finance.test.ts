import { expect, test } from "vitest";
import { calculateDepreciation, replacementStatus, type Valuation } from "@/lib/domain/finance";

const base = {
  originalCostMinor: 1100, currency: "myr", inServiceOn: "2024-01-31",
  depreciation: { method: "straight_line", usefulLifeMonths: 3, residualValueMinor: 100 },
} as const;

test("straight line rounds cumulative amounts and keeps the original day after a short month", () => {
  const result = calculateDepreciation(base, "2024-03-30");
  expect(result).toMatchObject({ currency: "MYR", bookValueMinor: 767, accumulatedMinor: 333 });
  expect(result.schedule.map(row => [row.date, row.depreciationMinor, row.bookValueMinor])).toEqual([
    ["2024-02-29", 333, 767], ["2024-03-31", 334, 433], ["2024-04-30", 333, 100],
  ]);
  expect(calculateDepreciation(base, "2024-03-31").bookValueMinor).toBe(433);
  expect(calculateDepreciation(base, "2030-01-01").bookValueMinor).toBe(100);
});

test("declining balance switches to straight line for the remaining life", () => {
  const result = calculateDepreciation({ ...base, originalCostMinor: 1600,
    depreciation: { method: "double_declining", usefulLifeMonths: 4, residualValueMinor: 0 } }, "2024-02-28");
  expect(result.bookValueMinor).toBe(1600);
  expect(result.schedule.map(row => row.depreciationMinor)).toEqual([800, 400, 200, 200]);
});

test("no depreciation keeps cost and retirement cuts off future charges", () => {
  expect(calculateDepreciation({ ...base, depreciation: { method: "none" } }, "2027-12-31"))
    .toMatchObject({ schedule: [], bookValueMinor: 1100, accumulatedMinor: 0 });
  const stopped = calculateDepreciation(base, "2027-12-31", "2024-02-29");
  expect(stopped.schedule).toHaveLength(1);
  expect(stopped.bookValueMinor).toBe(767);
});

test.each(["straight_line", "double_declining"] as const)("%s never loses a minor unit or crosses residual value", method => {
  for (const usefulLifeMonths of [1, 2, 7, 60, 1200]) {
    for (const originalCostMinor of [0, 1, 10, 991, Number.MAX_SAFE_INTEGER]) {
      const residualValueMinor = Math.floor(originalCostMinor / 3);
      const input: Valuation = { ...base, originalCostMinor, depreciation: { method, usefulLifeMonths, residualValueMinor } };
      const result = calculateDepreciation(input, "2200-02-28");
      expect(result.schedule).toHaveLength(usefulLifeMonths);
      expect(result.schedule.every(row => row.depreciationMinor >= 0 && row.bookValueMinor >= residualValueMinor)).toBe(true);
      expect(result.schedule.reduce((sum, row) => sum + row.depreciationMinor, 0)).toBe(originalCostMinor - residualValueMinor);
      expect(result.bookValueMinor).toBe(residualValueMinor);
    }
  }
});

test("invalid dates, money, method, life and residual cannot produce an estimate", () => {
  for (const invalid of [
    { inServiceOn: "2023-02-29" }, { inServiceOn: "9999-12-31" }, { currency: "RM" },
    { originalCostMinor: 1.23 }, { originalCostMinor: -1 }, { originalCostMinor: Number.MAX_SAFE_INTEGER + 1 },
    { depreciation: { ...base.depreciation, usefulLifeMonths: 0 } }, { depreciation: { ...base.depreciation, residualValueMinor: 1101 } },
    { depreciation: { method: "unknown" } },
  ]) expect(() => calculateDepreciation({ ...base, ...invalid } as Valuation, "2024-04-30")).toThrow();
  expect(() => calculateDepreciation(base, "2026-02-30")).toThrow();
});

test("replacement is due on its target day", () => {
  const plan = { targetDate: "2027-01-01", budget: null };
  expect(["2026-12-31", "2027-01-01", "2027-01-02"].map(day => replacementStatus(plan, day)))
    .toEqual(["upcoming", "due", "overdue"]);
});
