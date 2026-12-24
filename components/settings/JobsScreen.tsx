"use client";

import { useCallback, useEffect, useState } from "react";
import { read } from "@/lib/client/api";
import { formatDateTime } from "@/lib/client/format";
import { loadFailureText, useSaveSettled } from "@/lib/client/save";
import { Icon } from "../ui/Icon";
import {FlowHeading,FlowPanel,FlowRow,Glyph} from "../ui/FlowUI";
import {LoadFailed} from "../ui/WorkspaceUI";
import { useForm } from "../ui/useForm";

export type Job = {
  id: string;
  kind: string;
  title: string;
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  done: number;
  total: number | null;
  message: string | null;
  result: unknown;
  error: string | null;
  file: { id: string; name: string } | null;
  lab_id?:string;
  interrupted?:boolean;
  cancelRequested: boolean;
  createdBy: string;
  mine: boolean;
  createdAt: string;
  finishedAt: string | null;
};
const STATUS: Record<Job["status"], string> = { queued: "Waiting to start", running: "Working", done: "Finished", failed: "Failed", cancelled: "Stopped" };
/** The kinds with something to open on the import page. Checking a list and undoing an import say all they have to say here. */
const OPENS = ["workbook.read", "workbook.import", "workbook.list.import"];
export const jobOpen = (job: Job) => job.status === "queued" || job.status === "running";

/**
 * Follows one piece of background work until it finishes. The host is asked every two seconds while it is
 * going; the answer always comes from the host, so it is right on any device and after a reload.
 */
export function useJob(id: string | null) {
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setJob(null);
    setError(null);
    if (!id) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      try {
        const found = (await read<{ job: Job }>(`/api/jobs/${id}`)).job;
        if (stopped) return;
        setJob(found);
        setError(null);
        if (jobOpen(found)) timer = setTimeout(ask, 2000);
      } catch (failure) {
        if (stopped) return;
        setError(loadFailureText(failure));
        timer = setTimeout(ask, 5000);
      }
    };
    void ask();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [id]);
  return { job, error };
}

/** How far a job has got, as words and a bar. */
export function JobProgress({ job }: { job: Job }) {
  const known = job.total !== null && job.total > 0;
  const label = `${job.interrupted?"Interrupted · waiting to resume":STATUS[job.status]}${jobOpen(job) && known ? `: ${job.done} of ${job.total}` : ""}`;
  return (
    <div className="stack" data-testid="job-progress" data-status={job.status}>
      <p role="status" aria-live="polite">
        <strong>{label}.</strong> {job.status === "failed" ? job.error : job.message}
        {job.cancelRequested && job.status === "running" ? " Stopping after the current step." : ""}
      </p>
      {jobOpen(job) && <progress max={known ? job.total! : undefined} value={known ? job.done : undefined} aria-label={job.title} />}
    </div>
  );
}

/** Stops a job. Shown while it is waiting or working. */
export function JobCancel({ job, onChanged }: { job: Job; onChanged: () => void }) {
  const form = useForm(`jobs:cancel:${job.id}`, null);
  if (!jobOpen(job) || job.cancelRequested) return null;
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.save("job.cancel", { id: job.id }, onChanged, onChanged);
      }}
    >
      <button type="submit" className="button small quiet" disabled={form.busy}>
        {form.busy ? "Stopping…" : "Stop"}
      </button>
      {form.problem}
    </form>
  );
}

