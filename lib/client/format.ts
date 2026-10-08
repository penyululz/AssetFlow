const ZONE = "Asia/Kuala_Lumpur";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function parts(value: string | Date) {
  const date = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00+08:00`) : new Date(value);
  const map = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: ZONE, year: "numeric", month: "numeric", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  return { day: map.day!, month: MONTHS[Number(map.month) - 1]!, year: map.year!, time: `${map.hour}:${map.minute}` };
}

/** 09-Oct-2026, in Malaysia time. */
export function formatDate(value: string | Date): string {
  const p = parts(value);
  return `${p.day}-${p.month}-${p.year}`;
}

/** 09-Oct-2026 14:05, in Malaysia time. */
export function formatDateTime(value: string | Date): string {
  const p = parts(value);
  return `${p.day}-${p.month}-${p.year} ${p.time}`;
}