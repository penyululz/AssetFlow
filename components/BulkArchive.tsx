"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { ApiError, definitelyRejected, newRequestId, write } from "@/lib/client/api";
import { clearDraft, getDraft, onDrafts, setDraft } from "@/lib/client/drafts";
import type { ItemRow } from "@/lib/client/types";
import { Icon } from "./Icon";

/**
 * Archiving several items is a job of its own, kept apart from the list it was started from:
 *  - the items are captured, with the versions that were on screen, when the person confirms;
 *  - each item gets ONE request identity and payload, written down before it is sent;
 *  - an answer that is not known stops the job there. Nothing further is sent until that exact request has
 *    been settled, and it is never reported as a failure;
 *  - the job and its outcomes stay visible whatever happens to the list (it empties, the filters change,
 *    the person goes to another page and comes back).
 */
type Entry = { id: string; tag: string; name: string; state: "waiting" | "succeeded" | "rejected" | "unknown"; requestId?: string; payload?: { id: string; expectedVersion: number }; message?: string };
type Job = { entries: Entry[]; running: boolean };
const KEY = "bulk:archive:job";
const UNKNOWN = "Could not confirm whether this was archived. Nothing more has been sent.";

const running = new Set<string>();

/** Carries the job on from its first unfinished item. Safe to call again: one runner per person. */
async function run(userId: string) {
  if (running.has(userId)) return;
  running.add(userId);
  const save = (job: Job) => setDraft<Job>(userId, KEY, { ...job, entries: job.entries.map((entry) => ({ ...entry })) });
  try {
    for (;;) {
      const job = getDraft<Job>(userId, KEY);
      const index = job?.entries.findIndex((entry) => entry.state === "waiting" || entry.state === "unknown") ?? -1;
      if (!job || index < 0) break;
      const entries = job.entries.map((entry) => ({ ...entry }));
      const entry = entries[index]!;
      // The identity and the payload are fixed the first time and written down before anything is sent.
      entry.requestId ??= newRequestId();
      save({ entries, running: true });
      try {
        await write<{ item: ItemRow }>("item.archive", entry.payload, entry.requestId);
        entry.state = "succeeded";
        entry.message = "Archived";
      } catch (failure) {
        if (definitelyRejected(failure)) {
          entry.state = "rejected";
          entry.message = failure instanceof ApiError ? (failure.issues[0]?.message ?? failure.message) : "Refused.";
        } else {
          entry.state = "unknown";
          entry.message = UNKNOWN;
          save({ entries, running: false });
          return; // paused: the same request is settled before anything else is sent
        }
      }
      save({ entries, running: true });
    }
    const done = getDraft<Job>(userId, KEY);
    if (done) save({ ...done, running: false });
  } finally {
    running.delete(userId);
  }
}

/** Starts archiving the items exactly as they are shown now. Refused while an earlier job is unfinished. */
export function startArchive(userId: string, items: ItemRow[]): boolean {
  const earlier = getDraft<Job>(userId, KEY);
  if (earlier && earlier.entries.some((entry) => entry.state === "waiting" || entry.state === "unknown")) return false;
  setDraft<Job>(userId, KEY, { running: true, entries: items.map((item) => ({ id: item.id, tag: item.tag, name: item.name, state: "waiting", payload: { id: item.id, expectedVersion: item.version } })) });
  void run(userId);
  return true;
}

export const archiveUnfinished = (userId: string) => Boolean(getDraft<Job>(userId, KEY)?.entries.some((entry) => entry.state === "waiting" || entry.state === "unknown"));

/** The archive job, if there is one. Rendered by the inventory page outside its list, so an empty list does not hide it. */
export function BulkArchiveJob({ userId, onChanged }: { userId: string; onChanged: () => void }) {
  const job = useSyncExternalStore(onDrafts, () => getDraft<Job>(userId, KEY), () => undefined);
  const done = job?.entries.filter((entry) => entry.state === "succeeded").length ?? 0;
  const seen = useRef(done);
  useEffect(() => {
    if (done !== seen.current) {
      seen.current = done;
      onChanged();
    }
  }, [done, onChanged]);
  if (!job) return null;
  const total = job.entries.length;
  const rejected = job.entries.filter((entry) => entry.state === "rejected");
  const unknown = job.entries.find((entry) => entry.state === "unknown");
  const waiting = job.entries.filter((entry) => entry.state === "waiting").length;
  const stop = () => setDraft<Job>(userId, KEY, { running: false, entries: job.entries.filter((entry) => entry.state !== "waiting") });
  return (
    <section className="card stack" role="status" aria-live="polite" data-testid="bulk-results">
      <p>
        <strong>
          {done} of {total} archived.
        </strong>{" "}
        {job.running ? `Archiving the rest: ${waiting} to go. You can carry on; this stays here.` : unknown ? "Stopped: one answer is not known." : waiting > 0 ? `${waiting} not started.` : rejected.length ? `${rejected.length} could not be archived:` : ""}
      </p>
      {unknown && (
        <div className="notice" role="alert">
          <p>
            <Icon name="warning" /> <span className="tag small">{unknown.tag}</span> {unknown.name}: it is not known whether this was archived. Nothing more has been sent. Check again: exactly the same request is sent, so it cannot be applied twice.
          </p>
          <div className="actions">
            <button type="button" className="button small primary" onClick={() => void run(userId)} disabled={job.running}>
              Check again and carry on
            </button>
          </div>
        </div>
      )}
      {rejected.length > 0 && (
        <ul className="resolution-list">
          {rejected.map((entry) => (
            <li key={entry.id}>
              <span className="tag small">{entry.tag}</span> {entry.name}: {entry.message}
            </li>
          ))}
        </ul>
      )}
      <div className="actions">
        {!job.running && !unknown && waiting > 0 && (
          <>
            <button type="button" className="button small" onClick={() => void run(userId)}>
              Carry on
            </button>
            <button type="button" className="button small quiet" onClick={stop}>
              Leave the other {waiting} as they are
            </button>
          </>
        )}
        {!job.running && !unknown && waiting === 0 && (
          <button type="button" className="button" onClick={() => clearDraft(userId, KEY)}>
            Done
          </button>
        )}
      </div>
    </section>
  );
}
