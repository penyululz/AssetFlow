export type RepeatUnit = "once" | "day" | "week" | "month" | "year";

/** Advance from the planned date, even when work was raised late.
 * A January 31 schedule falls on February 28/29, then March 31. */
export function nextMaintenanceDate(due: string, unit: RepeatUnit, every: number, anchorDay: number): string | null {
  if (unit === "once") return null;
  const date = new Date(due + "T00:00:00Z");
  if (unit === "day" || unit === "week") {
    date.setUTCDate(date.getUTCDate() + every * (unit === "week" ? 7 : 1));
  } else {
    date.setUTCMonth(date.getUTCMonth() + every * (unit === "year" ? 12 : 1) + 1, 0);
    date.setUTCDate(Math.min(anchorDay, date.getUTCDate()));
  }
  return date.getUTCFullYear() > 9999 ? null : date.toISOString().slice(0, 10);
}
