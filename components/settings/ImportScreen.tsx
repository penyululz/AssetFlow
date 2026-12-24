"use client";

import Link from "next/link";
import { useContext, useEffect, useRef, useState } from "react";
import { ApiError, upload } from "@/lib/client/api";
import { formatDate } from "@/lib/client/format";
import { fridayOnOrAfter, isDate, isFriday, todayIn } from "@/lib/domain/weeks";
import { useKept } from "@/lib/client/save";
import { useShell } from "../shell/AppShell";
import { Icon } from "../ui/Icon";
import { JobCancel, JobProgress, jobOpen, useJob } from "./JobsScreen";
import { useForm } from "../ui/useForm";
import { NEW_SITE, type ListTab } from "@/lib/domain/asset-list";
import { ListImportProgress, MatchColumns, ReviewList } from "./ListImport";

type Preview = {
  fileId: string;
  fileName: string;
  rooms: { room: string; items: number; suggestedLabId: string | null }[];
  weeks: { sheet: string; weekEnding: string | null; dateNote: string | null; preparedBy: string | null; rows: number; skipped: number }[];
  /** `productType` and `productTypeBy` are absent from a workbook read before they were shown. */
  items: { room: string; item: string; tag?: string; type: string | null; baseline: number | null; largestWeek: number; quantity: number; inRegister: boolean; since: string | null; productType?: string | null; productTypeBy?: "type" | "name" | null }[];
  work?: { sheet: string; row: number; room: string; item: string; tag?: string | null; quantity: number; fault: string | null; issueType: string | null; unknownFault: boolean; action: string | null; actionChoice: string | null; priority?: string | null; due?: string | null; owner: string | null; resolved: boolean }[];
  workCount?: number;
  problems: { sheet: string; row: number | null; message: string }[];
  problemCount: number;
  newPeople?: string[];
  /** Every tab as it stands, for a list in a layout of one's own. Absent from a workbook read before that was offered. */
  list?: ListTab[];
};
type Result = { sites?: { id: string; code: string; name: string }[]; labIds?: string[]; peopleCreated?: string[]; issuesRaised?: number; workRaised?: number; alreadyOpen?: number; created: number; existing: number; recorded: number; skipped: { sheet: string | null; room: string; item: string; reason: string }[]; weeks: { sheet: string; weekEnding: string }[]; note: string };
/** `own` is set when the person says a workbook AssetFlow recognised is to be read as a list of their own. The last three are the steps of importing one. */
type Stage = { readJob?: string; importJob?: string; rooms?: Record<string, string>; own?: boolean; checkJob?: string; listJob?: string; undoJob?: string };
type Choices = { rooms: Record<string, string>; weeks: Record<string, { use: boolean; date: string }>; raise?: boolean };

