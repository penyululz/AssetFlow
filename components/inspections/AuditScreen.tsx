"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { definitelyRejected, newRequestId, read, write } from "@/lib/client/api";
import { saveFailureText } from "@/lib/client/save";
import { formatDateTime } from "@/lib/client/format";
import type { AuditDetail, AuditLine, AuditRoom, AuditSummaryView, LineResult, RoomItem, SummaryEntry, SummaryLists } from "@/lib/server/inspections/asset-audits";
import { AUDIT_STATUS, auditDates, countsText, loadFailureText } from "./AuditsScreen";
import { TagPhoto } from "../assets/TagPhoto";
import { Confirm } from "../ui/WorkspaceUI";
import { useManagement, useFormChanges } from "../shell/AppShell";
import { Icon } from "../ui/Icon";
import { Stepper } from "../assets/ItemFields";
import { useForm } from "../ui/useForm";

const RESULT: Record<LineResult, { label: string; tone: string }> = {
  found: { label: "Found", tone: "good" },
  moved: { label: "Found (moved)", tone: "good" },
  wrong_place: { label: "In the wrong place", tone: "warn" },
  other_site: { label: "From another site", tone: "warn" },
  unexpected: { label: "Unexpected", tone: "warn" },
  missing: { label: "Missing", tone: "warn" },
};

/** The tone of a summary entry's label. */
const LABEL_TONE: Record<string, string> = { Found: "good", "Found (moved)": "good", "Not checked": "muted" };

/** "2 rooms not checked: Lab A, Store. They will be shown as not checked." */
export const notCheckedText = (names: string[]) => `${names.length === 1 ? "1 room" : `${names.length} rooms`} not checked: ${names.join(", ")}. They will be shown as not checked.`;

type RecordAnswer = { line: AuditLine; formerTag: string | null } | { already: { placeId: string; placeName: string; lineId: string }; formerTag: string | null };

const auditUrl = (auditId: string, query = "") => `/api/audits?id=${encodeURIComponent(auditId)}${query}`;

