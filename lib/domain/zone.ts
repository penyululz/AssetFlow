/**
 * The time zone that dates and reporting weeks are counted in. An administrator sets it under Settings
 * (owner, 14 Dec 2026); until then, and for anything that cannot be read, it is Malaysia time.
 *
 * One value per program: the server loads it from the settings, and each screen takes it from the settings it
 * was served with. The database reads the same setting itself (lr_time_zone(), migration 0033).
 */
export const DEFAULT_TIME_ZONE = "Asia/Kuala_Lumpur";

let current = DEFAULT_TIME_ZONE;

/** True for a time zone name this computer knows, such as Asia/Kuala_Lumpur or Europe/London. */
export function isTimeZone(name: unknown): name is string {
  if (typeof name !== "string" || !/^[A-Za-z0-9_+\-/]{1,64}$/.test(name)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

export const timeZone = () => current;

/** Puts a time zone in force. Anything that is not a known time zone is ignored. */
export function setTimeZone(name: unknown) {
  if (isTimeZone(name)) current = name;
}

/** Every time zone this computer knows, for choosing one. */
export function timeZoneNames(): string[] {
  const list = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return list.includes(current) ? list : [current, ...list];
}
