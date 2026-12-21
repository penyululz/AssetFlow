import { expect, test } from "vitest";
import { auditSource, classifyRun, collectAudit, reviewReport, summariseAudit } from "../../lib/domain/audit-summary";

const report = (total = 0) => ({
  metadata: { vulnerabilities: { critical: 0, high: total, moderate: 0, low: 0, info: 0, total } },
});

test("counts from npm audit metadata", () => {
  const counts = { critical: 1, high: 4, moderate: 11, low: 0, total: 16 };
  expect(summariseAudit({ metadata: { vulnerabilities: { ...counts, info: 0 } } })).toEqual({ ...counts, complete: true });
  expect(classifyRun(1, JSON.stringify(report(2)))).toBe("findings");
});

test("registry error is unavailable, never clean", () => {
  const error = { error: { code: "ENOTFOUND" } };
  expect(classifyRun(1, JSON.stringify(error))).toBe("unavailable");
  expect(summariseAudit(error).complete).toBe(false);
});

test("empty output is unavailable", () => {
  expect(classifyRun(null, "")).toBe("unavailable");
});

test("zero findings is clean", () => {
  expect(classifyRun(0, JSON.stringify(report()))).toBe("clean");
});

const stamp = { date: "2026-12-16", lockSha256: "a".repeat(64) };
const metadata = { ...stamp, runs: { "audit.json": 1, "audit-prod.json": 0 } };
const full = { ...report(1), auditReportVersion: 2, vulnerabilities: { example: { severity: "high" } } };

test("the report belongs to this date, lock and command", () => {
  expect(reviewReport(full, metadata, stamp, "audit.json").status).toBe("findings");
  const zero = { ...report(), auditReportVersion: 2, vulnerabilities: {} };
  expect(reviewReport(zero, metadata, stamp, "audit-prod.json").status).toBe("clean");
  expect(reviewReport(zero, metadata, stamp, "audit.json").status).toBe("unavailable");
  expect(reviewReport(full, { ...metadata, date: "2026-12-15" }, stamp, "audit.json").reason).toBe("wrong date");
  expect(reviewReport(full, { ...metadata, lockSha256: "b".repeat(64) }, stamp, "audit.json").reason).toBe("wrong lock");
  expect(reviewReport(full, { ...metadata, runs: {} }, stamp, "audit.json").status).toBe("unavailable");
});

test("a supplied report needs package details matching each severity count", () => {
  for (const data of [
    report(), { ...full, vulnerabilities: {} },
    { ...full, vulnerabilities: { example: { severity: "low" } } },
    { ...full, ...report() }, { ...full, auditReportVersion: 1 },
  ]) {
    expect(reviewReport(data, metadata, stamp, "audit-prod.json").status).toBe("unavailable");
  }
});

test("incomplete or inconsistent counts and command failures cannot pass", () => {
  for (const input of [{}, report(-1), report(1.5), { ...report(), error: {} }, { metadata: { vulnerabilities: { total: 0 } } }]) {
    expect(summariseAudit(input).complete).toBe(false);
  }
  const bad = report(2);
  bad.metadata.vulnerabilities.total = 0;
  expect(summariseAudit(bad).complete).toBe(false);
  expect(classifyRun(0, "{")).toBe("unavailable");
  for (const status of [1, 2, null]) expect(classifyRun(status, JSON.stringify(report()))).toBe("unavailable");
});

test("audits are collected online and read from supplied files only when npm is offline", () => {
  expect(auditSource({})).toBe("collected");
  expect(auditSource({ npm_config_offline: "false" })).toBe("collected");
  expect(auditSource({ npm_config_offline: "true" })).toBe("supplied");
});

test("a collected audit is checked like a supplied one, stamped with this run", () => {
  const text = JSON.stringify(full);
  expect(collectAudit({ status: 1, stdout: text }, stamp, "audit.json")).toMatchObject({ status: "findings", reason: "", text });
  const zero = JSON.stringify({ ...report(), auditReportVersion: 2, vulnerabilities: {} });
  expect(collectAudit({ status: 0, stdout: zero }, stamp, "audit-prod.json").status).toBe("clean");
  // Exit 1 with no findings, or findings that disagree with the details, cannot pass.
  expect(collectAudit({ status: 1, stdout: zero }, stamp, "audit-prod.json").status).toBe("unavailable");
  expect(collectAudit({ status: 1, stdout: JSON.stringify({ ...full, vulnerabilities: {} }) }, stamp, "audit.json").status).toBe("unavailable");
});

test("a collected audit that failed to run is unavailable, never clean", () => {
  expect(collectAudit({ status: null, stdout: "", failed: true }, stamp, "audit.json")).toMatchObject({ status: "unavailable", reason: "audit command failed" });
  expect(collectAudit({ status: 1, stdout: '{"error":{"code":"ENOTFOUND"}}' }, stamp, "audit.json").status).toBe("unavailable");
  expect(collectAudit({ status: 0, stdout: "{" }, stamp, "audit.json")).toMatchObject({ status: "unavailable", reason: "invalid JSON" });
  expect(collectAudit({ status: 0, stdout: "" }, stamp, "audit.json").status).toBe("unavailable");
});