export function AuditScreen({ auditId, room }: { auditId: string; room?: string }) {
  const shell = useManagement();
  const canWrite = shell.summary.canAddItems;
  const back=shell.hosted?"/audits?lab="+shell.summary.labs[0]?.id:"/audits";
  const [audit, setAudit] = useState<AuditDetail | null>(null);
  const [summary, setSummary] = useState<AuditSummaryView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<"finish" | "cancel" | null>(null);
  /** Room scans queued or being sent: the audit is not finished or cancelled under them. */
  const [scansWaiting, setScansWaiting] = useState(0);
  const finishButton = useRef<HTMLButtonElement>(null);
  /** Closing a confirmation without saving puts focus back on the header's Finish audit. */
  const closeConfirm = () => {
    setConfirming(null);
    setTimeout(() => finishButton.current?.focus(), 0);
  };
  // Reads can overlap (each scan reads the audit again): only the newest one is shown.
  const loads = useRef(0);

  const load = useCallback(async () => {
    try {
      const turn = ++loads.current;
      const detail = (await read<{ audit: AuditDetail }>(auditUrl(auditId))).audit;
      if (turn !== loads.current) return;
      setAudit(detail);
      setLoadError(null);
      if (detail.status !== "open") {
        const nextSummary = (await read<{ summary: AuditSummaryView }>(auditUrl(auditId, "&view=summary"))).summary;
        if (turn === loads.current) setSummary(nextSummary);
      }
    } catch (error) {
      setLoadError(loadFailureText(error));
    }
  }, [auditId]);
  useEffect(() => void load(), [load]);
  useFormChanges(load);

  if (loadError && !audit) {
    return (
      <div className="stack-lg">
        <nav aria-label="Breadcrumb">
          <Link href={back} className="back-link">
            <Icon name="back" size={16} /> Asset audits
          </Link>
        </nav>
        <p className="notice" role="status">
          <Icon name="info" /> {loadError}
          <button type="button" className="button quiet" onClick={() => void load()}>
            Refresh
          </button>
        </p>
      </div>
    );
  }
  if (!audit) return <div className="skeleton" role="status" aria-busy="true" aria-label="Loading the audit" />;

  const status = AUDIT_STATUS[audit.status];
  const open = audit.status === "open";
  const writable = open && canWrite;

  return (
    <div className="stack-lg">
      <nav aria-label="Breadcrumb">
        <Link href={back} className="back-link">
          <Icon name="back" size={16} /> Asset audits
        </Link>
      </nav>
      <header className="page-head">
        <div>
          <div className="item-title">
            <span className="tag large">{audit.ref}</span>
            <h1>Audit of {audit.labName}</h1>
            <span className="status-chip" data-tone={status.tone} data-testid="audit-status">
              <Icon name={status.icon} size={16} /> {status.label}
            </span>
          </div>
          <p className="muted">
            {auditDates(audit)}
            {audit.status === "cancelled" && audit.cancelReason ? ` Cancelled: ${audit.cancelReason}` : ""}
            {audit.note ? ` Note: ${audit.note}` : ""}
          </p>
        </div>
        <div className="actions">
          {/* While a confirmation is open its own buttons are the only Finish and Cancel on the page. */}
          {writable && !confirming && (
            <>
              <button type="button" className="button primary" ref={finishButton} disabled={scansWaiting > 0} onClick={() => setConfirming("finish")}>
                <Icon name="check" /> Finish audit
              </button>
              <button type="button" className="button quiet" disabled={scansWaiting > 0} onClick={() => setConfirming("cancel")}>
                Cancel audit
              </button>
            </>
          )}
          {!open && (
            <button type="button" className="button quiet" onClick={() => window.print()}>
              Print
            </button>
          )}
        </div>
      </header>

      {loadError && (
        <p className="notice" role="status">
          <Icon name="info" /> {loadError}
          <button type="button" className="button quiet" onClick={() => void load()}>
            Refresh
          </button>
        </p>
      )}

      {writable && confirming === "finish" && (
        <FinishConfirm
          audit={audit}
          scansWaiting={scansWaiting > 0}
          onClose={closeConfirm}
          onDone={() => {
            setConfirming(null);
            shell.toast({ message: `Finished ${audit.ref}.` });
            void load();
          }}
          onStale={() => void load()}
        />
      )}
      {writable && confirming === "cancel" && (
        <CancelConfirm
          audit={audit}
          scansWaiting={scansWaiting > 0}
          onClose={closeConfirm}
          onDone={() => {
            setConfirming(null);
            shell.toast({ message: `Cancelled ${audit.ref}.` });
            void load();
          }}
          onStale={() => void load()}
        />
      )}

      {open ? (
        <>
          <RoomsList audit={audit} room={room} hosted={shell.hosted}/>
          {room && <RoomView key={room} audit={audit} placeId={room} writable={writable} onChanged={() => void load()} onWaiting={setScansWaiting} />}
        </>
      ) : summary ? (
        <SummaryView summary={summary} />
      ) : (
        <div className="skeleton" role="status" aria-busy="true" aria-label="Loading the summary" />
      )}
    </div>
  );
}

