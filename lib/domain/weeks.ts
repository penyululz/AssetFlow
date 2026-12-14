/**
 * Reporting weeks end on Friday. Dates are plain calendar dates (YYYY-MM-DD) in
 * the reporting time zone; no clock time or zone conversion is involved here.
 */
import { timeZone as currentTimeZone } from "./zone";
const DAY = 86_400_000;
const parse = (date: string) => new Date(`${date}T00:00:00Z`);
const format = (date: Date) => date.toISOString().slice(0, 10);

/** A real calendar date. 2026-02-30 is not one, although JavaScript would quietly turn it into 2 March. */
export const isDate = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = parse(value);
  return !Number.isNaN(date.getTime()) && format(date) === value;
};

export const isFriday = (date: string) => parse(date).getUTCDay() === 5;

/** The Friday that ends the week containing this date (the date itself when it is a Friday). */
export function fridayOnOrAfter(date: string): string {
  const day = parse(date);
  return format(new Date(day.getTime() + ((5 - day.getUTCDay() + 7) % 7) * DAY));
}

export const previousFriday = (friday: string) => format(new Date(parse(friday).getTime() - 7 * DAY));
export const nextFriday = (friday: string) => format(new Date(parse(friday).getTime() + 7 * DAY));

/** Today's calendar date in the reporting time zone. */
export function todayIn(timeZone = currentTimeZone(), now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** ISO 8601 week number and week-year of a date. */
export function isoWeek(date: string): { year: number; week: number } {
  const day = parse(date);
  // The ISO week-year is the year of the Thursday in the same week.
  const thursday = new Date(day.getTime() + (4 - (day.getUTCDay() || 7)) * DAY);
  const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  return { year: thursday.getUTCFullYear(), week: Math.ceil(((thursday.getTime() - yearStart) / DAY + 1) / 7) };
}

/** L2-2026-W41: lab code, then the ISO week-year and week of the week-ending Friday. */
export function weekLabel(labCode: string, friday: string): string {
  const { year, week } = isoWeek(friday);
  return `${labCode}-${year}-W${String(week).padStart(2, "0")}`;
}