/** Bringing in what somebody already keeps: a list in any layout, or AssetFlow's own workbook. Read first, look, then import. */
export function ImportScreen({ job }: { job?: string }) {
  const shell = useShell();
  // Which workbook is being worked on is kept, so leaving the page (or the host doing the work) loses nothing.
  const stage = useKept<Stage>(shell.user.id, "import:stage", {});
  // Opened from Background work: that piece of work is shown, whatever was on this page before. Once only, so
  // choosing another file afterwards is not undone by the address.
  const [asked, setAsked] = useState(job && !Object.values(stage.value).includes(job) ? job : null);
  const opened = useJob(asked);
  const openedKind = opened.job?.kind;
  useEffect(() => {
    if (!asked || !openedKind) return;
    stage.set(openedKind === "workbook.import" ? { importJob: asked } : openedKind === "workbook.list.import" ? { listJob: asked } : { readJob: asked });
    setAsked(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, openedKind]);
  const reading = useJob(stage.value.readJob ?? null);
  const importing = useJob(stage.value.importJob ?? null);
  const preview = reading.job?.status === "done" && reading.job.kind === "workbook.read" ? (reading.job.result as Preview) : null;
  const result = importing.job?.status === "done" ? (importing.job.result as Result) : null;
  // A site the import added is offered everywhere at once, not after the next reload.
  const added = result?.sites;
  useEffect(() => {
    for (const site of added ?? []) shell.addLab(site);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [added]);
  // Nothing in AssetFlow's own layout, or the person says so: the columns are matched by hand.
  const recognised = Boolean(preview && preview.rooms.length > 0);
  const file = preview?.list?.length && (stage.value.own || !recognised) ? { fileId: preview.fileId, fileName: preview.fileName, list: preview.list } : null;
  const { importJob, listJob, checkJob, undoJob } = stage.value;
  const started = Boolean(stage.value.readJob || importJob || listJob);
  const steps = file || listJob ? ["Choose a file", "Say what each column is", "Check what will be added", "Import and result"] : ["Choose a file", "Read the file", "Review and confirm", "Import and result"];
  const current = importJob || listJob ? 3 : file ? (checkJob ? 2 : 1) : preview ? 2 : started ? 1 : 0;

  return (
    <div className="stack-lg">
      <header className="page-head">
        <div>
          <h1>Import a list or workbook</h1>
          <p className="muted">Bring in the equipment list you already keep, in any layout, or weekly checks from AssetFlow&apos;s own workbook. Nothing is saved until you review what was found and choose to import.</p>
        </div>
        {started && !(importing.job && jobOpen(importing.job)) && (
          <button type="button" className="button quiet" onClick={() => stage.clear()}>
            Use another file
          </button>
        )}
      </header>

      {/* Where this workbook is on its way in. It only reports the stage; it starts and saves nothing. */}
      <ol className="flow" aria-label="Import stages" data-testid="import-stages">
        {steps.map((label, index) => {
          return (
            <li key={label} aria-current={index === current ? "step" : undefined} data-done={index < current || undefined}>
              <span className="step-number">{index + 1}</span>
              <span>{label}</span>
            </li>
          );
        })}
      </ol>

      {!started && asked && <section className="card stack" aria-label="Opening the import">{opened.error ? <p className="notice" role="status">{opened.error}</p> : <div className="skeleton" role="status" aria-busy="true" aria-label="Loading" />}</section>}
      {!started && !asked && <UploadForm onStarted={(readJob) => stage.set({ readJob })} />}
      {!started && !asked && <TemplateCard />}

      {stage.value.readJob && !preview && (
        <section className="card stack" aria-label="Reading the file">
          {reading.error && <p className="notice" role="status">{reading.error}</p>}
          {reading.job ? <JobProgress job={reading.job} /> : !reading.error && <div className="skeleton" role="status" aria-busy="true" aria-label="Loading" />}
          {reading.job && reading.job.kind !== "workbook.read" && <p className="error-text">That is not a workbook that was read for import.</p>}
        </section>
      )}

      {preview && !recognised && !file && (
        <p className="notice" role="status">
          <Icon name="info" /> {preview.list ? "There is nothing in this file." : "This file was read before lists in your own layout could be imported. Choose “Use another file” and read it again."}
        </p>
      )}
      {preview && recognised && !file && !importJob && !listJob && (
        <>
          {(preview.list?.length ?? 0) > 0 && (
            <p className="notice">
              <Icon name="info" /> This was read as AssetFlow&apos;s own workbook.
              <button type="button" className="button quiet" onClick={() => stage.set({ readJob: stage.value.readJob, own: true })}>
                Match the columns yourself
              </button>
            </p>
          )}
          <PreviewForm key={preview.fileId} preview={preview} onStarted={(importJob, rooms) => stage.set({ ...stage.value, importJob, rooms })} />
        </>
      )}
      {file && !checkJob && !listJob && <MatchColumns key={file.fileId} file={file} onChecking={(id) => stage.set({ ...stage.value, checkJob: id })} onStandard={recognised ? () => stage.set({ readJob: stage.value.readJob }) : undefined} />}
      {file && checkJob && !listJob && (
        <ReviewList key={checkJob} file={file} jobId={checkJob} onChecking={(id) => stage.set({ ...stage.value, checkJob: id })} onBack={() => stage.set({ ...stage.value, checkJob: undefined })} onImporting={(id) => stage.set({ ...stage.value, listJob: id })} />
      )}
      {listJob && <ListImportProgress key={listJob} jobId={listJob} undoJob={undoJob} onUndoing={(id) => stage.set({ ...stage.value, undoJob: id })} />}

      {stage.value.importJob && (
        <section className="card stack" aria-labelledby="import-progress" data-testid="import-progress">
          <h2 id="import-progress">Importing {preview?.fileName ?? "the workbook"}</h2>
          {importing.error && <p className="notice" role="status">{importing.error}</p>}
          {importing.job ? <JobProgress job={importing.job} /> : !importing.error && <div className="skeleton" role="status" aria-busy="true" aria-label="Loading" />}
          {importing.job && <JobCancel job={importing.job} onChanged={() => undefined} />}
          {importing.job && jobOpen(importing.job) && <p className="muted">You can leave this page. The import carries on, and its result will be here and on the <Link href="/jobs">Background work</Link> page.</p>}
          {importing.job && (importing.job.status === "failed" || importing.job.status === "cancelled") && (
            <p className="notice" role="status">
              <Icon name="info" /> What was imported before it stopped is kept. Importing the same workbook again picks up where it stopped.
            </p>
          )}
          {result && <ResultView result={result} labIds={result.labIds ?? Object.values(stage.value.rooms ?? {})} />}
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
      <h2 id="import-template">Or get a workbook to fill in</h2>
      <p className="muted">For weekly checks away from AssetFlow, or to start a list from nothing. It uses AssetFlow&apos;s fields and your current lists. Choose a site to have its assets listed with their asset IDs, ready for the week&apos;s check.</p>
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
      if (!picked) return setIssue("Choose the file.");
      setSending(true);
      try {
        const stored = await upload(picked, "import");
        fileId = stored.id;
        form.set({ fileId, fileName: stored.name });
      } catch (failure) {
        setSending(false);
        return setIssue(failure instanceof ApiError ? failure.message : "The file could not be sent.");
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
      <h2>1. Choose your file</h2>
      <div className="field">
        <label className="label" htmlFor="import-file">
          Excel workbook (.xlsx) or .csv file
        </label>
        {form.value.fileId ? (
          <p id="import-file">{form.value.fileName} has been sent and is waiting to be read.</p>
        ) : (
          <input id="import-file" ref={input} type="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" onChange={(event) => setPicked(event.target.files?.[0] ?? null)} aria-describedby="import-file-hint" aria-invalid={Boolean(issue) || undefined} />
        )}
        <span className="hint" id="import-file-hint">
          Your own list of equipment, tools or supplies, one row for each, in any layout: you say what its columns are at the next step. Or AssetFlow&apos;s workbook from below, filled in. Up to 20 MB, or 5 MB for a .csv file. Your copy is not changed.
        </span>
        {issue && <span className="error-text" role="alert">{issue}</span>}
      </div>
      {!issue && form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy || sending}>
          {sending ? "Sending…" : form.busy ? "Starting…" : "Read the file"}
        </button>
      </div>
    </form>
  );
}

function PreviewForm({ preview, onStarted }: { preview: Preview; onStarted: (jobId: string, rooms: Record<string, string>) => void }) {
  const shell = useShell();
  const labs = shell.summary.labs;
  const form = useForm<Choices>(`import:choices:${preview.fileId}`, {
    // Before there is any site to match, the sites the workbook names are the ones to add.
    rooms: Object.fromEntries(preview.rooms.map((room) => [room.room, room.suggestedLabId ?? (labs.length === 0 ? NEW_SITE : "")])),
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
        if (Object.keys(rooms).length === 0) return setIssue("Match at least one site in the workbook to a site here.");
        if (undated.length) return setIssue(`Enter the week-ending Friday for ${undated.join(", ")}, or untick ${undated.length === 1 ? "it" : "them"}.`);
        void form.save<{ job: { id: string } }>("job.start", { kind: "workbook.import", payload: { fileId: preview.fileId, rooms, weeks, raise } }, (started) => onStarted(started.job.id, rooms), () => undefined, (failure) => setIssue(failure.issues[0]?.message ?? failure.message));
      }}
    >
      <section className="card stack" aria-labelledby="import-found">
        <h2 id="import-found">2. What was found in {preview.fileName}</h2>
        <p>
          {preview.weeks.length} weekly {preview.weeks.length === 1 ? "tab" : "tabs"}, {preview.items.length} {preview.items.length === 1 ? "item" : "items"} in {preview.rooms.length} {preview.rooms.length === 1 ? "site" : "sites"}. Nothing has been imported yet.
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
            <p className="muted">These rows are left out. To import them, correct the workbook and read it again.</p>
          </details>
        )}
        {(preview.newPeople?.length ?? 0) > 0 && (
          <details open={preview.newPeople!.length <= 12}>
            <summary>
              {preview.newPeople!.length} {preview.newPeople!.length === 1 ? "person" : "people"} will be added to the people in charge
            </summary>
            <ul className="resolution-list" data-testid="import-new-people">
              {preview.newPeople!.map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
            <p className="muted">They are added only when you import. Nothing is added before that.</p>
          </details>
        )}
      </section>

      <section className="card stack" aria-labelledby="import-rooms">
        <h2 id="import-rooms">3. Match the sites in the workbook</h2>
        <div className="form-grid">
          {preview.rooms.map((room) => (
            <div className="field" key={room.room}>
              <label className="label" htmlFor={`import-site-${room.room}`}>
                {room.room} ({room.items} {room.items === 1 ? "item" : "items"})
              </label>
              <select id={`import-site-${room.room}`} value={value.rooms[room.room] ?? ""} onChange={(event) => form.set({ ...value, rooms: { ...value.rooms, [room.room]: event.target.value } })}>
                <option value="">Do not import these rows</option>
                {!room.suggestedLabId && <option value={NEW_SITE}>Add “{room.room}” as a new site</option>}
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
          <p className="muted">Choose a site to see its items.</p>
        ) : (
          <div className="table-scroll" tabIndex={0} role="group" aria-labelledby="import-items"><table className="plain-table labelled">
            <thead>
              <tr>
                <th scope="col">Site in the workbook</th>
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
                  <td data-label="Site in the workbook">{item.room}</td>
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
            <Icon name="info" /> This workbook was read before problems and work could be shown here, so none will be raised from it. Choose &ldquo;Use another workbook&rdquo; and read it again to see and raise them.
          </p>
        )}
        <label className="check">
          <input type="checkbox" checked={raise} disabled={stale} onChange={(event) => form.set({ ...value, raise: event.target.checked })} /> Raise these as issues and work orders
        </label>
        <p className="muted">Problems already open on the asset with the same type, and unfinished work with the same title, are not raised again. Rows marked resolved raise nothing, and an import never resolves or closes anything.</p>
        {reported.length === 0 ? (
          <p className="muted">{(preview.workCount ?? 0) === 0 ? "No row in this workbook reports a problem or asks for work." : "Choose a site and a week to see what their rows report."}</p>
        ) : (
          <div className="table-scroll" tabIndex={0} role="group" aria-labelledby="import-work"><table className="plain-table labelled">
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
                  <td data-label="Owner">{entry.resolved || !entry.action ? "" : entry.owner ? `${entry.owner}: kept in the description` : "None"}</td>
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
          {form.busy ? "Starting…" : Object.keys(weeks).length === 0 ? "Import the assets" : `Import ${Object.keys(weeks).length} ${Object.keys(weeks).length === 1 ? "week" : "weeks"}`}
        </button>
      </div>
    </form>
  );
}

function ResultView({ result, labIds }: { result: Result; labIds: string[] }) {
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
      {(result.peopleCreated?.length ?? 0) > 0 && (
        <details open={result.peopleCreated!.length <= 12}>
          <summary>People added ({result.peopleCreated!.length})</summary>
          <ul className="resolution-list" data-testid="import-created-people">
            {result.peopleCreated!.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        </details>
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

import type {SiteReview} from "@/lib/server/workbooks/site-workbook";
import {useWorkspaceWrite} from "../shell/WorkspaceData";
import {FlowHeading,Glyph} from "../ui/FlowUI";
import {WorkspaceHelp} from "../shell/WorkspaceNav";
import {Button,Field,Problem} from "../ui/WorkspaceUI";

export function SiteWorkbook({lab,jobId,site}:{lab:string;jobId:string|null;site:string}){
  const [week,choose]=useState(()=>fridayOnOrAfter(todayIn()));
  const [id,follow]=useState(jobId);
  const {job,error}=useJob(id);
  const [selected,select]=useState<File>();
  const help=useContext(WorkspaceHelp);
  const picker=useRef<HTMLInputElement>(null);
  const changeWorkbook=useRef<HTMLButtonElement>(null);
  const [sending,send]=useState(false);
  const [issue,fail]=useState("");
  const {save,busy,feedback}=useWorkspaceWrite<{job:{id:string}}>();
  const active=job?.id===id && job.lab_id===lab ? job:null;
  const waiting=!!id && !error && (!job || job.id!==id || jobOpen(job));
  const review=active?.kind==="workbook.read" && active.status==="done"?active.result as SiteReview:null;
  const result=active?.kind==="workbook.import" && active.status==="done"?active.result as {recorded:number;week:string}:null;
  const template="/api/workbook-template?week="+week+"&site="+lab;
  const valid=isDate(week) && isFriday(week) && week<=fridayOnOrAfter(todayIn());
  async function readFile(){
    if(!selected||!valid||busy||sending||waiting)return;
    send(true);fail("");follow(null);
    try{
      const file=await upload(selected,"import",lab);
      save("job.start",{kind:"workbook.read",payload:{fileId:file.id,labId:lab,week}},r=>follow(r.job.id));
    }catch(e){fail(e instanceof ApiError?e.message:"Upload failed. Try again.");}
    finally{send(false);}
  }
  const [source,mode]=useState<"file"|"template">("file");
  const [step,go]=useState(1);
  const root=useRef<HTMLDivElement>(null);
  const locked=sending||busy||waiting;
  const page=result?6:review?Math.max(step,3):id?2:Math.min(step,2);
  const title=["","Import a workbook","Choose a workbook","Match columns","Check imported records","Preview import","Import complete"][page]!;
  const count=review?.changes.length??0;
  const previewable=!!review&&!review.problems.length&&count>0;
  useEffect(()=>{
    window.scrollTo(0,0);
    root.current?.querySelector("h1")?.focus({preventScroll:true});
  },[page]);
  function reset(){
    select(undefined);follow(null);fail("");mode("file");go(1);
    if(jobId)history.replaceState(history.state,"","/import?lab="+lab);
  }
  return <div ref={root} className="af-wizard af-workbook">
    <FlowHeading title={title} kicker={"Reports  /  "+site} subtitle={result?"Import complete":undefined}/>
    {!result&&<div className="af-meter"><strong>Workbook import</strong><span>Step {page} of 5</span>
      <div>{[1,2,3,4,5].map(n=><i key={n} data-done={n<=page}/>)}</div>
    </div>}
    <div className="af-panels">
      <section className="af-panel">
        {feedback}
        {id&&<Problem message={error||(job?.id===id&&!active?"Open the job at its original site.":"")}/>}
        {issue&&<Problem message={issue}/>}
        {page===1&&<>
          <h2>Start with an Excel workbook</h2>
          <label className="af-choice"><input type="radio" name="source" checked={source==="file"} onChange={()=>mode("file")}/>
            <span className="af-copy"><strong>Use an existing workbook</strong><small>Choose the file saved on this computer.</small></span>
          </label>
          <label className="af-choice"><input type="radio" name="source" checked={source==="template"} onChange={()=>mode("template")}/>
            <span className="af-copy"><strong>Get a blank template</strong><small>Use a workbook with the correct columns.</small></span>
          </label>
          <Field label="Destination" readOnly value={site}/>
          <Field label="Week ending Friday" type="date" value={week} onChange={e=>choose(e.target.value)}/>
          {!valid&&<p role="alert">Choose a Friday up to the current week.</p>}
          <div className="ws-row">
            {source==="file"?<Button primary disabled={!valid} onClick={()=>go(2)}>Choose workbook</Button>:valid&&<>
              <a className="ws-action ws-primary" href={template} download>Blank workbook</a>
              <a className="ws-action" href={template+"&lab="+lab} download>Site workbook</a>
            </>}
            <a className="ws-action" href={"/jobs?lab="+lab}>Cancel</a>
          </div>
        </>}
        {page===2&&<>
          <div className="af-file-heading"><h2>{id?"Workbook progress":"Choose a workbook"}</h2>
            {!id&&selected&&<button type="button" ref={changeWorkbook} className="af-text" disabled={locked}
              onClick={()=>{select(undefined);fail("");requestAnimationFrame(()=>picker.current?.focus());}}>Change workbook</button>}
          </div>
          {id?<>{waiting&&!active&&<p role="status">Checking background work…</p>}
            {active&&<><JobProgress job={active}/><JobCancel job={active} onChanged={reset}/></>}
            {!waiting&&<Button onClick={reset}>Choose another workbook</Button>}
          </>:<>
            {!selected&&<label className="ws-field">Completed workbook
              <input ref={picker} type="file" accept=".xlsx" disabled={locked}
                onChange={e=>{select(e.target.files?.[0]);fail("");requestAnimationFrame(()=>changeWorkbook.current?.focus({preventScroll:true}));}}/>
            </label>}
            {selected&&<>
              <dl>
                <div><dt>File</dt><dd>{selected.name}</dd></div>
                <div><dt>Size</dt><dd>{Math.ceil(selected.size/1024)} KB</dd></div>
                <div><dt>Week ending</dt><dd>{formatDate(week)}</dd></div>
              </dl>
              <div className="af-responsibility"><Glyph name="info"/><div><strong>Ready to read</strong>
                <p>Match the weekly inspection sheet to assets at this site.</p></div></div>
            </>}
            <div className="ws-row">
              <Button primary disabled={locked||!selected||!valid} onClick={()=>void readFile()}>{sending?"Uploading…":"Match columns"}</Button>
              <Button disabled={locked} onClick={reset}>Back</Button>
            </div>
          </>}
        </>}
        {review&&page===3&&<>
          <h2>Match the columns</h2>
          <p>{review.sheet||"Weekly sheet"} · {formatDate(review.week)}</p>
          <dl>
            <div><dt>Equipment name</dt><dd>Item name</dd></div>
            <div><dt>Tag</dt><dd>Asset ID</dd></div>
            <div><dt>Site</dt><dd>{review.room||"Missing site"} → {review.site}</dd></div>
            <div><dt>Condition</dt><dd>Inspection result</dd></div>
          </dl>
          <p>This template has fixed columns. Check the site and worksheet before continuing.</p>
          <div className="ws-row"><Button primary onClick={()=>go(4)}>Check data</Button>
            <Button onClick={reset}>Choose another workbook</Button></div>
        </>}
        {review&&page===4&&<>
          <h2>Review the validation results</h2>
          <dl>
            <div><dt>Matched assets</dt><dd>{count}</dd></div>
            <div><dt>Result groups</dt><dd>{review.changes.reduce((n,c)=>n+c.groups.length,0)}</dd></div>
            <div><dt>Problems</dt><dd>{review.problems.length}</dd></div>
          </dl>
          {previewable?<div className="af-responsibility" role="status"><Glyph name="info"/>
            <div><strong>Ready to preview</strong><p>Review the matched records before saving to the draft.</p></div>
          </div>:<div className="af-responsibility" role="alert"><Glyph name="warning"/><div>
            <strong>Correct the workbook and upload it again.</strong>
            <ul>{review.problems.map((p,i)=><li key={i}>{p.sheet} {p.row} · {p.message}</li>)}</ul></div></div>}
          <div className="ws-row">
            {previewable?<Button primary onClick={()=>go(5)}>Preview {count} {count===1?"result":"results"}</Button>:
              <Button primary onClick={reset}>Choose another workbook</Button>}
            <Button onClick={()=>go(3)}>Review mapping</Button>
          </div>
        </>}
        {review&&previewable&&page===5&&<>
          <h2>Confirm the import</h2>
          <dl>
            <div><dt>Worksheet</dt><dd>{review.sheet}</dd></div>
            <div><dt>Destination</dt><dd>{review.site}</dd></div>
            <div><dt>Inspection results</dt><dd>{count}</dd></div>
            <div><dt>Records overwritten</dt><dd>0</dd></div>
          </dl>
          {review.changes.map(c=><div key={c.itemId}><strong>{c.tag} · {c.name}</strong>
            {c.groups.map((g,i)=><p key={i}>{g.quantity} · {g.presence} · {g.condition} · {g.note}</p>)}</div>)}
          <div className="ws-row">
            <Button primary disabled={busy} onClick={()=>save("job.start",{kind:"workbook.import",
              payload:{reviewId:id,fileId:review.fileId,labId:lab,week:review.week,digest:review.digest}},r=>follow(r.job.id))}>Confirm import</Button>
            <Button disabled={busy} onClick={()=>go(4)}>Back</Button>
          </div>
        </>}
        {result&&<>
          <span className="af-tile"><Glyph name="check"/></span>
          <h2 role="status">{result.recorded} {result.recorded===1?"result":"results"} saved to the draft.</h2>
          <dl>
            <div><dt>Site</dt><dd>{site}</dd></div>
            <div><dt>Week ending</dt><dd>{formatDate(result.week)}</dd></div>
            <div><dt>Status</dt><dd>Complete</dd></div>
          </dl>
          <div className="ws-row">
            <a className="ws-action ws-primary" href={"/inspections?lab="+lab+"&week="+result.week}>Review inspection</a>
            <Button onClick={reset}>Import another</Button>
          </div>
        </>}
      </section>
      <aside className="af-panel"><Glyph name={result?"clipboard":"info"}/><h2>{result?"What happens next":"Good to know"}</h2>
        <p>{result?"Review the draft before submitting the inspection.":
          page===2?"The importer reads a copy. You can cancel before confirming without changing the source workbook.":
          page===4?"Correct problems in the original workbook and upload it again. Existing results stay unchanged.":
          "Use one weekly tab with the site name or code. Only results for listed assets can be added. Existing results stay unchanged. Faults and actions stay in the notes."}</p>
        {(id||page===1)&&<a href={"/jobs?lab="+lab}>Background work</a>}
        <button type="button" className="af-text af-wide" onClick={help}>Help centre</button>
      </aside>
    </div>
  </div>;
}
