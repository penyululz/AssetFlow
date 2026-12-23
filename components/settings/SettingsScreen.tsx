"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useRef, useState, type ReactNode } from "react";
import { OPTIONAL_PARTS, type PartKey } from "@/lib/domain/parts";
import { timeZoneNames } from "@/lib/domain/zone";
import { useManagement, useShell } from "../shell/AppShell";
import {backupPage} from "../backup/BackupFrame";
import { GoogleDriveSection } from "../backup/GoogleDriveSection";
import { useForm } from "../ui/useForm";

type Settings = { organisationName: string; licenceWarningDays: number; defaultCurrency: string; checkoutDueDays: number | null; timeZone: string; hiddenParts: PartKey[] };

/** Settings. Everything here is recorded in the audit trail when it is saved. */
export function SettingsScreen({sharing}:{sharing?:ReactNode}) {
  const shell = useShell();
  const params=useSearchParams();
  const backups=backupPage(params.get("backups"));
  if(params.get("view")==="protection")return <GoogleDriveSection centre="protection"/>;
  if(backups)
    return <GoogleDriveSection key={backups} centre={backups} copyId={params.get("copy")}/>;
  return <><SettingsFields current={shell.summary.settings}/>{params.get("view")!=="defaults"&&<>{sharing}<GoogleDriveSection/></>}</>;
}

