"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { formatDate } from "@/lib/client/format";
import { useClassification } from "@/lib/client/reference";
import { dateOrderOf, LIST_FIELDS, NEW_SITE, SHARED_FIELDS, suggestColumns, type ListCheck, type ListField, type ListKind, type ListNote, type ListResult, type ListSettings, type ListTab, type ListUndoResult } from "@/lib/domain/asset-list";
import { normalizeName } from "@/lib/domain/names";
import { useShell } from "../shell/AppShell";
import { Icon } from "../ui/Icon";
import { useForm } from "../ui/useForm";
import { JobCancel, JobProgress, jobOpen, useJob, type Job } from "./JobsScreen";

export type ListFile = { fileId: string; fileName: string; list: ListTab[] };

/** What the person has said about the file. `columns` is null for as long as every suggestion stands. */
type Matching = {
  tab: string; headingRow: number; columns: Record<string, ListField> | null; kind: ListKind; site: string; newSite: string;
  sites: Record<string, string>; types: Record<string, string>; currency: string; dates: ListSettings["dates"] | null; sameName: boolean;
};

const amount = (count: number, one: string, many: string) => `${count.toLocaleString("en-GB")} ${count === 1 ? one : many}`;
const KINDS: [ListKind, string][] = [["equipment", "Equipment"], ["tool", "Tools"], ["supply", "Supplies, counted as stock"]];
/** Column 1 is A, column 27 is AA, as the spreadsheet shows them. */
const letter = (column: number): string => (column > 26 ? letter(Math.floor((column - 1) / 26)) : "") + String.fromCharCode(65 + ((column - 1) % 26));

/** A tab under one choice of headings row: its columns, with the first things in each and what each probably is. */
function columnsOf(tab: ListTab, headingRow: number) {
  const at = Math.max(0, tab.rows.findIndex((row) => row.row === headingRow));
  const headings = tab.rows[at]?.cells ?? [];
  const below = tab.rows.slice(at + 1).map((row) => row.cells);
  const suggested = suggestColumns(headings, below);
  return headings.map((heading, index) => {
    const values = below.map((cells) => cells[index]).filter((value): value is string => Boolean(value));
    return { column: index + 1, heading, values, suggested: suggested[index]! };
  }).filter((column) => column.heading !== null || column.values.length > 0);
}

/** The matching as it stands for a file, and how to change it. Kept while the person is elsewhere, like every other form. */
function useMatching(file: ListFile) {
  const shell = useShell();
  const first = file.list[0]!;
  const form = useForm<Matching>(`import:list:${file.fileId}`, {
    tab: first.tab, headingRow: first.headingRow, columns: null, kind: "equipment", site: shell.summary.labs.length === 1 ? shell.summary.labs[0]!.id : shell.summary.labs.length ? "" : NEW_SITE, newSite: "",
    sites: {}, types: {}, currency: shell.summary.settings.defaultCurrency, dates: null, sameName: false,
  });
  const value = form.value;
  const tab = file.list.find((one) => one.tab === value.tab) ?? first;
  const columns = columnsOf(tab, value.headingRow);
  const chosen = value.columns ?? Object.fromEntries(columns.map((column) => [String(column.column), column.suggested]));
  const has = (field: ListField) => Object.values(chosen).includes(field);
  const written = columns.filter((column) => ["purchaseDate", "warrantyEnd"].includes(chosen[column.column] ?? "")).flatMap((column) => column.values);
  const guessed = dateOrderOf(written);
  const dates = value.dates ?? guessed.order;
  const settings: ListSettings = {
    fileId: file.fileId, tab: tab.tab, headingRow: value.headingRow, columns: chosen, kind: value.kind,
    labId: value.site && value.site !== NEW_SITE ? value.site : null, newSite: value.site === NEW_SITE ? value.newSite.trim() || null : null,
    sites: value.sites, types: value.types, currency: has("cost") ? value.currency.trim().toUpperCase() : null, dates, sameName: value.sameName,
  };
  return { form, value, tab, columns, chosen, has, dates, unsureDates: !value.dates && !guessed.sure, settings, set: (next: Partial<Matching>) => form.set({ ...value, ...next }) };
}

