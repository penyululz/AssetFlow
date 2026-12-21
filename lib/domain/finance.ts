import { z } from "zod";
import { isDate } from "./weeks";

export const financeDate = z.string().refine(value => isDate(value) && !value.startsWith("0000"), "Enter a valid calendar date.");
const money = z.number().int().nonnegative();
const currency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Use a three-letter currency code.");
const depreciable = z.strictObject({
  method: z.enum(["straight_line", "double_declining"]),
  usefulLifeMonths: z.number().int().min(1).max(1200),
  residualValueMinor: money,
});

// Amounts describe the whole asset record, including all units of a group.
// Nothing is inferred from a changed quantity, currency setting or purchase price.
export const valuationSchema = z.strictObject({
  originalCostMinor: money,
  currency,
  inServiceOn: financeDate,
  depreciation: z.discriminatedUnion("method", [z.strictObject({ method: z.literal("none") }), depreciable]),
}).superRefine(({ originalCostMinor, inServiceOn, depreciation }, ctx) => {
  if (depreciation.method === "none") return;
  if (depreciation.residualValueMinor > originalCostMinor) {
    ctx.addIssue({ code: "custom", path: ["depreciation", "residualValueMinor"], message: "Residual value cannot exceed original cost." });
  }
  if (monthIndex(inServiceOn) + depreciation.usefulLifeMonths >= 10000 * 12) {
    ctx.addIssue({ code: "custom", path: ["inServiceOn"], message: "The schedule would end after year 9999." });
  }
});

export const replacementSchema = z.strictObject({
  targetDate: financeDate,
  budget: z.strictObject({ amountMinor: money, currency }).nullable(),
  notes: z.string().trim().max(1000).optional(),
});
export type Valuation = z.infer<typeof valuationSchema>;
export type Replacement = z.infer<typeof replacementSchema>;

function monthIndex(date: string) {
  return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
}

// Always use the original day, so 31 January -> 28/29 February -> 31 March.
function anniversary(start: string, months: number) {
  const index = monthIndex(start) + months;
  const year = Math.floor(index / 12);
  const month = index % 12;
  const last = new Date(0);
  last.setUTCFullYear(year, month + 1, 0);
  last.setUTCDate(Math.min(Number(start.slice(8)), last.getUTCDate()));
  return last.toISOString().slice(0, 10);
}

export type DepreciationRow = {
  date: string;
  depreciationMinor: number;
  accumulatedMinor: number;
  bookValueMinor: number;
};

// Round positive ratios half up in minor units. Intermediate products can exceed 2^53.
const rounded = (amount: number, multiplier: number, divisor: number) =>
  Number((BigInt(amount) * BigInt(multiplier) + BigInt(Math.floor(divisor / 2))) / BigInt(divisor));

/**
 * v1 charges at the end of each completed month. Straight line rounds the cumulative
 * target, not every instalment. Double declining takes twice the monthly rate on
 * opening book value, switching to straight line when it recovers more of the
 * remaining balance. Neither method writes below residual value.
 */
export function calculateDepreciation(input: Valuation, asOf: string, stopOn?: string) {
  const { originalCostMinor: cost, currency, inServiceOn, depreciation } = valuationSchema.parse(input);
  financeDate.parse(asOf);
  if (stopOn !== undefined) financeDate.parse(stopOn);
  const schedule: DepreciationRow[] = [];
  let book = cost;
  let accumulatedMinor = 0;
  if (depreciation.method !== "none") {
    const { usefulLifeMonths: life, residualValueMinor: residual } = depreciation;
    for (let n = 1; n <= life; n++) {
      const date = anniversary(inServiceOn, n);
      if (stopOn && date > stopOn) break;
      const available = book - residual;
      const charge = depreciation.method === "straight_line"
        ? rounded(cost - residual, n, life) - (cost - book)
        : Math.min(available, Math.max(rounded(book, 2, life), rounded(available, 1, life - n + 1)));
      book -= charge;
      schedule.push({ date, depreciationMinor: charge, accumulatedMinor: cost - book, bookValueMinor: book });
      if (date <= asOf) accumulatedMinor = cost - book;
    }
  }
  return { asOf, currency, accumulatedMinor, bookValueMinor: cost - accumulatedMinor, schedule };
}

export function replacementStatus(plan: Replacement, asOf: string) {
  return plan.targetDate < asOf ? "overdue" : plan.targetDate === asOf ? "due" : "upcoming";
}
