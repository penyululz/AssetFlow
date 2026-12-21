import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

type PackageEntry = { name?: string; version?: string; dev?: boolean; dependencies?: Record<string, string> };

/** Check the traced files, including nested copies, rather than resolving from the build machine. */
export function verifyStagedPackages(stage: string, packages: Record<string, PackageEntry>) {
  const seen = new Set<string>();
  for (const entry of readdirSync(path.join(stage, "node_modules"), { recursive: true, withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith("@") || entry.name.startsWith(".")) continue;
    const parent = path.relative(stage, entry.parentPath).split(path.sep).join("/");
    if (!/(^|\/)node_modules(\/@[^/]+)?$/.test(parent)) continue;
    const location = parent + "/" + entry.name;
    const expected = packages[location];
    if (!expected?.version) throw new Error(`Untracked package in stage: ${location}`);
    // Next records its compiler as an optional production dependency.
    if (expected.dev || /(^|\/)node_modules\/(?:@next\/swc-[^/]+|playwright|playwright-core|typescript)$/.test(location)) {
      throw new Error(`Build/test package in stage: ${location}`);
    }
    const actual = JSON.parse(readFileSync(path.join(entry.parentPath, entry.name, "package.json"), "utf8"));
    const name = expected.name ?? location.split("node_modules/").pop();
    if (actual.name !== name || actual.version !== expected.version) {
      throw new Error(`${location} contains ${actual.name}@${actual.version}, expected ${name}@${expected.version}`);
    }
    seen.add(location);
  }
  for (const direct of Object.keys(packages[""]?.dependencies ?? {})) {
    // Next compiles Zod into its server chunks. There is no separate manifest in the trace.
    if (direct === "zod") continue;
    if (!seen.has("node_modules/" + direct)) throw new Error(`Missing runtime package in stage: ${direct}`);
  }
  return seen.size;
}
