import { timeZone } from "@/lib/domain/zone";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function parts(value: string | Date) {
  // A calendar date is the same date everywhere; only a moment is shown in the reporting time zone.
  const dateOnly = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const date = dateOnly ? new Date(`${value}T12:00:00Z`) : new Date(value);
  const map = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: dateOnly ? "UTC" : timeZone(), year: "numeric", month: "numeric", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  return { day: map.day!, month: MONTHS[Number(map.month) - 1]!, year: map.year!, time: `${map.hour}:${map.minute}` };
}

/** 09 Oct 2026, in the reporting time zone. */
export function formatDate(value: string | Date): string {
  const p = parts(value);
  return `${p.day} ${p.month} ${p.year}`;
}

/** 09 Oct 2026, 14:05, in the reporting time zone. */
export function formatDateTime(value: string | Date): string {
  const p = parts(value);
  return `${p.day} ${p.month} ${p.year}, ${p.time}`;
}

/** 22 Dec 2026, 14:05, as the shared screens show it. */
export function shownTime(value: string | Date): string {
  const p = parts(value);
  return `${p.day} ${p.month} ${p.year}, ${p.time}`;
}
