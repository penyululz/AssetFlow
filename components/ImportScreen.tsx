"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { ApiError, upload } from "@/lib/client/api";
import { formatDate } from "@/lib/client/format";
import { fridayOnOrAfter, isDate, isFriday, todayIn } from "@/lib/domain/weeks";
import { useKept } from "@/lib/client/save";
import { useShell } from "./AppShell";
import { Icon } from "./Icon";
import { JobCancel, JobProgress, jobOpen, useJob } from "./JobsScreen";
import { useForm } from "./useForm";

type Preview = {
  fileId: string;
  fileName: string;
  rooms: { room: string; items: number; suggestedLabId: string | null }[];
  weeks: { sheet: string; weekEnding: string | null; dateNote: string | null; preparedBy: string | null; rows: number; skipped: number }[];
  /** `productType` and `productTypeBy` are absent from a workbook read before they were shown. */
  items: { room: string; item: string; tag?: string; type: string | null; baseline: number | null; largestWeek: number; quantity: number; inRegister: boolean; since: string | null; productType?: string | null; productTypeBy?: "type" | "name" | null }[];
  work?: { sheet: string; row: number; room: string; item: string; tag?: string | null; quantity: number; fault: string | null; issueType: string | null; unknownFault: boolean; action: string | null; actionChoice: string | null; priority?: string | null; due?: string | null; owner: string | null; ownerKnown: boolean; ownerAmbiguous?: boolean; resolved: boolean }[];
  workCount?: number;
  problems: { sheet: string; row: number | null; message: string }[];
  problemCount: number;
};
type Result = { issuesRaised?: number; workRaised?: number; alreadyOpen?: number; created: number; existing: number; recorded: number; skipped: { sheet: string | null; room: string; item: string; reason: string }[]; weeks: { sheet: string; weekEnding: string }[]; note: string };
type Stage = { readJob?: string; importJob?: string; rooms?: Record<string, string> };
type Choices = { rooms: Record<string, string>; weeks: Record<string, { use: boolean; date: string }>; raise?: boolean };

