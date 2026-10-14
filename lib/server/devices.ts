/**
 * Pairing a Windows copy of AssetFlow with a staff member of a shared workspace, and the lease it works under.
 *
 *  1. The device asks to pair and is given a short code, valid for ten minutes, which it shows on screen.
 *  2. The person types that code into a browser where they are already signed in (`device.approve`).
 *  3. The device collects its token, once. From then on it sends the token, never the person's password.
 *
 * Every time the device reaches the workspace its lease moves forward seven days. A device works offline
 * only inside its lease; what it has pending when the lease runs out is kept and sent when it is back.
 * A device is switched off by revoking it, which does nothing to the person's own account or other devices.
 */
import { createHash, randomBytes, randomInt } from "node:crypto";
import { sql } from "drizzle-orm";
import { tidyName } from "@/lib/domain/names";
import { loadActor, type Actor } from "./auth";
import { rows, type Db, type Tx } from "./db";
import { AppError, forbidden, notFound, validation } from "./errors";

export const LEASE_DAYS = 7;
export const PAIRING_MINUTES = 10;
const MAX_PENDING_PAIRINGS = 50;
const MAX_DEVICES_EACH = 10;
// No 0, O, 1, I or L: the code is read off one screen and typed into another.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex");
const tidyCode = (code: unknown) => (typeof code === "string" ? code.toUpperCase().replace(/[^A-Z0-9]/g, "") : "");
const stamp = (column: string) => sql.raw(`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);

/** Step 1, from the device. Anyone can ask, so the number waiting at once is capped and each one soon expires. */
export async function startPairing(db: Db, input: { name: unknown }): Promise<{ pairingId: string; code: string; expiresAt: string }> {
  const name = tidyName(typeof input.name === "string" ? input.name : "").slice(0, 80) || "Windows computer";
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(81421, 3)`);
    const waiting = Number(rows<{ n: number }>(await tx.execute(sql`select count(*)::int as n from device_pairings where claimed_at is null and expires_at > now()`))[0]?.n ?? 0);
    if (waiting >= MAX_PENDING_PAIRINGS) throw new AppError(429, "TOO_MANY_PAIRINGS", "Too many computers are waiting to be paired. Try again in a few minutes.");
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
      const made = rows<{ id: string; expiresAt: string }>(
        await tx.execute(sql`
          insert into device_pairings (code_hash, device_name, expires_at)
          values (${hashOf(code)}, ${name}, now() + make_interval(mins => ${PAIRING_MINUTES}))
          on conflict (code_hash) do nothing returning id, ${stamp("expires_at")} as "expiresAt"`),
      )[0];
      if (made) return { pairingId: made.id, code: `${code.slice(0, 4)}-${code.slice(4)}`, expiresAt: made.expiresAt };
    }
    throw new AppError(429, "PAIRING_BUSY", "A pairing code could not be made. Try again.");
  });
}

// ---- device.approve: step 2, by the signed-in person --------------------------

export function parseDeviceApprove(payload: unknown): { code: string } {
  const code = tidyCode((payload as Record<string, unknown> | null)?.code);
  if (code.length !== 8) throw validation([{ path: "code", message: "Enter the eight characters shown on the other computer." }]);
  return { code };
}

