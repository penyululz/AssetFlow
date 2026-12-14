import { sql } from "drizzle-orm";
import { tidyName } from "@/lib/domain/names";
import { knownParts, type PartKey } from "@/lib/domain/parts";
import { requireAdministrator } from "./access";
import type { Actor } from "./auth";
import { rows, type Tx } from "./db";
import { validation, type Issue } from "./errors";

export type Settings = {
  organisationName: string;
  /** A licence is flagged this many days before it expires. */
  licenceWarningDays: number;
  /** The currency offered first when a cost is entered. */
  defaultCurrency: string;
  /** How many days after it is handed out a checkout is due back, offered as the starting value. Null: no date is suggested. */
  checkoutDueDays: number | null;
  /** Dates and weeks are in this time zone. Fixed in this version. */
  timeZone: string;
  /** Parts of the app this organisation does not use, left out of the menu. Their records are kept. */
  hiddenParts: PartKey[];
};

export const DEFAULT_SETTINGS = { licenceWarningDays: 60, defaultCurrency: "MYR", checkoutDueDays: null as number | null, timeZone: "Asia/Kuala_Lumpur" };

/** The settings in force: stored values where there are any, the built-in defaults otherwise. */
export async function getSettings(tx: Tx): Promise<Settings> {
  const stored = Object.fromEntries(rows<{ key: string; value: unknown }>(await tx.execute(sql`select key, value from settings`)).map((row) => [row.key, row.value]));
  const organisation = rows<{ name: string }>(await tx.execute(sql`select name from organisation order by created_at limit 1`))[0];
  const whole = (value: unknown, low: number, high: number) => (Number.isInteger(value) && (value as number) >= low && (value as number) <= high ? (value as number) : null);
  return {
    organisationName: organisation?.name ?? "",
    licenceWarningDays: whole(stored.licenceWarningDays, 1, 365) ?? DEFAULT_SETTINGS.licenceWarningDays,
    defaultCurrency: typeof stored.defaultCurrency === "string" && /^[A-Z]{3}$/.test(stored.defaultCurrency) ? stored.defaultCurrency : DEFAULT_SETTINGS.defaultCurrency,
    checkoutDueDays: whole(stored.checkoutDueDays, 1, 365),
    timeZone: DEFAULT_SETTINGS.timeZone,
    hiddenParts: knownParts(stored.hiddenParts),
  };
}

export type SettingsInput = { organisationName: string; licenceWarningDays: number; defaultCurrency: string; checkoutDueDays: number | null; hiddenParts?: PartKey[] };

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
  if (issues.length) throw validation(issues);
  return {
    organisationName: name,
    licenceWarningDays: source.licenceWarningDays as number,
    defaultCurrency: currency,
    checkoutDueDays: Number.isInteger(due) ? (due as number) : null,
    // Left out means unchanged, so an older screen that does not know about it cannot show every part again by accident.
    hiddenParts: source.hiddenParts === undefined ? undefined : knownParts(source.hiddenParts),
  };
}

/** Administrators change the settings. What each setting was and became is in the audit trail. */
export async function runSettingsUpdate(tx: Tx, actor: Actor, input: SettingsInput) {
  requireAdministrator(actor, "change the settings");
  const before = await getSettings(tx);
  await tx.execute(sql`update organisation set name = ${input.organisationName}`);
  const hiddenParts = input.hiddenParts ?? before.hiddenParts;
  for (const [key, value] of [["licenceWarningDays", input.licenceWarningDays], ["defaultCurrency", input.defaultCurrency], ["checkoutDueDays", input.checkoutDueDays], ["hiddenParts", hiddenParts]] as const) {
    await tx.execute(sql`
      insert into settings (key, value, updated_by) values (${key}, ${JSON.stringify(value)}::jsonb, ${actor.id})
      on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()`);
  }
  const after = await getSettings(tx);
  await tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, detail) values (${actor.id}, 'settings.update', 'settings', 'settings', ${JSON.stringify({ before, after })}::jsonb)`);
  return { settings: after };
}