/** Bringing in the weekly-report workbooks the labs kept before: read first, look, then import. */
export function ImportScreen({ job }: { job?: string }) {
  const shell = useShell();
  const admin = shell.user.role === "administrator";
  // Which workbook is being worked on is kept, so leaving the page (or the host doing the work) loses nothing.
  const stage = useKept<Stage>(shell.user.id, "import:stage", job ? { readJob: job } : {});
  const reading = useJob(stage.value.readJob ?? null);
  const importing = useJob(stage.value.importJob ?? null);
  const preview = reading.job?.status === "done" && reading.job.kind === "workbook.read" ? (reading.job.result as Preview) : null;
  const result = importing.job?.status === "done" ? (importing.job.result as Result) : null;

  if (!admin) {
    return (
      <div className="stack-lg">
        <header className="page-head">
          <h1>Import a workbook</h1>
        </header>
        <p className="muted">Only an administrator can import a workbook.</p>
      </div>
    );
  }
  return (
    <div className="stack-lg">
      <header className="page-head">
        <div>
          <h1>Import a workbook</h1>
          <p className="muted">For assets and weekly checks recorded in an Excel workbook: the one AssetFlow makes for the purpose, or the weekly-report workbooks kept before it. The workbook is read first and nothing is saved until you have looked at what was found and chosen to import it.</p>
        </div>
        {(stage.value.readJob || stage.value.importJob) && !(importing.job && jobOpen(importing.job)) && (
          <button type="button" className="button quiet" onClick={() => stage.clear()}>
            Start with another workbook
          </button>
        )}
      </header>

      {/* Where this workbook is on its way in. It only reports the stage; it starts and saves nothing. */}
      <ol className="flow" aria-label="Import stages" data-testid="import-stages">
        {(["Get a workbook and choose it", "Read the workbook", "Review and confirm", "Import and result"] as const).map((label, index) => {
          const current = stage.value.importJob ? 3 : preview ? 2 : stage.value.readJob ? 1 : 0;
          return (
            <li key={label} aria-current={index === current ? "step" : undefined} data-done={index < current || undefined}>
              <span className="step-number">{index + 1}</span>
              <span>{label}</span>
            </li>
          );
        })}
      </ol>

      {!stage.value.readJob && <TemplateCard />}
      {!stage.value.readJob && <UploadForm onStarted={(readJob) => stage.set({ readJob })} />}

      {stage.value.readJob && !preview && (
        <section className="card stack" aria-label="Reading the workbook">
          {reading.error && <p className="notice" role="status">{reading.error}</p>}
          {reading.job ? <JobProgress job={reading.job} /> : !reading.error && <div className="skeleton" role="status" aria-busy="true" aria-label="Loading" />}
          {reading.job && reading.job.kind !== "workbook.read" && <p className="error-text">That is not a workbook that was read for import.</p>}
        </section>
      )}

      {preview && !stage.value.importJob && <PreviewForm key={preview.fileId} preview={preview} onStarted={(importJob, rooms) => stage.set({ ...stage.value, importJob, rooms })} />}

      {stage.value.importJob && (
        <section className="card stack" aria-labelledby="import-progress" data-testid="import-progress">
          <h2 id="import-progress">Importing {preview?.fileName ?? "the workbook"}</h2>
          {importing.error && <p className="notice" role="status">{importing.error}</p>}
          {importing.job ? <JobProgress job={importing.job} /> : !importing.error && <div className="skeleton" role="status" aria-busy="true" aria-label="Loading" />}
          {importing.job && <JobCancel job={importing.job} onChanged={() => undefined} />}
          {importing.job && jobOpen(importing.job) && <p className="muted">You can leave this page. The import carries on, and its result will be here and on the <Link href="/jobs">Background work</Link> page.</p>}
          {importing.job && (importing.job.status === "failed" || importing.job.status === "cancelled") && (
            <p className="notice" role="status">
              <Icon name="info" /> What had been imported before it stopped is kept. Importing the same workbook again carries on without repeating anything.
            </p>
          )}
          {result && <ResultView result={result} rooms={stage.value.rooms ?? {}} />}
        </section>
      )}
    </div>
  );
}

