"use client";

import { labelSheet } from "@/lib/client/api";
import { useState } from "react";
import { Icon } from "../ui/Icon";

export type LabelSource = { ids: string[] } | { place: string } | { item: string };

const MOST = 500;

/**
 * The sheet run for a set of items, a place or one item: how many labels, which slot to start at, and the download.
 * The sheets are built when Print is pressed; nothing is stored. A list of items goes by POST (500 ids do not fit in
 * a URL); a place or an item goes by GET. A refusal is shown here, not as a failed download.
 */
export function PrintLabelsPanel({ id, title, source, count, leftOut = [], onClose }: { id: string; title: string; source: LabelSource; count: number; leftOut?: { tag: string; name: string }[]; onClose: () => void }) {
  const [start, setStart] = useState("1");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const slot = Number(start);
  const startOk = Number.isInteger(slot) && slot >= 1 && slot <= 24;

  async function print() {
    setProblem(null);
    if (count > MOST) {
      setProblem("Choose 500 items or fewer for one sheet run.");
      return;
    }
    setBusy(true);
    try {
      const response =
        "ids" in source
          ? await labelSheet("",{ids:source.ids,start:slot})
          : await labelSheet(`${"place" in source ? `place=${encodeURIComponent(source.place)}` : `item=${encodeURIComponent(source.item)}`}&start=${slot}`);
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string; issues?: { message: string }[] } | null;
        setProblem(body?.issues?.[0]?.message ?? body?.error ?? "AssetFlow could not make the labels. Nothing was changed.");
        return;
      }
      const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "")?.[1] ?? "labels.pdf";
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch {
      setProblem("AssetFlow did not answer. Nothing was changed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card stack" data-testid="print-labels" role="region" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{title}</h2>
      <p>
        <strong>
          {count} {count === 1 ? "label" : "labels"}
        </strong>{" "}
        on A4 sheets of 24. Choose the first free slot if the sheet is partly used.
      </p>
      {leftOut.length > 0 && (
        <>
          <p className="muted">
            {leftOut.length} archived {leftOut.length === 1 ? "item is" : "items are"} left out:
          </p>
          <ul className="chips" aria-label="Items left out">
            {leftOut.map((item) => (
              <li key={item.tag}>
                <span className="tag small">{item.tag}</span> {item.name}
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="field">
        <label className="label" htmlFor={`${id}-start`}>
          Start at position (1 to 24)
        </label>
        <input id={`${id}-start`} type="number" min={1} max={24} step={1} inputMode="numeric" value={start} onChange={(event) => setStart(event.target.value)} aria-invalid={!startOk || undefined} aria-describedby={!startOk ? `${id}-start-error` : undefined} />
        {!startOk && (
          <span className="error-text" id={`${id}-start-error`}>
            Choose a start position from 1 to 24.
          </span>
        )}
      </div>
      {problem && (
        <p className="notice" role="alert">
          <Icon name="info" /> {problem}
        </p>
      )}
      <div className="actions">
        <button type="button" className="button primary" onClick={() => void print()} disabled={busy || !startOk || count < 1}>
          <Icon name="download" /> {busy ? "Making labels…" : "Download labels (PDF)"}
        </button>
        <button type="button" className="button quiet" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}