export async function runDeviceApprove(tx: Tx, actor: Actor, input: { code: string }) {
  // One answer for a wrong code, an expired one and one already used: nothing is learned by guessing.
  const wrong = validation([{ path: "code", message: "That code is not waiting to be approved. Codes last ten minutes; start again on the other computer." }]);
  const pairing = rows<{ id: string; deviceName: string }>(
    await tx.execute(sql`
      select id, device_name as "deviceName" from device_pairings
      where code_hash = ${hashOf(input.code)} and expires_at > now() and approved_at is null and claimed_at is null for update`),
  )[0];
  if (!pairing) throw wrong;
  const held = Number(rows<{ n: number }>(await tx.execute(sql`select count(*)::int as n from devices where user_id = ${actor.id} and revoked_at is null`))[0]?.n ?? 0);
  if (held >= MAX_DEVICES_EACH) throw validation([{ path: "code", message: `You already have ${MAX_DEVICES_EACH} computers paired. Remove one you no longer use first.` }]);
  await tx.execute(sql`update device_pairings set approved_by = ${actor.id}, approved_at = now() where id = ${pairing.id}`);
  await tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id, detail) values (${actor.id}, 'device.approve', 'device_pairing', ${pairing.id}, ${JSON.stringify({ name: pairing.deviceName })}::jsonb)`);
  return { approved: true, deviceName: pairing.deviceName };
}

/**
 * Step 3, from the device: its token, handed over once. Until the person has approved the code the answer is
 * "waiting"; a pairing that expired, or whose token was already collected, cannot be collected again.
 */
export async function claimPairing(db: Db, input: { pairingId: unknown; code: unknown }): Promise<{ status: "waiting" } | { status: "paired"; token: string; deviceId: string; user: Pick<Actor, "id" | "name" | "role">; leaseUntil: string }> {
  const pairingId = typeof input.pairingId === "string" && /^[0-9a-f-]{36}$/i.test(input.pairingId) ? input.pairingId : null;
  const code = tidyCode(input.code);
  const gone = notFound("That pairing has expired or has already been completed. Start again.");
  if (!pairingId || code.length !== 8) throw gone;
  return db.transaction(async (tx) => {
    const pairing = rows<{ id: string; deviceName: string; approvedBy: string | null }>(
      await tx.execute(sql`
        select id, device_name as "deviceName", approved_by as "approvedBy" from device_pairings
        where id = ${pairingId}::uuid and code_hash = ${hashOf(code)} and expires_at > now() and claimed_at is null for update`),
    )[0];
    if (!pairing) throw gone;
    if (!pairing.approvedBy) return { status: "waiting" as const };
    const user = await loadActor(tx, pairing.approvedBy);
    if (!user) throw gone;
    const token = randomBytes(32).toString("base64url");
    const device = rows<{ id: string; leaseUntil: string }>(
      await tx.execute(sql`
        insert into devices (user_id, name, token_hash, last_seen_at, lease_until)
        values (${user.id}, ${pairing.deviceName}, ${hashOf(token)}, now(), now() + make_interval(days => ${LEASE_DAYS}))
        returning id, ${stamp("lease_until")} as "leaseUntil"`),
    )[0]!;
    await tx.execute(sql`update device_pairings set device_id = ${device.id}, claimed_at = now() where id = ${pairing.id}`);
    return { status: "paired" as const, token, deviceId: device.id, user: { id: user.id, name: user.name, role: user.role }, leaseUntil: device.leaseUntil };
  });
}

export type DeviceSession = { actor: Actor; deviceId: string; leaseUntil: string };

/**
 * Who a device token belongs to. Each successful call moves the lease forward, so a device that keeps reaching
 * the workspace never runs out, and one that has been revoked, or whose person's account was switched off,
 * is refused at once.
 */
export async function deviceSession(db: Db, token: string | undefined): Promise<DeviceSession | null> {
  if (!token || token.length < 20) return null;
  const device = rows<{ id: string; userId: string; leaseUntil: string }>(
    await db.execute(sql`
      update devices set last_seen_at = now(), lease_until = now() + make_interval(days => ${LEASE_DAYS})
      where token_hash = ${hashOf(token)} and revoked_at is null
      returning id, user_id as "userId", ${stamp("lease_until")} as "leaseUntil"`),
  )[0];
  if (!device) return null;
  const actor = await loadActor(db, device.userId);
  return actor ? { actor, deviceId: device.id, leaseUntil: device.leaseUntil } : null;
}

export type DeviceRow = { id: string; name: string; owner: string; ownerId: string; pairedAt: string; lastSeenAt: string | null; leaseUntil: string; revoked: boolean };

/** The person's own devices; every device for an administrator. */
export async function listDevices(tx: Tx, actor: Actor): Promise<DeviceRow[]> {
  const scope = actor.role === "administrator" ? sql`true` : sql`d.user_id = ${actor.id}`;
  return rows<DeviceRow>(
    await tx.execute(sql`
      select d.id, d.name, u.name as owner, d.user_id as "ownerId", ${stamp("d.paired_at")} as "pairedAt", ${stamp("d.last_seen_at")} as "lastSeenAt",
        ${stamp("d.lease_until")} as "leaseUntil", d.revoked_at is not null as revoked
      from devices d join users u on u.id = d.user_id where ${scope} order by d.revoked_at is not null, d.paired_at desc limit 500`),
  );
}

// ---- device.revoke ------------------------------------------------------------

export function parseDeviceRevoke(payload: unknown): { id: string } {
  const id = (payload as Record<string, unknown> | null)?.id;
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw validation([{ path: "id", message: "That computer is no longer listed." }]);
  return { id };
}

/** Switches a device off for good. Its token stops working on its very next call. Pair it again to use it again. */
export async function runDeviceRevoke(tx: Tx, actor: Actor, input: { id: string }) {
  const device = rows<{ id: string; userId: string; revoked: boolean }>(
    await tx.execute(sql`select id, user_id as "userId", revoked_at is not null as revoked from devices where id = ${input.id}::uuid for update`),
  )[0];
  if (!device || (device.userId !== actor.id && actor.role !== "administrator")) throw notFound("That computer is no longer listed.");
  if (device.userId !== actor.id && actor.role !== "administrator") throw forbidden("Only its owner or an administrator can remove a computer.");
  if (!device.revoked) {
    await tx.execute(sql`update devices set revoked_at = now(), revoked_by = ${actor.id} where id = ${device.id}`);
    await tx.execute(sql`insert into audit_events (actor_id, action, entity, entity_id) values (${actor.id}, 'device.revoke', 'device', ${device.id})`);
  }
  return { devices: await listDevices(tx, actor) };
}
