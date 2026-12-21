import { sql } from "drizzle-orm";
import { tidyName } from "@/lib/domain/names";
import { knownParts, type PartKey } from "@/lib/domain/parts";
import { DEFAULT_TIME_ZONE, isTimeZone, setTimeZone } from "@/lib/domain/zone";
import type { Actor } from "./auth";
import { rows, type Db, type Tx } from "./db";
import { validation, type Issue } from "./errors";

type LoanReminders = {days:number;contact:"issuer"|"site"};

function isReminder(value:unknown):value is LoanReminders {
  const rule=value as Partial<LoanReminders>|null;
  return typeof rule?.days==="number" && Number.isInteger(rule.days) && rule.days>=0 && rule.days<=365 &&
    (rule.contact==="issuer" || rule.contact==="site");
}

export type Settings = {
  loanReminders?: LoanReminders;
  organisationName: string;
  /** A licence is flagged this many days before it expires. */
  licenceWarningDays: number;
  /** The currency offered first when a cost is entered. */
  defaultCurrency: string;
  /** How many days after it is handed out a checkout is due back, offered as the starting value. Null: no date is suggested. */
  checkoutDueDays: number | null;
  /** Dates and weeks are counted in this time zone. Set under Settings; Malaysia time until then. */
  timeZone: string;
  /** Parts of the app this organisation does not use, left out of the menu. Their records are kept. */
  hiddenParts: PartKey[];
};

export const DEFAULT_SETTINGS = { licenceWarningDays: 60, defaultCurrency: "MYR", checkoutDueDays: null as number | null, timeZone: DEFAULT_TIME_ZONE };

/** The settings in force: stored values where there are any, the built-in defaults otherwise. */
export async function getSettings(tx: Tx): Promise<Settings> {
  const stored = Object.fromEntries(rows<{ key: string; value: unknown }>(await tx.execute(sql`select key, value from settings`)).map((row) => [row.key, row.value]));
  const organisation = rows<{ name: string }>(await tx.execute(sql`select name from organisation order by created_at limit 1`))[0];
  const whole = (value: unknown, low: number, high: number) => (Number.isInteger(value) && (value as number) >= low && (value as number) <= high ? (value as number) : null);
  return {
    ...(isReminder(stored.loanReminders)?{loanReminders:stored.loanReminders}:{}),
    organisationName: organisation?.name ?? "",
    licenceWarningDays: whole(stored.licenceWarningDays, 1, 365) ?? DEFAULT_SETTINGS.licenceWarningDays,
    defaultCurrency: typeof stored.defaultCurrency === "string" && /^[A-Z]{3}$/.test(stored.defaultCurrency) ? stored.defaultCurrency : DEFAULT_SETTINGS.defaultCurrency,
    checkoutDueDays: whole(stored.checkoutDueDays, 1, 365),
    timeZone: isTimeZone(stored.timeZone) ? stored.timeZone : DEFAULT_SETTINGS.timeZone,
    hiddenParts: knownParts(stored.hiddenParts),
  };
}

let zoneLoaded: Promise<void> | null = null;
/** Puts the stored time zone in force in this program, once. Saving the settings puts a new one in force at once. */
export function loadTimeZone(db: Db): Promise<void> {
  zoneLoaded ??= Promise.resolve()
    .then(() => db.execute(sql`select value #>> '{}' as zone from settings where key = 'timeZone'`))
    .then((result) => setTimeZone(rows<{ zone: string }>(result)[0]?.zone))
    .catch(() => {
      zoneLoaded = null; // tried again with the next request
    });
  return zoneLoaded;
}

export type SettingsInput = { loanReminders?: LoanReminders; organisationName: string; licenceWarningDays: number; defaultCurrency: string; checkoutDueDays: number | null; hiddenParts?: PartKey[]; timeZone?: string };