export function MatchColumns({ file, onChecking, onStandard }: { file: ListFile; onChecking: (jobId: string) => void; /** Back to the layout AssetFlow recognised, when it did. */ onStandard?: () => void }) {
  const shell = useShell();
  const labs = shell.summary.labs;
  const { form, value, tab, columns, chosen, has, dates, unsureDates, settings, set } = useMatching(file);
  const [issue, setIssue] = useState<string | null>(null);
  const heading = (column: (typeof columns)[number]) => column.heading ?? `Column ${letter(column.column)}`;

  function problem(): string | null {
    for (const field of LIST_FIELDS) {
      if (SHARED_FIELDS.includes(field.key)) continue;
      const same = columns.filter((column) => chosen[column.column] === field.key);
      if (same.length > 1) return `${same.map((column) => `“${heading(column)}”`).join(" and ")} are both set to ${field.label}. Choose one, and keep the other in the notes or leave it out.`;
    }
    if (!has("name") && !has("brand") && !has("model") && !has("type")) return "Say which column holds the item name.";
    if (value.site === NEW_SITE && !value.newSite.trim()) return "Name the new site.";
    if (!value.site && !has("site")) return "Choose the site these belong to, or name a new one.";
    return null;
  }

  return (
    <form
      className="stack-lg"
      noValidate
      data-testid="import-match"
      onSubmit={(event) => {
        event.preventDefault();
        const found = problem();
        setIssue(found);
        if (!found) void form.save<{ job: { id: string } }>("job.start", { kind: "workbook.list.check", payload: settings }, (started) => { form.set(value); onChecking(started.job.id); }, () => undefined, (failure) => setIssue(failure.issues[0]?.message ?? failure.message));
      }}
    >
      <section className="card stack" aria-labelledby="match-columns">
        <h2 id="match-columns">Say what each column is</h2>
        <p>AssetFlow has matched the columns of {file.fileName} that it recognises. Check them, and change any that are wrong. Nothing has been imported yet.</p>
        {onStandard && (
          <p>
            <button type="button" className="button quiet" onClick={onStandard}>Read it as AssetFlow&apos;s own workbook instead</button>
          </p>
        )}
        <div className="form-grid">
          {file.list.length > 1 && (
            <div className="field">
              <label className="label" htmlFor="match-tab">Tab with the list</label>
              <select id="match-tab" value={tab.tab} onChange={(event) => { const next = file.list.find((one) => one.tab === event.target.value)!; set({ tab: next.tab, headingRow: next.headingRow, columns: null }); }}>
                {file.list.map((one) => <option key={one.tab} value={one.tab}>{one.tab} ({amount(one.rowCount, "row", "rows")})</option>)}
              </select>
            </div>
          )}
          <div className="field">
            <label className="label" htmlFor="match-heading">Row with the headings</label>
            <select id="match-heading" value={value.headingRow} onChange={(event) => set({ headingRow: Number(event.target.value), columns: null })}>
              {tab.rows.map((row) => <option key={row.row} value={row.row}>Row {row.row}: {row.cells.filter(Boolean).slice(0, 4).join(", ").slice(0, 60)}</option>)}
            </select>
          </div>
        </div>
        <div className="table-scroll"><table className="plain-table labelled">
          <thead>
            <tr>
              <th scope="col">Column in your list</th>
              <th scope="col">What it holds</th>
              <th scope="col">Goes to</th>
            </tr>
          </thead>
          <tbody>
            {columns.map((column) => (
              <tr key={column.column} data-testid="match-column">
                <td data-label="Column in your list"><strong>{heading(column)}</strong></td>
                <td data-label="What it holds" className="muted">{column.values.length ? column.values.slice(0, 3).join(" · ") : "Nothing in the first rows"}</td>
                <td data-label="Goes to">
                  <select aria-label={`${heading(column)} goes to`} value={chosen[column.column] ?? "skip"} onChange={(event) => set({ columns: { ...chosen, [column.column]: event.target.value as ListField } })}>
                    {LIST_FIELDS.map((field) => <option key={field.key} value={field.key}>{field.label}</option>)}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
        {tab.columnCount > 60 && <p className="notice" role="status"><Icon name="info" /> Only the first 60 of its {tab.columnCount} columns can be used. The others are left out.</p>}
        <p className="muted">A row without an item name takes its brand and model, or its product type. A column kept in the notes is added to each record&apos;s notes with its heading.</p>
      </section>

      <section className="card stack" aria-labelledby="match-about">
        <h2 id="match-about">What they are and where</h2>
        <div className="form-grid">
          <div className="field">
            <label className="label" htmlFor="match-site">{has("site") ? "Site of rows that name none" : "Site"}</label>
            <select id="match-site" value={value.site} onChange={(event) => set({ site: event.target.value })}>
              <option value="">{has("site") ? "Leave those rows out" : "Choose a site"}</option>
              {labs.map((lab) => <option key={lab.id} value={lab.id}>{lab.code} – {lab.name}</option>)}
              <option value={NEW_SITE}>Add a new site</option>
            </select>
            {has("site") && <span className="hint">The other rows go to the site named in the list. A name that is not a site yet is added as one, and you can change that at the next step.</span>}
          </div>
          {value.site === NEW_SITE && (
            <div className="field">
              <label className="label" htmlFor="match-new-site">Name of the new site</label>
              <input id="match-new-site" type="text" maxLength={80} value={value.newSite} onChange={(event) => set({ newSite: event.target.value })} aria-describedby="match-new-site-hint" />
              <span className="hint" id="match-new-site-hint">A building, branch or place that holds the rooms, for example Main office. It is added when you import.</span>
            </div>
          )}
          <div className="field">
            <label className="label" htmlFor="match-kind">What the list holds</label>
            <select id="match-kind" value={value.kind} onChange={(event) => set({ kind: event.target.value as ListKind })}>
              {KINDS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
            {has("kind") && <span className="hint">For rows that do not say it themselves.</span>}
          </div>
          {has("cost") && (
            <div className="field">
              <label className="label" htmlFor="match-currency">Currency of the prices</label>
              <input id="match-currency" type="text" maxLength={3} value={value.currency} onChange={(event) => set({ currency: event.target.value })} aria-describedby="match-currency-hint" />
              <span className="hint" id="match-currency-hint">Three letters, for example MYR.</span>
            </div>
          )}
          {(has("purchaseDate") || has("warrantyEnd")) && (
            <div className="field">
              <label className="label" htmlFor="match-dates">A date written 4/3/2024 means</label>
              <select id="match-dates" value={dates} onChange={(event) => set({ dates: event.target.value as ListSettings["dates"] })}>
                <option value="dmy">4 March 2024 (day first)</option>
                <option value="mdy">3 April 2024 (month first)</option>
              </select>
              {unsureDates && <span className="hint">The first rows do not show which it is. Choose the way this list writes its dates.</span>}
            </div>
          )}
        </div>
      </section>

      {issue && <p className="error-text" role="alert">{issue}</p>}
      {!issue && form.problem}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy}>{form.busy ? "Starting…" : "Check the list"}</button>
      </div>
    </form>
  );
}

function Notes({ title, notes, count, testId }: { title: string; notes: ListNote[]; count: number; testId: string }) {
  if (count === 0) return null;
  return (
    <details open={count <= 12}>
      <summary>{title}</summary>
      <ul className="resolution-list" data-testid={testId}>
        {notes.map((note, index) => <li key={index}><strong>Row {note.row}, {note.item}:</strong> {note.message}</li>)}
      </ul>
      {count > notes.length && <p className="muted">The first {notes.length} are shown.</p>}
    </details>
  );
}
function Names({ title, names, count, testId }: { title: string; names: string[]; count: number; testId?: string }) {
  if (count === 0) return null;
  return (
    <details open={count <= 12}>
      <summary>{title}</summary>
      <ul className="resolution-list" data-testid={testId}>{names.map((name) => <li key={name}>{name}</li>)}</ul>
      {count > names.length && <p className="muted">The first {names.length} are shown.</p>}
    </details>
  );
}

/** What the import would do, row by row. A choice changed here has to be checked again before it can be imported. */
export function ReviewList({ file, jobId, onChecking, onBack, onImporting }: { file: ListFile; jobId: string; onChecking: (jobId: string) => void; onBack: () => void; onImporting: (jobId: string) => void }) {
  const shell = useShell();
  const checking = useJob(jobId);
  const check = checking.job?.status === "done" ? (checking.job.result as ListCheck) : null;
  const { form, value, set } = useMatching(file);
  const start = useForm<null>(`import:list:start:${file.fileId}`, null);
  const types = useClassification()?.types.filter((type) => !type.archived).sort((a, b) => a.label.localeCompare(b.label)) ?? [];
  const [issue, setIssue] = useState<string | null>(null);
  const failed = (failure: { message: string; issues: { message: string }[] }) => setIssue(failure.issues[0]?.message ?? failure.message);
  // Everything as it was checked, with what has been changed here.
  const again = (checked: ListSettings) => {
    void form.save<{ job: { id: string } }>("job.start", { kind: "workbook.list.check", payload: { ...checked, sites: value.sites, types: value.types, sameName: value.sameName } }, (started) => { form.set(value); onChecking(started.job.id); }, () => undefined, failed);
  };

  if (!check) {
    return (
      <section className="card stack" aria-label="Checking the list">
        {checking.error && <p className="notice" role="status">{checking.error}</p>}
        {checking.job ? <JobProgress job={checking.job} /> : !checking.error && <div className="skeleton" role="status" aria-busy="true" aria-label="Loading" />}
        {checking.job && !jobOpen(checking.job) && <div className="actions"><button type="button" className="button" onClick={onBack}>Back to the columns</button></div>}
      </section>
    );
  }
  const same = (a: Record<string, string>, b: Record<string, string>) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
  const changed = !same(value.sites, check.settings.sites) || !same(value.types, check.settings.types) || value.sameName !== check.settings.sameName;
  const unmatched = check.types.filter((type) => !type.typeId || value.types[normalizeName(type.word)]);

  return (
    <form
      className="stack-lg"
      noValidate
      data-testid="import-review"
      onSubmit={(event) => {
        event.preventDefault();
        setIssue(null);
        if (changed) again(check.settings);
        else void start.save<{ job: { id: string } }>("job.start", { kind: "workbook.list.import", payload: check.settings }, (started) => onImporting(started.job.id), () => undefined, failed);
      }}
    >
      <section className="card stack" aria-labelledby="review-found">
        <h2 id="review-found">Check what will be added</h2>
        <p>Nothing has been imported yet. This is what {file.fileName} would add.</p>
        <dl className="facts">
          <div><dt>Records to add</dt><dd>{check.add.toLocaleString("en-GB")}</dd></div>
          <div><dt>Units in them</dt><dd>{check.units.toLocaleString("en-GB")}</dd></div>
          <div><dt>Rows left out</dt><dd>{check.skippedCount.toLocaleString("en-GB")}</dd></div>
        </dl>
        {check.dateDoubt && (
          <p className="notice" role="status" data-testid="review-dates">
            <Icon name="warning" /> {check.dateDoubt === "other"
              ? `Dates here are read ${check.settings.dates === "dmy" ? "day first, but the list writes them month first" : "month first, but the list writes them day first"}. Go back to the columns and change what 4/3/2024 means.`
              : `Nothing settles whether 4/3/2024 in this list is a day in March or in April. It is read as ${check.settings.dates === "dmy" ? "4 March" : "3 April"}. If that is wrong, go back to the columns and change it.`}
          </p>
        )}
        <Notes title={`${amount(check.skippedCount, "row is", "rows are")} left out, and why`} notes={check.skipped} count={check.skippedCount} testId="review-skipped" />
        {(check.sameName > 0 || value.sameName) && (
          <label className="check">
            <input type="checkbox" checked={value.sameName} onChange={(event) => set({ sameName: event.target.checked })} /> Add rows even when the site already has a record of the same name
          </label>
        )}
        <Notes title={`${amount(check.noticeCount, "value does", "values do")} not fit ${check.noticeCount === 1 ? "its field" : "their fields"}`} notes={check.notices} count={check.noticeCount} testId="review-notices" />
        <Names title={`${amount(check.newSites.length, "site", "sites")} will be added`} names={check.newSites} count={check.newSites.length} testId="review-sites" />
        <Names title={`${amount(check.newPlaceCount, "room or storage place", "rooms and storage places")} will be added`} names={check.newPlaces} count={check.newPlaceCount} testId="review-places" />
        <Names title={`${amount(check.newPeopleCount, "person", "people")} will be added to the people in charge`} names={check.newPeople} count={check.newPeopleCount} testId="review-people" />
      </section>

      {check.sites.length > 0 && (
        <section className="card stack" aria-labelledby="review-site-words">
          <h2 id="review-site-words">Sites named in the list</h2>
          <div className="form-grid">
            {check.sites.map((site, index) => {
              const key = normalizeName(site.word);
              return (
                <div className="field" key={key}>
                  <label className="label" htmlFor={`review-site-${index}`}>{site.word} ({amount(site.rows, "row", "rows")})</label>
                  <select id={`review-site-${index}`} value={value.sites[key] ?? site.labId ?? NEW_SITE} onChange={(event) => set({ sites: { ...value.sites, [key]: event.target.value } })}>
                    {!site.labId && <option value={NEW_SITE}>Add “{site.word}” as a new site</option>}
                    {shell.summary.labs.map((lab) => <option key={lab.id} value={lab.id}>{lab.code} – {lab.name}</option>)}
                  </select>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {unmatched.length > 0 && (
        <section className="card stack" aria-labelledby="review-types">
          <h2 id="review-types">Words that are not a product type here</h2>
          <p className="muted">A product type gives records their tag prefix and lets you filter them. Choose one for every row that uses the word, or leave the word in the notes.</p>
          <div className="form-grid">
            {unmatched.map((type, index) => {
              const key = normalizeName(type.word);
              return (
                <div className="field" key={key}>
                  <label className="label" htmlFor={`review-type-${index}`}>{type.word} ({amount(type.rows, "row", "rows")})</label>
                  <select id={`review-type-${index}`} value={value.types[key] ?? ""} onChange={(event) => { const { [key]: _was, ...others } = value.types; set({ types: event.target.value ? { ...others, [key]: event.target.value } : others }); }}>
                    <option value="">Keep the word in the notes</option>
                    {types.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                  </select>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {check.sample.length > 0 && (
        <section className="card stack" aria-labelledby="review-sample">
          <h2 id="review-sample">{check.add > check.sample.length ? `The first ${check.sample.length} of ${check.add.toLocaleString("en-GB")} records` : "The records"}</h2>
          <div className="table-scroll" tabIndex={0} role="group" aria-labelledby="review-sample"><table className="plain-table labelled" data-testid="review-sample">
            <thead>
              <tr>{["Row", "Item", "Asset tag", "Quantity", "Product type", "Site and room", "Person in charge", "Serial number", "Bought", "Notes"].map((title) => <th scope="col" key={title}>{title}</th>)}</tr>
            </thead>
            <tbody>
              {check.sample.map((row) => (
                <tr key={row.row}>
                  <td data-label="Row">{row.row}</td>
                  <td data-label="Item"><strong>{row.name}</strong></td>
                  <td data-label="Asset tag">{row.tag ?? "Given automatically"}</td>
                  <td data-label="Quantity">{row.quantity}{row.unit ? ` ${row.unit}` : ""}</td>
                  <td data-label="Product type">{row.type ?? "None"}</td>
                  <td data-label="Site and room">{row.site}{row.place ? `, ${row.place}` : ""}</td>
                  <td data-label="Person in charge">{row.person ?? "None"}</td>
                  <td data-label="Serial number">{row.serial ?? "None"}</td>
                  <td data-label="Bought">{[row.purchaseDate && formatDate(row.purchaseDate), row.price, row.supplier, row.warrantyEnd && `warranty to ${formatDate(row.warrantyEnd)}`].filter(Boolean).join(", ") || "Not given"}</td>
                  <td data-label="Notes" className="as-written">{row.notes ?? "None"}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </section>
      )}

      {changed && <p className="notice" role="status"><Icon name="info" /> You changed a choice. Check the list again to see what it does before importing.</p>}
      {issue && <p className="error-text" role="alert">{issue}</p>}
      {!issue && (form.problem || start.problem)}
      <div className="actions">
        <button type="submit" className="button primary" disabled={form.busy || start.busy || (!changed && check.add === 0)}>
          {form.busy || start.busy ? "Starting…" : changed ? "Check again" : check.add === 0 ? "Nothing to import" : `Import ${amount(check.add, "record", "records")}`}
        </button>
        <button type="button" className="button quiet" onClick={onBack}>Back to the columns</button>
      </div>
    </form>
  );
}

/** The import while it runs, and what it did. Stands on its own, so it can be opened from Background work later. */
export function ListImportProgress({ jobId, undoJob, onUndoing }: { jobId: string; undoJob?: string; onUndoing: (jobId: string) => void }) {
  const shell = useShell();
  const importing = useJob(jobId);
  const job = importing.job;
  const result = job?.status === "done" ? (job.result as ListResult) : null;
  // A site the import added is offered everywhere at once, not after the next reload.
  const added = result?.sites;
  useEffect(() => {
    for (const site of added ?? []) shell.addLab(site);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [added]);
  return (
    <section className="card stack" aria-labelledby="import-progress" data-testid="import-progress">
      <h2 id="import-progress">{job?.title ?? "Importing the list"}</h2>
      {importing.error && <p className="notice" role="status">{importing.error}</p>}
      {job ? <JobProgress job={job} /> : !importing.error && <div className="skeleton" role="status" aria-busy="true" aria-label="Loading" />}
      {job && <JobCancel job={job} onChanged={() => undefined} />}
      {job && jobOpen(job) && <p className="muted">You can leave this page. The import carries on, and its result will be here and on the <Link href="/jobs">Background work</Link> page.</p>}
      {job && (job.status === "failed" || job.status === "cancelled") && (
        <p className="notice" role="status"><Icon name="info" /> What was added before it stopped is kept. Import the same file again to add the rest: rows that are already here are left out. Or undo what was added.</p>
      )}
      {result && (
        <div className="stack" data-testid="import-result">
          <dl className="facts">
            <div><dt>Records added</dt><dd>{result.created.toLocaleString("en-GB")}</dd></div>
            <div><dt>Units in them</dt><dd>{result.units.toLocaleString("en-GB")}</dd></div>
            <div><dt>Rows left out</dt><dd>{result.skippedCount.toLocaleString("en-GB")}</dd></div>
          </dl>
          {result.created > 0 && !undoJob && <div className="actions"><Link className="button primary" href="/inventory">See them in Assets</Link></div>}
          <Notes title={`What was left out, and why (${result.skippedCount})`} notes={result.skipped} count={result.skippedCount} testId="import-left-out" />
          <Names title={`Sites added (${result.sites.length})`} names={result.sites.map((site) => `${site.code} – ${site.name}`)} count={result.sites.length} />
          <Names title={`Rooms and storage added (${result.placesCreated.length})`} names={result.placesCreated} count={result.placesCreated.length} />
          <Names title={`People added (${result.peopleCreated.length})`} names={result.peopleCreated} count={result.peopleCreated.length} testId="import-created-people" />
        </div>
      )}
      {job && !jobOpen(job) && (undoJob ? <UndoResult jobId={undoJob} /> : (result ? result.created > 0 : job.done > 0) && <UndoImport job={job} onStarted={onUndoing} />)}
    </section>
  );
}

/** Taking an import back, in two presses. */
function UndoImport({ job, onStarted }: { job: Job; onStarted: (jobId: string) => void }) {
  const form = useForm<null>(`import:undo:${job.id}`, null);
  const [asking, setAsking] = useState(false);
  if (!asking) return <div className="actions"><button type="button" className="button quiet" onClick={() => setAsking(true)}>Undo this import</button></div>;
  return (
    <form
      className="stack"
      noValidate
      data-testid="import-undo"
      onSubmit={(event) => {
        event.preventDefault();
        void form.save<{ job: { id: string } }>("job.start", { kind: "workbook.list.undo", payload: { jobId: job.id } }, (started) => onStarted(started.job.id), () => undefined);
      }}
    >
      <p className="notice"><Icon name="warning" /> The records this import added are deleted for good. Any that you have changed or used since are kept, and so are the sites, rooms and people it added.</p>
      {form.problem}
      <div className="actions">
        <button type="submit" className="button danger" disabled={form.busy}>{form.busy ? "Starting…" : "Delete the imported records"}</button>
        <button type="button" className="button quiet" onClick={() => setAsking(false)}>Keep them</button>
      </div>
    </form>
  );
}

function UndoResult({ jobId }: { jobId: string }) {
  const { job, error } = useJob(jobId);
  const result = job?.status === "done" ? (job.result as ListUndoResult) : null;
  return (
    <div className="stack" data-testid="import-undone">
      <h3>Undoing the import</h3>
      {error && <p className="notice" role="status">{error}</p>}
      {job && <JobProgress job={job} />}
      {result && (
        <>
          <p>{amount(result.removed, "record was", "records were")} deleted.{result.gone > 0 ? ` ${amount(result.gone, "was", "were")} already gone.` : ""} Sites, rooms and people that the import added are still here.</p>
          {result.keptCount > 0 && (
            <details open={result.keptCount <= 12}>
              <summary>Kept, and why ({result.keptCount})</summary>
              <ul className="resolution-list">{result.kept.map((entry, index) => <li key={index}><strong>{entry.item}:</strong> {entry.reason}</li>)}</ul>
              {result.keptCount > result.kept.length && <p className="muted">The first {result.kept.length} are shown.</p>}
            </details>
          )}
        </>
      )}
    </div>
  );
}
