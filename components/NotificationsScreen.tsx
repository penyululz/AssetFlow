"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { newRequestId, read, write } from "@/lib/client/api";
import { formatDateTime } from "@/lib/client/format";
import { saveFailureText } from "@/lib/client/save";
import { Icon } from "./Icon";

type Notification = { id: string; kind: string; title: string; href: string; createdAt: string; read: boolean };
type Loaded = { notifications: Notification[]; unread: number; nextCursor: string | null };
export type AttentionLine = { key: string; label: string; count: number; href: string; tone: "bad" | "warn" | "info" };

/** What needs attention in the person's labs: one line per kind of problem, each opening the list that shows it. */
export function AttentionList() {
  const [lines, setLines] = useState<AttentionLine[] | null>(null);
  useEffect(() => {
    read<{ lines: AttentionLine[] }>("/api/attention", { timeoutMs: 10_000 })
      .then((result) => setLines(result.lines))
      .catch(() => setLines(null)); // a convenience: the page works without it
  }, []);
  if (!lines) return null;
  return (
    <section className="card stack" aria-labelledby="attention-title" data-testid="attention">
      <h2 id="attention-title">Needs attention</h2>
      {lines.length === 0 ? (
        <p className="muted">Nothing is overdue, waiting or unassessed in your sites.</p>
      ) : (
        <ul className="attention-list">
          {lines.map((line) => (
            <li key={line.key}>
              <Link href={line.href}>
                <span className="status-chip" data-tone={line.tone}>
                  {line.tone === "bad" && <Icon name="warning" size={16} />} {line.count}
                </span>
                <span>{line.label}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Messages for the signed-in person about things that concern them. */
export function NotificationsScreen({ onRead }: { onRead?: (unread: number) => void }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const loaded = await read<Loaded>("/api/notifications");
      setData(loaded);
      onRead?.(loaded.unread);
      setError(null);
    } catch (failure) {
      setError(saveFailureText(failure));
      setData((current) => current ?? { notifications: [], unread: 0, nextCursor: null });
    }
  }, [onRead]);
  useEffect(() => void load(), [load]);

  async function markRead(ids?: string[]) {
    try {
      // Marking as read is the same request however often it is sent, so a fresh ID each time is safe.
      await write("notification.read", ids ? { ids } : {}, newRequestId());
      await load();
    } catch (failure) {
      setError(saveFailureText(failure));
    }
  }
  async function showMore() {
    if (!data?.nextCursor) return;
    try {
      const next = await read<Loaded>(`/api/notifications?after=${encodeURIComponent(data.nextCursor)}`);
      setData({ ...next, notifications: [...data.notifications, ...next.notifications] });
    } catch (failure) {
      setError(saveFailureText(failure));
    }
  }

  return (
    <div className="stack-lg">
      <header className="page-head">
        <div>
          <h1>Notifications</h1>
          <p className="muted">Things that were done and concern you: handovers, decisions on your requests, work given to you, reviews of your reports.</p>
        </div>
        {data && data.unread > 0 && (
          <button type="button" className="button" onClick={() => void markRead()}>
            Mark all {data.unread} as read
          </button>
        )}
      </header>
      {error && (
        <p className="notice" role="status">
          <Icon name="info" /> {error}
        </p>
      )}
      <AttentionList />
      {data === null ? (
        <div className="skeleton" role="status" aria-busy="true" aria-label="Loading notifications" />
      ) : data.notifications.length === 0 ? (
        <div className="empty">
          <Icon name="check" size={32} />
          <p>No notifications yet.</p>
        </div>
      ) : (
        <ul className="work-list" data-testid="notifications">
          {data.notifications.map((entry) => (
            <li key={entry.id} className="card stack" data-unread={!entry.read || undefined}>
              <p>
                {!entry.read && (
                  <span className="status-chip" data-tone="info">
                    New
                  </span>
                )}{" "}
                <strong>{entry.title}</strong> <span className="muted">{formatDateTime(entry.createdAt)}</span>
              </p>
              <div className="actions">
                <Link className="button small" href={entry.href} onClick={() => !entry.read && void markRead([entry.id])}>
                  Open
                </Link>
                {!entry.read && (
                  <button type="button" className="button small quiet" onClick={() => void markRead([entry.id])}>
                    Mark as read
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {data?.nextCursor && (
        <button type="button" className="button start" onClick={() => void showMore()}>
          Show older
        </button>
      )}
    </div>
  );
}
