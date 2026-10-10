"use client";

import { useCallback, useEffect, useState } from "react";
import { read } from "@/lib/client/api";
import { formatDateTime } from "@/lib/client/format";
import { saveFailureText, useSaveSettled } from "@/lib/client/save";
import { useShell } from "./AppShell";
import { Icon } from "./Icon";
import { useForm } from "./useForm";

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
  cancelRequested: boolean;
  createdBy: string;
  mine: boolean;
  createdAt: string;
  finishedAt: string | null;
};
const STATUS: Record<Job["status"], string> = { queued: "Waiting to start", running: "Working", done: "Finished", failed: "Failed", cancelled: "Stopped" };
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
        setError(saveFailureText(failure));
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
  const label = `${STATUS[job.status]}${jobOpen(job) && known ? `: ${job.done} of ${job.total}` : ""}`;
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
export function JobsScreen() {
  const shell = useShell();
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setJobs((await read<{ jobs: Job[] }>("/api/jobs")).jobs);
      setError(null);
    } catch (failure) {
      setError(saveFailureText(failure));
      setJobs((current) => current ?? []);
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

  return (
    <div className="stack-lg">
      <header className="page-head">
        <div>
          <h1>Background work</h1>
          <p className="muted">Imports and large exports are done in the background while you carry on. You can leave this page; the work continues and its result waits here.</p>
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
        <p className="muted">Nothing has been started. A large export or an import shows up here when you start one.</p>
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
                {job.status === "done" && job.kind.startsWith("workbook.") && (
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