export function parseSettings(payload: unknown): SettingsInput {
  const source = (payload ?? {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  const name = typeof source.organisationName === "string" ? tidyName(source.organisationName).slice(0, 160) : "";
  const currency = typeof source.defaultCurrency === "string" ? source.defaultCurrency.trim().toUpperCase() : "";
  if (!name) issues.push({ path: "organisationName", message: "Enter the organisation or campus name." });
  if (!Number.isInteger(source.licenceWarningDays) || (source.licenceWarningDays as number) < 1 || (source.licenceWarningDays as number) > 365) issues.push({ path: "licenceWarningDays", message: "Enter a number of days from 1 to 365." });
  if (!/^[A-Z]{3}$/.test(currency)) issues.push({ path: "defaultCurrency", message: "Give the currency as three letters, for example MYR." });
  const due = source.checkoutDueDays;
  if (due != null && due !== "" && (!Number.isInteger(due) || (due as number) < 1 || (due as number) > 365)) issues.push({ path: "checkoutDueDays", message: "Enter a number of days from 1 to 365, or leave it empty." });
  if (source.hiddenParts !== undefined && (!Array.isArray(source.hiddenParts) || knownParts(source.hiddenParts).length !== new Set(source.hiddenParts).size)) {
    issues.push({ path: "hiddenParts", message: "Choose parts of the app from the list." });
  }
  if (source.timeZone !== undefined && !isTimeZone(source.timeZone)) issues.push({ path: "timeZone", message: "Choose a time zone from the list." });
  const rule=source.loanReminders;
  if(rule!==undefined&&!isReminder(rule)) issues.push({path:"loanReminders",message:"Choose an escalation contact and a reminder from 0 to 365 days before return."});
  if (issues.length) throw validation(issues);
  return {
    ...(isReminder(rule)?{loanReminders:{days:rule.days,contact:rule.contact}}:{}),
    organisationName: name,
    licenceWarningDays: source.licenceWarningDays as number,
    defaultCurrency: currency,
    checkoutDueDays: Number.isInteger(due) ? (due as number) : null,
    // Left out means unchanged, so an older screen that does not know about it cannot show every part again by accident.
    hiddenParts: source.hiddenParts === undefined ? undefined : knownParts(source.hiddenParts),
    // Left out means unchanged, for the same reason.
    timeZone: source.timeZone === undefined ? undefined : (source.timeZone as string),
  };
}

/** The settings are changed here. What each setting was and became is in the audit trail. */
export async function runSettingsUpdate(tx: Tx, actor: Actor, input: SettingsInput) {
  const before = await getSettings(tx);
  await tx.execute(sql`update organisation set name = ${input.organisationName}`);
  const hiddenParts = input.hiddenParts ?? before.hiddenParts;
  const zone = input.timeZone ?? before.timeZone;
  // The database must know the zone too: it counts dates in it (lr_time_zone()).
  const known = rows<{ ok: boolean }>(await tx.execute(sql`select exists (select 1 from pg_timezone_names where name = ${zone}) as ok`))[0]?.ok;
  if (!known) throw validation([{ path: "timeZone", message: "Choose a time zone from the list." }]);
  for (const [key, value] of [["licenceWarningDays", input.licenceWarningDays], ["defaultCurrency", input.defaultCurrency], ["checkoutDueDays", input.checkoutDueDays], ["hiddenParts", hiddenParts], ["timeZone", zone], ["loanReminders",input.loanReminders]] as const) {
    if(value===undefined)continue;
    await tx.execute(sql`
      insert into settings (key, value, updated_by) values (${key}, ${JSON.stringify(value)}::jsonb, ${actor.id})
      on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()`);
  }
  const after = await getSettings(tx);
  // Read again from the saved settings by the next request, so a save that is not committed changes nothing.
  if (after.timeZone !== before.timeZone) zoneLoaded = null;
  await tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, detail) values (${actor.id}, 'settings.update', 'settings', 'settings', ${JSON.stringify({ before, after })}::jsonb)`);
  return { settings: after };
}
