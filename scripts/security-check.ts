/** Inventory both package roots and audit them (or check supplied reports offline). Never infer clean from missing evidence. */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { auditSource, collectAudit, reviewReport, unavailableReport } from "../lib/domain/audit-summary";

const [, , flag, label, ...extra] = process.argv;
if (flag !== "--label" || !label || !["before", "after", "release", "ci"].includes(label) || extra.length) {
  throw new Error("Expected --label before|after|release|ci");
}
const root = path.resolve(import.meta.dirname, "..");
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Use npm run security:check -- --label " + label);
const date = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10); // Malaysia
const security = path.join(root, "docs/v3.4/security");
const output = path.join(security, date + "-" + label);
if (label === "before" && existsSync(output)) throw new Error("Preserve the existing baseline.");

const clean = (s: string) => {
  for (const [from, to] of [[root, "<repo>"], [homedir(), "<home>"]] as const) {
    for (const pattern of [from.replaceAll("\\", "\\\\"), from.replaceAll("\\", "/"), from]) {
      s = s.replaceAll(pattern, to);
    }
  }
  return s.replaceAll(`"dependent": "${path.basename(root)}"`, '"dependent": "<repo>"');
};
const source = auditSource(process.env);
const rows = [];
let blocked = false;
for (const name of ["root", "desktop"]) {
  const cwd = name === "root" ? root : path.join(root, name);
  const out = path.join(output, name);
  mkdirSync(out, { recursive: true });
  const write = (file: string, data: string) => writeFileSync(path.join(out, file), clean(data));
  const lock = readFileSync(path.join(cwd, "package-lock.json"), "utf8").replaceAll("\r\n", "\n");
  const hash = createHash("sha256").update(lock).digest("hex");
  const runs: Record<string, number | null> = {};
  for (const [file, ...args] of [
    ["node.txt", "--version"], ["npm.txt", "--version"], ["registry.txt", "config", "get", "registry"],
    ["outdated.json", "outdated", "--long", "--json"], ["ls.txt", "ls", "--all"],
    ["sbom.cdx.json", "sbom", "--sbom-format=cyclonedx"],
  ] as const) {
    const command = file === "node.txt" ? args : [npm, ...args];
    const result = spawnSync(process.execPath, command, {
      cwd, encoding: "utf8", timeout: 180_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true,
      env: { ...process.env, npm_config_audit: "false", npm_config_ignore_scripts: "true" },
    });
    const text = result.stdout ?? "";
    runs[file] = result.status;
    let valid = !result.error && text.trim().length > 0 && result.status === 0;
    if (file === "registry.txt" && text.trim() !== "https://registry.npmjs.org/") {
      throw new Error("The registry is unavailable or not approved.");
    }
    if (file.endsWith(".json")) {
      try {
        const data = JSON.parse(text);
        if (file === "outdated.json") {
          valid = !result.error && (result.status === 0 || (result.status === 1 && Object.keys(data).length > 0))
            && typeof data === "object" && !Array.isArray(data) && !("error" in data);
        } else valid &&= data.bomFormat === "CycloneDX" && Array.isArray(data.components);
      } catch { valid = false; }
    }
    if (!valid) {
      blocked = true;
      console.error(name, file, "unavailable", result.status, result.error?.name ?? "");
    }
    write(file, file === "ls.txt" ? text.trimEnd() + "\n" : text);
  }
  // Reports must be from this date and lock. Never reuse an earlier baseline for a new run.
  // Online, run both audits now. Offline, read reports supplied for this date and lock.
  const input = path.join(security, date + "-reports", name);
  const stamp = { date, lockSha256: hash };
  const reports: Record<string, { status: string; reason: string; source: string }> = {};
  for (const file of ["audit.json", "audit-prod.json"] as const) {
    let result: ReturnType<typeof reviewReport>;
    let text = "";
    if (source === "collected") {
      const run = spawnSync(process.execPath, [npm, "audit", "--json", ...(file === "audit-prod.json" ? ["--omit=dev"] : [])], {
        cwd, encoding: "utf8", timeout: 180_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true,
        env: { ...process.env, npm_config_ignore_scripts: "true" },
      });
      runs[file] = run.status;
      ({ text, ...result } = collectAudit({ status: run.status, stdout: run.stdout ?? "", failed: !!run.error }, stamp, file));
    } else {
      try {
        const meta = JSON.parse(readFileSync(path.join(input, "run.json"), "utf8"));
        text = readFileSync(path.join(input, file), "utf8");
        result = reviewReport(JSON.parse(text), meta, stamp, file);
      } catch (error) {
        result = unavailableReport(error instanceof SyntaxError ? "invalid JSON" : "missing or unreadable input");
      }
    }
    const { status, reason, summary } = result;
    reports[file] = { status, reason, source };
    if (status === "unavailable") console.error(name, file, "unavailable:", reason, `(${source})`);
    write(file, status === "unavailable" ? '{"error":{"code":"REPORT_UNAVAILABLE"}}\n' : text);
    // Electron is a development dependency but its binary ships. Keep all high counts visible.
    if (status === "unavailable" || ((file === "audit-prod.json" || name === "desktop") && (summary.critical || summary.high))) blocked = true;
    rows.push({ name, file, status, reason, ...(summary.complete ? summary : { complete: false }) });
  }
  write("run.json", JSON.stringify({ ...stamp, offline: process.env.npm_config_offline === "true", runs, reports }, null, 2) + "\n");
}
console.table(rows);
if (blocked) process.exitCode = 1;
