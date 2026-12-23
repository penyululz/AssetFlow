import { describe, expect, test } from "vitest";
import type { Actor } from "@/lib/server/auth";
import type { Tx } from "@/lib/server/db";
import { attention } from "@/lib/server/reports/attention";

/** Every line's words when every count is `n` and the licence warning is `days` days. */
async function labels(n: number, days = 60) {
  const tx = { execute: async () => ({ rows: [{ n, key: "licenceWarningDays", value: days }] }) } as unknown as Tx;
  return Object.fromEntries((await attention(tx, {} as Actor)).map((line) => [line.key, `${line.count} ${line.label}`]));
}

describe("the words after each number on Home", () => {
  test("exactly one", async () => {
    expect(await labels(1)).toEqual({
      maintenance_due: "1 maintenance schedule due or coming up",
      service_return: "1 item still out of service",
      work_overdue: "1 work order past its due date",
      work_urgent: "1 urgent repair still open",
      not_working: "1 item with units not working in its current condition",
      not_assessed: "1 asset whose condition was never checked",
      pool_changed: "1 item whose number of units changed since it was assessed",
      checkouts_overdue: "1 loan past its return date",
      transfers_open: "1 transfer not fully received",
      licences_expiring: "1 licence expired or expiring within 60 days",
      purchases_late: "1 order past its expected delivery date",
      purchases_to_order: "1 approved purchase request not ordered yet",
      reviews: "1 weekly report waiting for review",
      purchases_to_decide: "1 purchase request waiting for approval",
      awaiting_me: "1 handover waiting to be confirmed",
    });
  });

  test("two", async () => {
    expect(await labels(2)).toEqual({
      maintenance_due: "2 maintenance schedules due or coming up",
      service_return: "2 items still out of service",
      work_overdue: "2 work orders past their due date",
      work_urgent: "2 urgent repairs still open",
      not_working: "2 items with units not working in their current condition",
      not_assessed: "2 assets whose condition was never checked",
      pool_changed: "2 items whose number of units changed since they were assessed",
      checkouts_overdue: "2 loans past their return date",
      transfers_open: "2 transfers not fully received",
      licences_expiring: "2 licences expired or expiring within 60 days",
      purchases_late: "2 orders past their expected delivery date",
      purchases_to_order: "2 approved purchase requests not ordered yet",
      reviews: "2 weekly reports waiting for review",
      purchases_to_decide: "2 purchase requests waiting for approval",
      awaiting_me: "2 handovers waiting to be confirmed",
    });
  });

  test("a licence warning of one day", async () => {
    expect((await labels(2, 1)).licences_expiring).toBe("2 licences expired or expiring within 1 day");
  });
});
