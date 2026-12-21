const unavailable = { critical: 0, high: 0, moderate: 0, low: 0, total: 0, complete: false };

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function count(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

export function summariseAudit(json: unknown) {
  if (!record(json) || "error" in json || !record(json.metadata)) return { ...unavailable };
  const values = json.metadata.vulnerabilities;
  if (!record(values)) return { ...unavailable };
  const { critical, high, moderate, low, info, total } = values;
  if (!count(critical) || !count(high) || !count(moderate) || !count(low) || !count(info) || !count(total) ||
      critical + high + moderate + low + info !== total) return { ...unavailable };
  return { critical, high, moderate, low, total, complete: true };
}

export function classifyRun(exitCode: number | null, stdout: string): "findings" | "clean" | "unavailable" {
  try {
    return classifySummary(exitCode, summariseAudit(JSON.parse(stdout)));
  } catch {
    return "unavailable";
  }
}

function classifySummary(exitCode: unknown, result: ReturnType<typeof summariseAudit>) {
  if (!result.complete || (exitCode !== 0 && exitCode !== 1)) return "unavailable";
  if (result.total) return "findings";
  return exitCode === 0 ? "clean" : "unavailable";
}

export function unavailableReport(reason: string) {
  return { status: "unavailable" as const, reason, summary: { ...unavailable } };
}

/** Validate the full supplied document separately from the lightweight summary API. */
export function reviewReport(
  data: unknown, meta: unknown, expected: { date: string; lockSha256: string }, file: "audit.json" | "audit-prod.json",
) {
  if (!record(meta) || !record(meta.runs)) return unavailableReport("missing run metadata");
  if (meta.date !== expected.date) return unavailableReport("wrong date");
  if (meta.lockSha256 !== expected.lockSha256) return unavailableReport("wrong lock");
  const summary = summariseAudit(data);
  const status = classifySummary(meta.runs[file], summary);
  if (status === "unavailable") return unavailableReport("invalid exit code or totals");
  if (!record(data) || data.auditReportVersion !== 2 || !record(data.vulnerabilities)) return unavailableReport("missing package details");
  const counts = { critical: 0, high: 0, moderate: 0, low: 0, info: 0 };
  const details = Object.values(data.vulnerabilities);
  for (const item of details) {
    if (!record(item) || typeof item.severity !== "string" || !Object.hasOwn(counts, item.severity)) return unavailableReport("invalid severity");
    counts[item.severity as keyof typeof counts]++;
  }
  if (details.length !== summary.total || counts.critical !== summary.critical || counts.high !== summary.high ||
      counts.moderate !== summary.moderate || counts.low !== summary.low) return unavailableReport("package counts disagree");
  return { status, reason: "", summary };
}

/** npm reaches the registry unless it is offline. Offline runs can only read supplied reports. */
export function auditSource(env: Record<string, string | undefined>): "collected" | "supplied" {
  return env.npm_config_offline === "true" ? "supplied" : "collected";
}

/** Check an npm audit this run made itself, with the same rules as a supplied report. */
export function collectAudit(
  run: { status: number | null; stdout: string; failed?: boolean },
  stamp: { date: string; lockSha256: string }, file: "audit.json" | "audit-prod.json",
) {
  if (run.failed) return { ...unavailableReport("audit command failed"), text: run.stdout };
  let data: unknown;
  try {
    data = JSON.parse(run.stdout);
  } catch {
    return { ...unavailableReport("invalid JSON"), text: run.stdout };
  }
  return { ...reviewReport(data, { ...stamp, runs: { [file]: run.status } }, stamp, file), text: run.stdout };
}
