/** Dated reservations: plain rules shared by the server and the forms. Dates are YYYY-MM-DD and inclusive. */
export type DateWindow = { from: string; until: string };

export const overlaps = (a: DateWindow, b: DateWindow) => a.from <= b.until && b.from <= a.until;

/** Units that can still be promised for a window: never below nothing. */
export function reservable(input: { quantity: number; checkedOut: number; unusable: number; reserved: number }) {
  return Math.max(0, input.quantity - input.checkedOut - input.unusable - input.reserved);
}

/** The same date a year later (29 February becomes 1 March). */
function yearAfter(day: string) {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCFullYear(date.getUTCFullYear() + 1);
  return date.toISOString().slice(0, 10);
}

/** Why a window cannot be used, in words for the form; null when it is fine. */
export function windowProblem(window: DateWindow, today: string): string | null {
  if (window.until < window.from) return "The last day cannot be before the first.";
  if (window.from < today) return "The first day cannot be in the past.";
  // One request holds at most a year: the last day comes before the same date next year.
  if (window.until >= yearAfter(window.from)) return "Keep it to a year or less.";
  return null;
}