function RoomsList({ audit, room, hosted }: { audit: AuditDetail; room?: string; hosted?:boolean }) {
  return (
    <section className="card stack" aria-labelledby="audit-rooms-title">
      <h2 id="audit-rooms-title">Rooms</h2>
      <p className="muted">
        {audit.counts.roomsDone} of {audit.counts.rooms} {audit.counts.rooms === 1 ? "room" : "rooms"} done. {countsText(audit.counts)}.
      </p>
      {audit.rooms.length === 0 ? (
        <p className="muted">This site has no rooms. Each top-level place on the Places page is a room.</p>
      ) : (
        <ul className="recent-list" data-testid="audit-rooms">
          {audit.rooms.map((entry) => (
            <li key={entry.placeId}>
              <Link href={`/audits/${audit.id}?room=${entry.placeId}`+(hosted?"&lab="+audit.labId:"")} aria-current={entry.placeId === room ? "true" : undefined} className="lab-name">
                {entry.name}
              </Link>
              <span className="muted">
                {entry.recorded} recorded, {entry.expected} expected{entry.missing !== null ? `, ${entry.missing} missing` : ""}
              </span>
              {entry.done ? (
                <span className="status-chip" data-tone="good">
                  <Icon name="check" size={16} /> Done
                </span>
              ) : (
                <span className="status-chip" data-tone="muted">
                  Not checked
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {!room && audit.rooms.length > 0 && <p className="muted">Choose a room to record what is in it.</p>}
    </section>
  );
}

function RoomView({
  audit,
  placeId,
  writable,
  onChanged,
  onWaiting,
}: {
  audit: AuditDetail;
  placeId: string;
  writable: boolean;
  onChanged: () => void;
  onWaiting: (count: number) => void;
}) {
  const [data, setData] = useState<AuditRoom | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loads = useRef(0);
  const load = useCallback(async () => {
    try {
      const turn = ++loads.current;
      const next = (await read<{ room: AuditRoom }>(auditUrl(audit.id, `&room=${encodeURIComponent(placeId)}`))).room;
      // Several scans in a row read the room several times: only the newest read is shown.
      if (turn !== loads.current) return;
      setData(next);
      setError(null);
    } catch (failure) {
      setError(loadFailureText(failure));
    }
  }, [audit.id, placeId]);
  useEffect(() => void load(), [load]);

  /** After any write in the room: the room and the audit's counts and version are read again. */
  const refresh = () => {
    void load();
    onChanged();
  };

  if (error && !data) {
    return (
      <p className="notice" role="status">
        <Icon name="info" /> {error}
        <button type="button" className="button quiet" onClick={() => void load()}>
          Refresh
        </button>
      </p>
    );
  }
  if (!data) return <div className="skeleton" role="status" aria-busy="true" aria-label="Loading the room" />;

  const expectedIds = new Set(data.groups.flatMap((group) => group.items.map((item) => item.itemId)));
  const groups = data.groups.filter((group) => group.items.length > 0);

  return (
    <section className="card stack" aria-labelledby="audit-room-title" data-testid="audit-room">
      <div className="item-title">
        <h2 id="audit-room-title">{data.name}</h2>
        {data.done ? (
          <span className="status-chip" data-tone="good">
            <Icon name="check" size={16} /> Done
          </span>
        ) : (
          <span className="status-chip" data-tone="muted">
            Not checked
          </span>
        )}
      </div>

      {writable && <ScanBox auditId={audit.id} placeId={data.placeId} onRecorded={refresh} onWaiting={onWaiting} />}

      <div className="stack" data-testid="expected-items">
        {groups.length === 0 ? (
          <p className="muted">No items are recorded as kept in this room.</p>
        ) : (
          groups.map((group) => (
            <div className="stack" key={group.placeId}>
              <h3>{group.path}</h3>
              <table className="plain-table">
                <thead>
                  <tr>
                    <th scope="col">Item</th>
                    <th scope="col">State</th>
                    {writable && <th scope="col">Record</th>}
                  </tr>
                </thead>
                <tbody>
                  {group.items.map((item) => {
                    // The item's line in this room, if any: a group recorded here keeps its count form, even counted 0.
                    const line = data.lines.find((entry) => entry.itemId === item.itemId);
                    return (
                      <tr key={item.itemId}>
                        <td data-label="Item">
                          <span className="tag small">{item.tag}</span> {item.name}
                        </td>
                        <td data-label="State">
                          <ItemState item={item} />
                        </td>
                        {writable && (
                          <td data-label="Record">
                            {line && line.expectedQuantity !== null ? (
                              <CountForm auditId={audit.id} line={line} onSaved={refresh} />
                            ) : (
                              <Tick auditId={audit.id} placeId={data.placeId} item={item} onRecorded={refresh} />
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ))
        )}
      </div>

      <div className="stack" data-testid="recorded-lines">
        <h3>Recorded here</h3>
        {data.lines.length === 0 ? (
          <p className="muted">Nothing recorded in this room yet.</p>
        ) : (
          <table className="plain-table">
            <thead>
              <tr>
                <th scope="col">Scanned</th>
                <th scope="col">Result</th>
                <th scope="col">Note</th>
                <th scope="col">Recorded</th>
                {writable && <th scope="col">Action</th>}
              </tr>
            </thead>
            <tbody>
              {data.lines.map((line) => {
                // A group counted 0 was not seen: it reads as missing here, as on its expected row and in the summary.
                const result = line.expectedQuantity !== null && line.quantity === 0 ? RESULT.missing : RESULT[line.result];
                const note = [line.note, line.itemPlace ? `Kept in ${line.itemPlace}` : null, line.itemLab ? `Belongs to ${line.itemLab}` : null].filter(Boolean).join("; ");
                const countHere = line.expectedQuantity !== null && line.itemId !== null && !expectedIds.has(line.itemId) && line.result !== "other_site";
                return (
                  <tr key={line.id}>
                    <td data-label="Scanned">
                      {line.tag ? (
                        <>
                          <span className="tag small">{line.tag}</span> {line.name}
                          {line.scannedText.toLowerCase() !== line.tag.toLowerCase() && <span className="muted"> (scanned as {line.scannedText})</span>}
                        </>
                      ) : (
                        <span className="tag small">{line.scannedText}</span>
                      )}
                    </td>
                    <td data-label="Result">
                      <span className="status-chip" data-tone={result.tone}>
                        {result.label}
                      </span>
                    </td>
                    <td data-label="Note">{note}</td>
                    <td data-label="Recorded">
                      {line.recordedBy}, {formatDateTime(line.recordedAt)}
                    </td>
                    {writable && (
                      <td data-label="Action">
                        {line.itemId && line.result === "wrong_place" && <MoveHere auditId={audit.id} line={line} onMoved={refresh} />}
                        {countHere && <CountForm auditId={audit.id} line={line} onSaved={refresh} />}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {writable && (
        <RoomDone
          auditId={audit.id}
          room={data}
          onSaved={(next) => {
            setData(next);
            onChanged();
          }}
          onStale={refresh}
        />
      )}
    </section>
  );
}

function ItemState({ item }: { item: RoomItem }) {
  switch (item.state) {
    case "found":
      return (
        <>
          <span className="status-chip" data-tone="good">
            Found
          </span>
          {item.note && <span className="muted"> {item.note}</span>}
        </>
      );
    case "missing":
      return (
        <span className="status-chip" data-tone="warn">
          {item.note ?? "Missing"}
        </span>
      );
    case "elsewhere":
      return (
        <span className="status-chip" data-tone="info">
          Recorded in {item.note}
        </span>
      );
    case "checked_out":
      return (
        <span className="status-chip" data-tone="info">
          {item.note}
        </span>
      );
    default:
      return (
        <span className="status-chip" data-tone="muted">
          Not found yet
        </span>
      );
  }
}

/** What the scan box said about one scan: newest first. */
type Said = { key: number; text: string; refused: boolean };

const NOT_CONFIRMED = "could not confirm it was recorded. Scan it again: an item is never recorded twice.";

function describe(answer: RecordAnswer, code: string) {
  if ("already" in answer) return `${code}: Already recorded in ${answer.already.placeName}.`;
  const { line } = answer;
  const extra =
    line.result === "wrong_place" && line.itemPlace
      ? `It is recorded as kept in ${line.itemPlace}.`
      : line.result === "other_site" && line.itemLab
        ? `It belongs to ${line.itemLab}.`
        : line.note
          ? `${line.note}.`
          : "";
  const former = answer.formerTag && line.tag ? ` ${answer.formerTag} is a former tag of ${line.tag}.` : "";
  return `${line.tag ?? line.scannedText}: ${RESULT[line.result].label}${extra ? `. ${extra}` : ""}${former}`;
}

/**
 * The room scan box: a handheld scanner types the tag and presses Enter.
 * - Enter takes the code and clears the box at once, so the next scan never lands on top of this one.
 * - Codes wait in a queue and are sent one at a time, in order, each under its own request identity.
 * - Each answer is said as it arrives; focus stays in the box throughout.
 */
function ScanBox({ auditId, placeId, onRecorded, onWaiting }: { auditId: string; placeId: string; onRecorded: () => void; onWaiting: (count: number) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const {hosted}=useManagement();
  const queue = useRef<string[]>([]);
  const sending = useRef(false);
  const [waiting, setWaitingHere] = useState(0);
  /** The count is shown here and told to the page, which holds Finish and Cancel until it is 0. */
  const setWaiting = (count: number) => {
    setWaitingHere(count);
    onWaiting(count);
  };
  const [said, setSaid] = useState<Said[]>([]);
  const counter = useRef(0);

  const say = (line: string, refused: boolean) => setSaid((list) => [{ key: ++counter.current, text: line, refused }, ...list].slice(0, 5));

  async function send(code: string) {
    const requestId = newRequestId();
    // An answer that never came is asked once more under the same identity, which the host applies only once.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return say(describe(await write<RecordAnswer>("audit.record", { auditId, placeId, code }, requestId), code), false);
      } catch (failure) {
        if (definitelyRejected(failure)) return say(`${code}: ${saveFailureText(failure)}`, true);
      }
    }
    say(`${code}: ${NOT_CONFIRMED}`, true);
  }

  async function drain() {
    if (sending.current) return;
    sending.current = true;
    while (queue.current.length > 0) {
      await send(queue.current[0]!);
      queue.current.shift();
      setWaiting(queue.current.length);
      onRecorded();
    }
    sending.current = false;
  }

  const latest = said[0];
  return (
    <form
      className="toolbar"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const code = text.trim();
        setText("");
        input.current?.focus();
        if (!code) return;
        queue.current.push(code);
        setWaiting(queue.current.length);
        void drain();
      }}
    >
      <div className="field grow">
        <label className="label" htmlFor="audit-scan">
          Scan or type a tag
        </label>
        <div className="search-row">
          <input id="audit-scan" ref={input} type="search" value={text} onChange={(event) => setText(event.target.value)} autoComplete="off" autoFocus aria-describedby="audit-scan-result" />
          <button type="submit" className="button">
            Record
          </button>
        </div>
      </div>
      {hosted && <TagPhoto enter={setText}/>}
      <p role="status" id="audit-scan-result" data-testid="scan-result" className={latest?.refused ? "error-text" : undefined}>
        {latest?.text ?? ""}
      </p>
      {waiting > 0 && (
        <p className="muted">
          Recording {waiting} {waiting === 1 ? "scan" : "scans"}…
        </p>
      )}
      {said.length > 1 && (
        <ul className="bullets" aria-label="Earlier scans">
          {said.slice(1).map((entry) => (
            <li key={entry.key} className={entry.refused ? "error-text" : "muted"}>
              {entry.text}
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}

/** A tick records an expected item as found here, the way a scan of its tag would. */
function Tick({ auditId, placeId, item, onRecorded }: { auditId: string; placeId: string; item: RoomItem; onRecorded: () => void }) {
  const form = useForm(`audit:tick:${auditId}:${item.itemId}`, null);
  const done = item.state === "found" || item.state === "elsewhere";
  return (
    <>
      <label className="choice">
        <input
          type="checkbox"
          checked={item.state === "found"}
          disabled={done || form.busy}
          onChange={() => void form.save("audit.record", { auditId, placeId, code: item.tag }, onRecorded, onRecorded)}
        />
        <span>
          Found<span className="visually-hidden"> {item.tag}</span>
        </span>
      </label>
      {form.problem}
    </>
  );
}

/** How many of a group were found, from 0 to the group's quantity. */
function CountForm({ auditId, line, onSaved }: { auditId: string; line: AuditLine; onSaved: () => void }) {
  const of = line.expectedQuantity ?? 0;
  const form = useForm(`audit:count:${line.id}`, line.quantity ?? of);
  const id = `audit-count-${line.id}`;
  return (
    <form
      className="stack"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.save("audit.count", { auditId, lineId: line.id, quantity: form.value }, onSaved, onSaved);
      }}
    >
      <div className="field">
        <label className="label" htmlFor={id}>
          How many found, of {of}
          <span className="visually-hidden"> ({line.tag})</span>
        </label>
        <Stepper id={id} value={form.value} min={0} onChange={(value) => form.set(Math.min(value, of))} />
      </div>
      {form.problem}
      <button type="submit" className="button small" disabled={form.busy}>
        {form.busy ? "Saving…" : "Save count"}
      </button>
    </form>
  );
}

function MoveHere({ auditId, line, onMoved }: { auditId: string; line: AuditLine; onMoved: () => void }) {
  const form = useForm(`audit:move:${line.id}`, null);
  const {hosted}=useManagement();
  if(hosted) return <>
    <Confirm title={"Move it here: "+line.tag} disabled={form.busy}
      accept={()=>void form.save("audit.move",{auditId,lineId:line.id,version:line.itemVersion},onMoved,onMoved)}>
      Move {line.tag} from {line.itemPlace??"an unspecified location"} to {line.placeName}? This changes its recorded place.
    </Confirm>{form.problem}
  </>;
  return (
    <>
      <button
        type="button"
        className="button small"
        disabled={form.busy}
        aria-label={`Move it here: ${line.tag ?? line.scannedText}`}
        onClick={() => void form.save("audit.move", { auditId, lineId: line.id, version: line.itemVersion ?? 0 }, onMoved, onMoved)}
      >
        <Icon name="move" size={16} /> Move it here
      </button>
      {form.problem}
    </>
  );
}

function RoomDone({ auditId, room, onSaved, onStale }: { auditId: string; room: AuditRoom; onSaved: (room: AuditRoom) => void; onStale: () => void }) {
  const form = useForm(`audit:room:${auditId}:${room.placeId}`, null);
  return (
    <>
      {form.problem}
      <div className="actions">
        <button
          type="button"
          className={room.done ? "button" : "button primary"}
          disabled={form.busy}
          onClick={() => void form.save<{ room: AuditRoom }>(room.done ? "audit.room.reopen" : "audit.room.done", { auditId, placeId: room.placeId }, (result) => onSaved(result.room), onStale)}
        >
          {room.done ? (
            "Reopen room"
          ) : (
            <>
              <Icon name="check" /> Mark room done
            </>
          )}
        </button>
      </div>
    </>
  );
}

type ConfirmProps = { audit: AuditDetail; scansWaiting: boolean; onClose: () => void; onDone: () => void; onStale: () => void };

function FinishConfirm({ audit, scansWaiting, onClose, onDone, onStale }: ConfirmProps) {
  const form = useForm(`audit:finish:${audit.id}`, null);
  const [notChecked, setNotChecked] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  // Focus moves into the confirmation, so it is announced and Tab starts there.
  useEffect(() => title.current?.focus(), []);
  useEffect(() => {
    read<{ preview: { notChecked: string[] } }>(auditUrl(audit.id, "&view=finish-preview"))
      .then((result) => setNotChecked(result.preview.notChecked))
      .catch((failure) => setError(loadFailureText(failure)));
  }, [audit.id, audit.version]);

  return (
    <div className="card stack" role="alertdialog" aria-labelledby="finish-audit-title">
      <h2 id="finish-audit-title" ref={title} tabIndex={-1}>
        Finish {audit.ref}?
      </h2>
      {error ? (
        <p className="notice" role="status">
          <Icon name="info" /> {error}
        </p>
      ) : notChecked === null ? (
        <div className="skeleton" role="status" aria-busy="true" aria-label="Loading the rooms not checked" />
      ) : (
        <p>{notChecked.length > 0 ? notCheckedText(notChecked) : "Every room is marked done."}</p>
      )}
      <p>Missing {audit.counts.missing??0} · Unexpected {audit.counts.unexpected} · Wrong place {audit.counts.wrongPlace} · Moved {audit.counts.moved}</p>
      <p className="muted">Finishing records what is missing in the rooms marked done and sets the last verified date on every item found. A finished audit cannot be changed.</p>
      <form
        className="stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void form.save("audit.finish", { auditId: audit.id, version: audit.version }, onDone, onStale);
        }}
      >
        {form.problem}
        <div className="actions">
          <button type="submit" className="button primary" disabled={form.busy || notChecked === null || scansWaiting}>
            {form.busy ? "Saving…" : "Finish audit"}
          </button>
          <button
            type="button"
            className="button quiet"
            disabled={form.busy}
            onClick={() => {
              form.abandon();
              onClose();
            }}
          >
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}

const REASON_NEEDED = "Say why the audit is being cancelled.";

function CancelConfirm({ audit, scansWaiting, onClose, onDone, onStale }: ConfirmProps) {
  const form = useForm(`audit:cancel:${audit.id}`, { reason: "" });
  const [reasonError, setReasonError] = useState<string | null>(null);
  const id = "audit-cancel-reason";
  return (
    <div className="card stack" role="alertdialog" aria-labelledby="cancel-audit-title">
      <h2 id="cancel-audit-title">Cancel {audit.ref}?</h2>
      <p>The audit and what was recorded in it are kept, marked as cancelled. Nothing is set on the items, and it cannot be opened again.</p>
      <form
        className="stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!form.value.reason.trim()) return setReasonError(REASON_NEEDED);
          setReasonError(null);
          void form.save("audit.cancel", { auditId: audit.id, version: audit.version, reason: form.value.reason }, onDone, onStale, (failure) =>
            setReasonError(failure.issues.find((issue) => issue.path === "reason")?.message ?? null),
          );
        }}
      >
        <div className="field">
          <label className="label" htmlFor={id}>
            Reason
          </label>
          <textarea
            id={id}
            rows={3}
            value={form.value.reason}
            onChange={(event) => form.set({ reason: event.target.value })}
            aria-invalid={reasonError ? true : undefined}
            aria-describedby={reasonError ? `${id}-error` : undefined}
            autoFocus
          />
          {reasonError && (
            <span className="error-text" id={`${id}-error`}>
              {reasonError}
            </span>
          )}
        </div>
        {!reasonError && form.problem}
        <div className="actions">
          <button type="submit" className="button primary" disabled={form.busy || scansWaiting}>
            {form.busy ? "Saving…" : "Cancel audit"}
          </button>
          <button
            type="button"
            className="button quiet"
            disabled={form.busy}
            onClick={() => {
              form.abandon();
              onClose();
            }}
          >
            Keep it open
          </button>
        </div>
      </form>
    </div>
  );
}

const LIST_ORDER: (keyof SummaryLists)[] = ["found", "notActive", "moved", "wrongPlace", "otherSite", "unexpected", "missing", "notChecked"];

/** The record of a finished or cancelled audit, room by room. It prints with the shared print rules. */
function SummaryView({ summary }: { summary: AuditSummaryView }) {
  const cancelled = summary.status === "cancelled";
  const facts: [string, number][] = [
    ["Found", summary.counts.found],
    ["Found but not active", summary.counts.notActive],
    ["Found (moved)", summary.counts.moved],
    ["In the wrong place", summary.counts.wrongPlace],
    ["From another site", summary.counts.otherSite],
    ["Unexpected", summary.counts.unexpected],
    ...(cancelled ? [] : ([["Missing", summary.counts.missing]] as [string, number][])),
    ["Rooms not checked", summary.counts.roomsNotChecked],
  ];
  return (
    <div className="stack-lg" data-testid="audit-summary">
      <section className="card stack" aria-labelledby="audit-summary-title">
        <h2 id="audit-summary-title">Summary</h2>
        <dl className="facts" data-testid="summary-counts">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </section>
      {summary.rooms.map((room) => {
        // An item found but retired, lost or archived carries its own label, so the table matches the count above.
        const entries: SummaryEntry[] = LIST_ORDER.flatMap((key) => (key === "notActive" ? room.lists[key].map((entry) => ({ ...entry, label: "Found but not active" })) : room.lists[key]));
        const titleId = `summary-room-${room.placeId}`;
        return (
          <section className="card stack" aria-labelledby={titleId} key={room.placeId}>
            <div className="item-title">
              <h2 id={titleId}>{room.name}</h2>
              {room.done ? (
                <span className="status-chip" data-tone="good">
                  <Icon name="check" size={16} /> Done
                </span>
              ) : (
                <span className="status-chip" data-tone="muted">
                  Not checked
                </span>
              )}
            </div>
            {entries.length === 0 ? (
              <p className="muted">Nothing was recorded in this room.</p>
            ) : (
              <table className="plain-table">
                <thead>
                  <tr>
                    <th scope="col">Item</th>
                    <th scope="col">Result</th>
                    <th scope="col">Note</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((entry, index) => {
                    const note = [entry.note, entry.itemPlace ? `Kept in ${entry.itemPlace}` : null, entry.itemLab ? `Belongs to ${entry.itemLab}` : null].filter(Boolean).join("; ");
                    return (
                      <tr key={`${entry.lineId ?? entry.itemId ?? "entry"}-${entry.label}-${index}`}>
                        <td data-label="Item">
                          <span className="tag small">{entry.tag ?? entry.scannedText}</span>{" "}
                          {entry.itemId ? <Link href={`/inventory/${entry.itemId}`}>{entry.name}</Link> : entry.name}
                        </td>
                        <td data-label="Result">
                          <span className="status-chip" data-tone={LABEL_TONE[entry.label] ?? "warn"}>
                            {entry.label}
                          </span>
                        </td>
                        <td data-label="Note">{note}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </section>
        );
      })}
    </div>
  );
}
