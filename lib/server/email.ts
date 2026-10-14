/**
 * Email alerts from a shared (cloud) workspace.
 *
 * A change that someone should hear about writes one row to `email_outbox` inside its own transaction, so a
 * message exists exactly when the change does. Sending happens afterwards, from here: a row is claimed, sent
 * through whatever transport is configured, and marked. A message that fails is tried again later and is never
 * sent twice once it has gone. A local workspace has nothing in the outbox and nothing here runs for it.
 *
 * The transport is an interface on purpose. This file knows how to queue, claim, retry and record; it does not
 * contain an SMTP client. Production needs one supplied (see docs/TICKETING.md).
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { rows, type Db } from "./db";

export type EmailMessage = { to: string; subject: string; text: string };
export type EmailTransport = { name: string; send: (message: EmailMessage) => Promise<void> };

export const MAX_EMAIL_ATTEMPTS = 5;

/**
 * Writes each message to a folder as a text file instead of sending it. For development and for checking what
 * would be sent: nothing leaves the computer.
 */
export function fileTransport(directory: string): EmailTransport {
  return {
    name: "file",
    async send(message) {
      await mkdir(directory, { recursive: true });
      const name = `${new Date().toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 8)}.eml`;
      await writeFile(path.join(directory, name), `To: ${message.to}\nSubject: ${message.subject}\n\n${message.text}\n`, { flag: "wx" });
    },
  };
}

/**
 * The transport this copy is set up with, or null when none is. With none, messages simply stay queued: nothing
 * is dropped and nothing is marked as sent.
 *   AM_EMAIL_TRANSPORT=file  AM_EMAIL_DIR=<folder>   write messages to a folder
 */
export function configuredTransport(): EmailTransport | null {
  if (process.env.AM_EMAIL_TRANSPORT === "file" && process.env.AM_EMAIL_DIR) return fileTransport(process.env.AM_EMAIL_DIR);
  return null;
}

/** Where a link in an email leads: the workspace's own address, never one taken from a request. */
const publicUrl = (href: string) => {
  const base = (process.env.AM_PUBLIC_URL ?? "").replace(/\/+$/, "");
  return base ? `${base}${href}` : href;
};

type Queued = { id: string; subject: string; body: string; href: string; attempts: number; login: string; active: boolean };

/**
 * Sends up to `limit` queued messages. Safe to run from several places at once: each message is claimed under
 * a row lock that others skip, and its outcome is recorded before the lock is released.
 * Returns how many were sent, failed for now, and given up on.
 */
export async function deliverOutbox(db: Db, transport: EmailTransport, limit = 20): Promise<{ sent: number; retry: number; failed: number }> {
  const outcome = { sent: 0, retry: 0, failed: 0 };
  for (let handled = 0; handled < limit; handled++) {
    const more = await db.transaction(async (tx) => {
      const message = rows<Queued>(
        await tx.execute(sql`
          select o.id, o.subject, o.body, o.href, o.attempts, u.login, u.active
          from email_outbox o join users u on u.id = o.user_id
          where o.status = 'queued' order by o.created_at, o.id limit 1 for update of o skip locked`),
      )[0];
      if (!message) return false;
      // Someone whose account has been switched off since is not written to.
      if (!message.active) {
        await tx.execute(sql`update email_outbox set status = 'failed', last_error = 'The account is no longer active.' where id = ${message.id}`);
        outcome.failed++;
        return true;
      }
      try {
        await transport.send({ to: message.login, subject: message.subject, text: `${message.body}\n\n${publicUrl(message.href)}` });
        await tx.execute(sql`update email_outbox set status = 'sent', sent_at = now(), attempts = attempts + 1, last_error = null where id = ${message.id}`);
        outcome.sent++;
      } catch (error) {
        const attempts = message.attempts + 1;
        const gaveUp = attempts >= MAX_EMAIL_ATTEMPTS;
        await tx.execute(sql`
          update email_outbox set attempts = ${attempts}, status = ${gaveUp ? "failed" : "queued"}, last_error = ${String(error instanceof Error ? error.message : error).slice(0, 500)}
          where id = ${message.id}`);
        if (gaveUp) outcome.failed++;
        else outcome.retry++;
        // One that failed is not tried again in this pass: the next pass comes soon enough.
        return !gaveUp ? false : true;
      }
      return true;
    });
    if (!more) break;
  }
  return outcome;
}

let running = false;
/** After a save in a shared workspace: sends what is queued, without making the save wait for it. */
export function kickEmail(db: Db): void {
  const transport = configuredTransport();
  if (!transport || running) return;
  running = true;
  deliverOutbox(db, transport)
    .catch((error: unknown) => console.error("[email] sending stopped", error))
    .finally(() => {
      running = false;
    });
}