/** The workbook to fill in: its columns and lists are this system's own, and for a lab it comes with what the lab has. */
function TemplateCard() {
  const shell = useShell();
  const [labId, setLabId] = useState("");
  const [week, setWeek] = useState(() => fridayOnOrAfter(todayIn()));
  const valid = isDate(week) && isFriday(week);
  return (
    <section className="card stack" aria-labelledby="import-template" data-testid="import-template">
      <h2 id="import-template">Get a workbook to fill in</h2>
      <p className="muted">Its columns are AssetFlow&apos;s own fields and its lists are your lists as they are now. Choose a site to have its assets listed, each with its asset ID, ready for the week&apos;s check.</p>
      <div className="form-grid">
        <div className="field">
          <label className="label" htmlFor="template-lab">
            Site
          </label>
          <select id="template-lab" value={labId} onChange={(event) => setLabId(event.target.value)}>
            <option value="">A blank workbook</option>
            {shell.summary.labs.map((lab) => (
              <option key={lab.id} value={lab.id}>
                {lab.code} – {lab.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="label" htmlFor="template-week">
            Week ending (a Friday)
          </label>
          <input id="template-week" type="date" value={week} onChange={(event) => setWeek(event.target.value)} aria-invalid={!valid || undefined} aria-describedby={valid ? undefined : "template-week-issue"} />
          {!valid && (
            <span className="error-text" id="template-week-issue" role="alert">
              Reporting weeks end on a Friday.
            </span>
          )}
        </div>
      </div>
      <div className="actions">
        {valid ? (
          <a className="button" href={`/api/workbook-template?week=${week}${labId ? `&lab=${labId}` : ""}`} download>
            Download the workbook
          </a>
        ) : (
          <button type="button" className="button" disabled>
            Download the workbook
          </button>
        )}
      </div>
    </section>
  );
}

function UploadForm({ onStarted }: { onStarted: (jobId: string) => void }) {
  const form = useForm<{ fileId: string | null; fileName: string | null }>("import:upload", { fileId: null, fileName: null });
  const input = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [issue, setIssue] = useState<string | null>(null);
  async function submit() {
    setIssue(null);
    let fileId = form.value.fileId;
    if (!fileId) {
      if (!picked) return setIssue("Choose the workbook.");
      setSending(true);
      try {
        const stored = await upload(picked, "import");
        fileId = stored.id;
        form.set({ fileId, fileName: stored.name });
      } catch (failure) {
        setSending(false);
        return setIssue(failure instanceof ApiError ? failure.message : "The workbook could not be sent.");
      }
      setSending(false);
    }
    await form.save<{ job: { id: string } }>("job.start", { kind: "workbook.read", payload: { fileId } }, (started) => onStarted(started.job.id), () => undefined, (failure) => setIssue(failure.issues[0]?.message ?? failure.message));
  }
  return (
    <form
      className="card stack"
      noValidate
      data-testid="import-upload"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h2>1. Choose the filled-in workbook</h2>
      <div className="field">
        <label className="label" htmlFor="import-file">
          Excel workbook (.xlsx)
        </label>
        {form.value.fileId ? (
          <p id="import-file">{form.value.fileName} has been sent and is waiting to be read.</p>
        ) : (
          <input id="import-file" ref={input} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => setPicked(event.target.files?.[0] ?? null)} aria-describedby="import-file-hint" aria-invalid={Boolean(issue) || undefined} />
        )}
        <span className="hint" id="import-file-hint">
          The workbook from above, filled in, or an older one with weekly tabs that have the columns Room, Equipment / item, Quantity and Condition. Up to 20 MB. Your copy is not changed.
        </span>
        {issue && <span className="error-text" role="alert">{issue}</span>}
      </div>
      {!issue && form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy || sending}>
          {sending ? "Sending the workbook…" : form.busy ? "Starting…" : "Read the workbook"}
        </button>
      </div>
    </form>
  );
}

function PreviewForm({ preview, onStarted }: { preview: Preview; onStarted: (jobId: string, rooms: Record<string, string>) => void }) {
  const shell = useShell();
  const labs = shell.summary.labs;
  const form = useForm<Choices>(`import:choices:${preview.fileId}`, {
    rooms: Object.fromEntries(preview.rooms.map((room) => [room.room, room.suggestedLabId ?? ""])),
    // A tab is ticked only when the workbook is clear about its week. The others wait for a date from you.
    weeks: Object.fromEntries(preview.weeks.map((week) => [week.sheet, { use: Boolean(week.weekEnding), date: week.weekEnding ?? "" }])),
    raise: true,
  });
  const [issue, setIssue] = useState<string | null>(null);
  const value = form.value;
  const rooms = Object.fromEntries(Object.entries(value.rooms).filter(([, labId]) => labId));
  const weeks = Object.fromEntries(Object.entries(value.weeks).filter(([, week]) => week.use).map(([sheet, week]) => [sheet, week.date]));
  const undated = Object.entries(value.weeks).filter(([, week]) => week.use && !week.date).map(([sheet]) => sheet);
  const toMake = preview.items.filter((item) => rooms[item.room]);
  // A workbook read before this screen showed problems and work does not say what its rows would raise: nothing
  // is raised from it until it has been read again.
  const stale = preview.work === undefined;
  const raise = value.raise !== false && !stale;
  const reported = (preview.work ?? []).filter((entry) => rooms[entry.room] && weeks[entry.sheet] !== undefined);

  return (
    <form
      className="stack-lg"
      noValidate
      data-testid="import-preview"
      onSubmit={(event) => {
        event.preventDefault();
        setIssue(null);
        if (Object.keys(rooms).length === 0) return setIssue("Say which site at least one room is.");
        if (undated.length) return setIssue(`Enter the week-ending Friday for ${undated.join(", ")}, or untick ${undated.length === 1 ? "it" : "them"}.`);
        void form.save<{ job: { id: string } }>("job.start", { kind: "workbook.import", payload: { fileId: preview.fileId, rooms, weeks, raise } }, (started) => onStarted(started.job.id, rooms), () => undefined, (failure) => setIssue(failure.issues[0]?.message ?? failure.message));
      }}
    >
      <section className="card stack" aria-labelledby="import-found">
        <h2 id="import-found">2. What was found in {preview.fileName}</h2>
        <p>
          {preview.weeks.length} weekly {preview.weeks.length === 1 ? "tab" : "tabs"}, {preview.items.length} items in {preview.rooms.length} {preview.rooms.length === 1 ? "room" : "rooms"}. Nothing has been imported yet.
        </p>
        {preview.problemCount > 0 && (
          <details open={preview.problemCount <= 12}>
            <summary>
              {preview.problemCount} {preview.problemCount === 1 ? "thing" : "things"} in the workbook cannot be used as they are
            </summary>
            <ul className="resolution-list" data-testid="import-problems">
              {preview.problems.map((problem, index) => (
                <li key={index}>
                  <strong>
                    {problem.sheet}
                    {problem.row ? `, row ${problem.row}` : ""}:
                  </strong>{" "}
                  {problem.message}
                </li>
              ))}
            </ul>
            {preview.problemCount > preview.problems.length && <p className="muted">The first {preview.problems.length} are shown.</p>}
            <p className="muted">Rows listed here are left out. Correct them in the workbook and read it again if they should be imported.</p>
          </details>
        )}
      </section>

      <section className="card stack" aria-labelledby="import-rooms">
        <h2 id="import-rooms">3. Which site is each room?</h2>
        <div className="form-grid">
          {preview.rooms.map((room) => (
            <div className="field" key={room.room}>
              <label className="label" htmlFor={`import-room-${room.room}`}>
                {room.room} ({room.items} {room.items === 1 ? "item" : "items"})
              </label>
              <select id={`import-room-${room.room}`} value={value.rooms[room.room] ?? ""} onChange={(event) => form.set({ ...value, rooms: { ...value.rooms, [room.room]: event.target.value } })}>
                <option value="">Do not import this room</option>
                {labs.map((lab) => (
                  <option key={lab.id} value={lab.id}>
                    {lab.code} – {lab.name}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </div>
      </section>

      <section className="card stack" aria-labelledby="import-weeks">
        <h2 id="import-weeks">4. Which week is each tab?</h2>
        <p className="muted">Each ticked tab is recorded as that week&apos;s inspection, as a draft. A week that already has results keeps them.</p>
        <ul className="resolution-list">
          {preview.weeks.map((week) => {
            const chosen = value.weeks[week.sheet] ?? { use: false, date: "" };
            const set = (next: Partial<{ use: boolean; date: string }>) => form.set({ ...value, weeks: { ...value.weeks, [week.sheet]: { ...chosen, ...next } } });
            return (
              <li key={week.sheet} className="stack" data-testid="import-week">
                <label className="check">
                  <input type="checkbox" checked={chosen.use} onChange={(event) => set({ use: event.target.checked })} /> <strong>{week.sheet}</strong>
                  <span className="muted">
                    {" "}
                    {week.rows} {week.rows === 1 ? "row" : "rows"}
                    {week.skipped ? `, ${week.skipped} left out` : ""}
                    {week.preparedBy ? `, prepared by ${week.preparedBy}` : ""}
                  </span>
                </label>
                {week.dateNote && (
                  <p className="notice" role="status">
                    <Icon name="warning" /> {week.dateNote}
                  </p>
                )}
                <div className="field">
                  <label className="label" htmlFor={`import-week-${week.sheet}`}>
                    Week ending (a Friday)
                  </label>
                  <input id={`import-week-${week.sheet}`} type="date" value={chosen.date} onChange={(event) => set({ date: event.target.value, use: true })} />
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="card stack" aria-labelledby="import-items">
        <h2 id="import-items">5. Items</h2>
        <p className="muted">An item the site already has a record of (the same asset ID, or the same name where the workbook gives no ID) is used as it is. A record is made for each of the others, with the quantity shown, marked as something the site already had. Where the workbook gives no asset ID, the site&apos;s next one is given; it can be changed on the record afterwards. That ID starts with the product type&apos;s tag prefix, such as PC for a desktop computer. The product type comes from the equipment type, or from the item&apos;s name when that is exactly a product type; otherwise none is given and the ID uses the kind letter.</p>
        {toMake.length === 0 ? (
          <p className="muted">Choose a site for a room to see its items.</p>
        ) : (
          <div className="table-scroll"><table className="plain-table">
            <thead>
              <tr>
                <th scope="col">Room</th>
                <th scope="col">Item</th>
                <th scope="col">Asset ID</th>
                <th scope="col">Product type, if a record is made</th>
                <th scope="col">Register baseline</th>
                <th scope="col">Most logged in a week</th>
                <th scope="col">Quantity if a record is made</th>
                <th scope="col">At the site since, if a record is made</th>
              </tr>
            </thead>
            <tbody>
              {toMake.map((item) => (
                <tr key={`${item.room}|${item.item}|${item.tag ?? ""}`}>
                  <td data-label="Room">{item.room}</td>
                  <td data-label="Item">{item.item}</td>
                  <td data-label="Asset ID">{item.tag || "Given automatically"}</td>
                  <td data-label="Product type, if a record is made">
                    {item.productType === undefined
                      ? "Read the workbook again to see this"
                      : item.productType
                        ? `${item.productType}${item.productTypeBy === "name" ? " (from the item's name)" : item.type && item.type.toLowerCase() !== item.productType.toLowerCase() ? ` (from “${item.type}”)` : ""}`
                        : item.type
                          ? `None: “${item.type}” is not one product type`
                          : "None"}
                  </td>
                  <td data-label="Register baseline">{item.baseline ?? "Not in the register"}</td>
                  <td data-label="Most logged in a week">{item.largestWeek || "None"}</td>
                  <td data-label="Quantity if a record is made">
                    {item.quantity || "No quantity: no record will be made"}
                    {item.baseline !== null && item.largestWeek > item.baseline ? " (more than the baseline)" : ""}
                  </td>
                  <td data-label="At the site since, if a record is made">{item.since ? `${formatDate(item.since)} (from the register)` : "The first imported week that lists it (assumed)"}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>

      <section className="card stack" aria-labelledby="import-work" data-testid="import-work">
        <h2 id="import-work">6. Problems and work the workbook reports</h2>
        {stale && (
          <p className="notice" role="status">
            <Icon name="info" /> This workbook was read before problems and work could be shown here, so none will be raised from it. Choose &ldquo;Start with another workbook&rdquo; and read it again to see and raise them.
          </p>
        )}
        <label className="check">
          <input type="checkbox" checked={raise} disabled={stale} onChange={(event) => form.set({ ...value, raise: event.target.checked })} /> Raise these as issues and work orders
        </label>
        <p className="muted">A problem the asset already has open, of the same type, is not raised again, and neither is unfinished work with the same title. Nothing is resolved or closed by an import. Rows the workbook marks as resolved raise nothing.</p>
        {reported.length === 0 ? (
          <p className="muted">{(preview.workCount ?? 0) === 0 ? "No row in this workbook reports a problem or asks for work." : "Choose a site and a week to see what their rows report."}</p>
        ) : (
          <div className="table-scroll"><table className="plain-table">
            <thead>
              <tr>
                <th scope="col">Tab and row</th>
                <th scope="col">Item</th>
                <th scope="col">Units</th>
                <th scope="col">Issue</th>
                <th scope="col">Work order</th>
                <th scope="col">Owner</th>
              </tr>
            </thead>
            <tbody>
              {reported.map((entry) => (
                <tr key={`${entry.sheet}|${entry.row}`}>
                  <td data-label="Tab and row">
                    {entry.sheet}, row {entry.row}
                  </td>
                  <td data-label="Item">
                    {entry.item}
                    {entry.tag ? ` (${entry.tag})` : ""}
                  </td>
                  <td data-label="Units">{entry.quantity}</td>
                  <td data-label="Issue">
                    {entry.resolved ? "Marked resolved in the workbook: nothing is raised" : entry.issueType ? `${entry.issueType}${entry.unknownFault ? ` (“${entry.fault}” matches no issue type; its words are kept in the summary)` : entry.fault && entry.fault.toLowerCase() !== entry.issueType.toLowerCase() ? ` (from “${entry.fault}”)` : ""}` : "None: the row asks for work only"}
                  </td>
                  <td data-label="Work order">{entry.resolved ? "" : entry.action ? `${entry.action}${entry.actionChoice ? ` (${entry.actionChoice})` : " (no action chosen: the words match none on the list)"}${entry.priority ? `; ${entry.priority} priority` : ""}${entry.due ? `; due ${formatDate(entry.due)}` : ""}` : "None"}</td>
                  <td data-label="Owner">{entry.resolved || !entry.action ? "" : entry.owner ? (entry.ownerKnown ? entry.owner : entry.ownerAmbiguous ? `More than one person is called ${entry.owner}: kept in the description, no owner set` : `${entry.owner} is not a person in AssetFlow: kept in the description, no owner set`) : "None"}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
        {(preview.workCount ?? 0) > (preview.work?.length ?? 0) && <p className="muted">The first {preview.work?.length} of {preview.workCount} are shown.</p>}
      </section>

      {issue && (
        <p className="error-text" role="alert">
          {issue}
        </p>
      )}
      {!issue && form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy}>
          {form.busy ? "Starting…" : `Import ${Object.keys(weeks).length} ${Object.keys(weeks).length === 1 ? "week" : "weeks"}`}
        </button>
      </div>
    </form>
  );
}

function ResultView({ result, rooms }: { result: Result; rooms: Record<string, string> }) {
  const labIds = [...new Set(Object.values(rooms))];
  return (
    <div className="stack" data-testid="import-result">
      <dl className="facts">
        <div>
          <dt>Records made</dt>
          <dd>{result.created}</dd>
        </div>
        <div>
          <dt>Items already on record</dt>
          <dd>{result.existing}</dd>
        </div>
        <div>
          <dt>Weekly results recorded</dt>
          <dd>{result.recorded}</dd>
        </div>
        <div>
          <dt>Issues raised</dt>
          <dd>{result.issuesRaised ?? 0}</dd>
        </div>
        <div>
          <dt>Work orders raised</dt>
          <dd>{result.workRaised ?? 0}</dd>
        </div>
        <div>
          <dt>Already open, not raised again</dt>
          <dd>{result.alreadyOpen ?? 0}</dd>
        </div>
        <div>
          <dt>Left out</dt>
          <dd>{result.skipped.length}</dd>
        </div>
      </dl>
      <p>{result.note}</p>
      {result.weeks.length > 0 && labIds.length > 0 && (
        <ul className="chips" aria-label="Imported weeks">
          {labIds.flatMap((labId) =>
            result.weeks.map((week) => (
              <li key={`${labId}|${week.sheet}`}>
                <Link href={`/labs/${labId}/week/${week.weekEnding}`}>Week ending {formatDate(week.weekEnding)}</Link>
              </li>
            )),
          )}
        </ul>
      )}
      {result.skipped.length > 0 && (
        <details open={result.skipped.length <= 12}>
          <summary>What was left out, and why ({result.skipped.length})</summary>
          <ul className="resolution-list">
            {result.skipped.map((entry, index) => (
              <li key={index}>
                <strong>
                  {entry.sheet ? `${entry.sheet}, ` : ""}
                  {entry.room}, {entry.item}:
                </strong>{" "}
                {entry.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