/** The list of background work: imports and exports that are going or have finished. */
export function JobsScreen({hosted}:{hosted?:{lab:string;site:string;reports:boolean;imports:boolean}}) {
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setJobs((await read<{ jobs: Job[] }>("/api/jobs")).jobs);
      setError(null);
    } catch (failure) {
      setError(loadFailureText(failure));
      setJobs([]);
    }
  }, []);
  useEffect(() => void load(), [load]);
  useSaveSettled(load);
  const anyOpen = (jobs ?? []).some(jobOpen);
  useEffect(() => {
    if (!anyOpen) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [anyOpen, load]);
  if(hosted){
    const list=jobs?.filter(job=>job.lab_id===hosted.lab);
    const report="/reports?lab="+hosted.lab;
    return <div className="af-module af-jobs">
      <FlowHeading kicker={"Reports  /  "+hosted.site} title="Background work" subtitle="Imports and exports run in the background."
        action={hosted.reports&&<a className="af-primary" href={report}>View reports</a>}/>
      <div className="af-panels">
        <FlowPanel title="Background work" aside={list&&!error&&<small>{list.length}</small>}>
          {error?<LoadFailed message={error} retry={()=>void load()}/>:
            !list?<p role="status">Loading background work…</p>:!list.length?<p>Nothing yet. Imports and large exports show up here.</p>:
            list.map(job=>{
              const file=job.status==="done"&&job.file;
              const workbook=job.status==="done"&&job.kind.startsWith("workbook.")&&hosted.imports;
              const detail=STATUS[job.status]+" · "+formatDateTime(job.finishedAt??job.createdAt);
              return <div className="af-job" key={job.id} data-testid="job">
                {file?<a className="af-row" href={"/api/files/"+file.id} download>
                  <span className="af-tile"><Glyph name="file"/></span><span className="af-copy"><strong>{job.title}</strong>
                  <small>Download {file.name} · {detail}</small></span><Glyph name="chevron18"/></a>:
                  workbook?<FlowRow icon="check" title={job.title} detail={"Open the import · "+detail} href={"/import?job="+job.id+"&lab="+hosted.lab}/>:
                  <div className="ws-stack"><strong>{job.title}</strong><small>Started {formatDateTime(job.createdAt)}</small>
                    <JobProgress job={job}/><JobCancel job={job} onChanged={()=>void load()}/></div>}
              </div>;
            })}
        </FlowPanel>
        <div className="af-stack">
          <FlowPanel title="Related actions">
            {hosted.imports&&<FlowRow icon="upload" title="Start an import" detail="Open a workbook" href={"/import?lab="+hosted.lab}/>}
            {hosted.reports&&<FlowRow icon="file" title="View reports" detail="Open or create a report" href={report}/>}
            <FlowRow icon="bell" title="View notifications" detail="Other completed jobs" href={"/notifications?lab="+hosted.lab}/>
          </FlowPanel>
        </div>
      </div>
    </div>;
  }


  return (
    <div className="stack-lg">
      <header className="page-head">
        <div>
          <h1>Background work</h1>
          <p className="muted">Imports and large exports run in the background. You can leave this page; the result waits here.</p>
        </div>
      </header>
      {error && (
        <p className="notice" role="status">
          <Icon name="info" /> {error}
          <button type="button" className="button quiet" onClick={() => void load()}>
            Refresh
          </button>
        </p>
      )}
      {jobs === null ? (
        <div className="skeleton" role="status" aria-busy="true" aria-label="Loading background work" />
      ) : jobs.length === 0 ? (
        <p className="muted">Nothing yet. Imports and large exports show up here.</p>
      ) : (
        <ul className="resolution-list card">
          {jobs.map((job) => (
            <li key={job.id} className="stack" data-testid="job">
              <span>
                <strong>{job.title}</strong>{" "}
                <span className="muted">
                  Started {formatDateTime(job.createdAt)}
                  {job.mine ? "" : ` by ${job.createdBy}`}
                  {job.finishedAt ? `, ended ${formatDateTime(job.finishedAt)}` : ""}.
                </span>
              </span>
              <JobProgress job={job} />
              <div className="actions">
                {job.status === "done" && job.file && (
                  <a className="button small" href={`/api/files/${job.file.id}`} download>
                    Download {job.file.name}
                  </a>
                )}
                {(job.status === "done" || (job.kind === "workbook.list.import" && !jobOpen(job))) && OPENS.includes(job.kind) && (
                  <a className="button small" href={`/import?job=${job.id}`}>
                    Open the import
                  </a>
                )}
                <JobCancel job={job} onChanged={() => void load()} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