export function SettingsFields({current,revision,refresh}:{current:Settings;revision?:string;refresh?:()=>void}){
  const shell=useManagement();
  const router=useRouter();
  const dialog=useRef<HTMLDialogElement>(null);
  const form = useForm("settings", {
    revision,
    organisationName: current.organisationName,
    licenceWarningDays: String(current.licenceWarningDays),
    defaultCurrency: current.defaultCurrency,
    checkoutDueDays: current.checkoutDueDays === null ? "" : String(current.checkoutDueDays),
    hiddenParts: current.hiddenParts as PartKey[],
    timeZone: current.timeZone,
  });
  const [issues, setIssues] = useState<{ path: string; message: string }[]>([]);
  const value = form.value;
  const set = (change: Partial<typeof value>) => form.set({ ...value, ...change });
  const errorFor = (path: string) => issues.find((issue) => issue.path === path)?.message;
  const whole = (text: string) => (/^\d{1,3}$/.test(text.trim()) ? Number(text.trim()) : text.trim() === "" ? null : Number.NaN);

  return (
    <div className="stack-lg">
      <header className="page-head">
        <div>
          <h1>{shell.hosted?"Organisation and defaults":"Settings"}</h1>
          <p className="muted">{shell.hosted?"These apply to everyone. Each change is recorded with who made it.":"These apply to the whole workspace. Each change is recorded."}</p>
        </div>
      </header>
      <form
        className="card stack"
        noValidate
        data-testid="settings-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (shell.hosted && !dialog.current?.open) { dialog.current?.showModal(); return; }
          dialog.current?.close();
          setIssues([]);
          void form.save<{ settings: Settings }>(
            "settings.update",
            { revision:value.revision, organisationName: value.organisationName, licenceWarningDays: whole(value.licenceWarningDays), defaultCurrency: value.defaultCurrency, checkoutDueDays: whole(value.checkoutDueDays), hiddenParts: value.hiddenParts, timeZone: value.timeZone },
            () => {
              shell.toast({ message: "Settings saved." });
              if(refresh) refresh(); else router.refresh();
            },
            () => refresh ? refresh() : router.refresh(),
            (failure) => setIssues(failure.issues),
          );
        }}
      >
        <div className="field">
          <label className="label" htmlFor="settings-name">
            Organisation name
          </label>
          <input id="settings-name" type="text" value={value.organisationName} onChange={(event) => set({ organisationName: event.target.value })} autoComplete="organization" aria-invalid={Boolean(errorFor("organisationName")) || undefined} />
          {errorFor("organisationName") && <span className="error-text">{errorFor("organisationName")}</span>}
        </div>
        <div className="form-grid">
          <div className="field">
            <label className="label" htmlFor="settings-licence">
              Flag a licence this many days before it expires
            </label>
            <input id="settings-licence" type="text" inputMode="numeric" value={value.licenceWarningDays} onChange={(event) => set({ licenceWarningDays: event.target.value })} aria-invalid={Boolean(errorFor("licenceWarningDays")) || undefined} />
            {errorFor("licenceWarningDays") && <span className="error-text">{errorFor("licenceWarningDays")}</span>}
          </div>
          <div className="field">
            <label className="label" htmlFor="settings-currency">
              Currency offered first for costs
            </label>
            <input id="settings-currency" type="text" value={value.defaultCurrency} onChange={(event) => set({ defaultCurrency: event.target.value.toUpperCase().slice(0, 3) })} aria-invalid={Boolean(errorFor("defaultCurrency")) || undefined} aria-describedby="settings-currency-hint" />
            <span className="hint" id="settings-currency-hint">
              Three letters, for example MYR. Amounts in different currencies are never added together.
            </span>
            {errorFor("defaultCurrency") && <span className="error-text">{errorFor("defaultCurrency")}</span>}
          </div>
          <div className="field">
            <label className="label" htmlFor="settings-due">
              Suggest a due date this many days after equipment is handed out
            </label>
            <input id="settings-due" type="text" inputMode="numeric" value={value.checkoutDueDays} onChange={(event) => set({ checkoutDueDays: event.target.value })} aria-invalid={Boolean(errorFor("checkoutDueDays")) || undefined} aria-describedby="settings-due-hint" />
            <span className="hint" id="settings-due-hint">
              Leave empty to suggest no date.
            </span>
            {errorFor("checkoutDueDays") && <span className="error-text">{errorFor("checkoutDueDays")}</span>}
          </div>
          <div className="field">
            <label className="label" htmlFor="settings-zone">
              Time zone for dates and reporting weeks
            </label>
            <select id="settings-zone" value={value.timeZone} onChange={(event) => set({ timeZone: event.target.value })} aria-describedby="settings-zone-hint" aria-invalid={Boolean(errorFor("timeZone")) || undefined}>
              {timeZoneNames().map((zone) => (
                <option key={zone} value={zone}>
                  {zone.replace(/_/g, " ")}
                </option>
              ))}
            </select>
            <span className="hint" id="settings-zone-hint">
              Decides which day an entry counts on and when each Friday&apos;s week ends. Reports already submitted keep the dates they were filed with.
            </span>
            {errorFor("timeZone") && <span className="error-text">{errorFor("timeZone")}</span>}
          </div>
        </div>
        <fieldset className="field" aria-describedby="settings-parts-hint">
          <legend className="label">Parts of the app shown in the menu</legend>
          <span className="hint" id="settings-parts-hint">
            Untick a part you do not use to hide it from the menu. Its records are kept, and anything overdue still shows under Needs attention.
          </span>
          {OPTIONAL_PARTS.map((part) => (
            <label key={part.key} className="choice">
              <input
                type="checkbox"
                checked={!value.hiddenParts.includes(part.key)}
                onChange={(event) => set({ hiddenParts: event.target.checked ? value.hiddenParts.filter((key) => key !== part.key) : [...value.hiddenParts, part.key] })}
              />
              <span>
                {part.label} <span className="muted">– {part.hint}</span>
              </span>
            </label>
          ))}
          {errorFor("hiddenParts") && <span className="error-text">{errorFor("hiddenParts")}</span>}
        </fieldset>
        <dl className="facts">
          <div>
            <dt>Reporting weeks</dt>
            <dd>End on Friday.</dd>
          </div>
        </dl>
        {shell.hosted && form.dirty && <p role="status">Unsaved changes. {value.revision!==revision?"Workspace defaults changed. Discard changes to see the latest values.":""}</p>}
        {form.problem}
        <div className="actions">
          <button type="submit" className="button primary" disabled={form.busy}>
            {form.busy ? "Saving…" : "Save settings"}
          </button>
        </div>
          {shell.hosted && form.dirty && <button type="button" className="button" disabled={form.busy} onClick={()=>{form.abandon();setIssues([]);}}>Discard changes</button>}
          {shell.hosted && <dialog className="ws-dialog" ref={dialog} aria-label="Review workspace settings">
            <h2>Apply these defaults to everyone?</h2>
            <p>{value.organisationName} · {value.defaultCurrency} · {value.timeZone}</p>
            <p>Licence reminder {value.licenceWarningDays} days before expiry. {value.checkoutDueDays ? "Return in "+value.checkoutDueDays+" days." : "No suggested return date."}</p>
            <p>Hidden menu items · {OPTIONAL_PARTS.filter(p=>value.hiddenParts.includes(p.key)).map(p=>p.label).join(", ") || "None"}</p>
            <div className="ws-row"><button type="button" className="button" onClick={()=>dialog.current?.close()}>Cancel</button>
            <button type="submit" className="button primary">Confirm</button></div>
          </dialog>}
      </form>
    </div>
  );
}
