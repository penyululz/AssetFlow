/**
 * Puts together everything an installation needs, in dist/stage/app, ready for the installer to wrap.
 *
 *   npx tsx scripts/package.ts            build and stage
 *   npx tsx scripts/package.ts --skip-build   stage what is already built
 *
 *   dist/stage/app/
 *     .next/            the built application
 *     server.js         Next's minimal production server
 *     node_modules/     traced runtime files, without the compiler or browser-test tools
 *     drizzle/          database migrations
 *     engine-dist/cli.mjs      the engine's command line (set-up, backup, restore)
 *     runtime/node      Node
 *     runtime/pgsql     PostgreSQL (server programs only; no pgAdmin, no documentation)
 *     licenses/         the licences of the bundled programs
 *
 * Nothing from a developer's machine that is private goes in: no .env files, no databases, no uploaded
 * files, no certificates, no test results. The script checks that before it finishes.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { builtinModules, createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { nodeFileTrace } = require("next/dist/compiled/@vercel/nft") as {
  nodeFileTrace: (files: string[], options: { base: string; ignore: (file: string) => boolean }) => Promise<{ fileList: Set<string> }>;
};

const root = path.resolve(import.meta.dirname, "..");
const stage = path.join(root, "dist", "stage", "app");
const tools = path.join(root, ".tools");
const node = path.join(tools, "node", "node.exe");
const npm = path.join(tools, "node", "node_modules", "npm", "bin", "npm-cli.js");
const run = (args: string[], cwd = root) => execFileSync(node, args, { cwd, stdio: "inherit", env: { ...process.env, Path: `${path.join(tools, "node")};${process.env.Path ?? ""}`, NEXT_TELEMETRY_DISABLED: "1" } });
// Links inside the build (Next links its external packages) are copied as what they point at: an installation has no links.
const copy = (from: string, to: string, filter?: (source: string) => boolean) => cpSync(from, to, { recursive: true, filter, dereference: true });

if (!process.argv.includes("--skip-build")) {
  console.log("Building the application…");
  run([path.join(root, "node_modules", "next", "dist", "bin", "next"), "build"]);
  console.log("Building the host program…");
  run([npm, "run", "build:engine"]);
}
const standalone = path.join(root, ".next", "standalone");
for (const needed of [path.join(standalone, "server.js"), path.join(root, "engine-dist", "cli.mjs"), path.join(root, "engine-dist", "meta.json"), node, path.join(tools, "pgsql", "bin", "postgres.exe")]) {
  if (!existsSync(needed)) throw new Error(`Missing: ${needed}`);
}

console.log("Staging…");
const stageRoot = path.resolve(root, "dist", "stage");
if (stageRoot !== path.join(root, "dist", "stage")) throw new Error("Unsafe staging folder.");
rmSync(stageRoot, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
// Next's traced server omits the compiler and test tools. Never ship a local environment file
// that Next copied into its standalone output. Dereference Windows junctions for relocation.
copy(standalone, stage, (source) => {
  const relative = path.relative(standalone, source);
  if (!relative) return true;
  if (relative.split(path.sep).some((part) => /^\.env(?:\.|$)/.test(part))) return false;
  return [".next", "node_modules", "server.js", "package.json"].includes(relative.split(path.sep)[0]!);
});
copy(path.join(root, ".next", "static"), path.join(stage, ".next", "static"));
copy(path.join(root, "drizzle"), path.join(stage, "drizzle"));
mkdirSync(path.join(stage, "engine-dist"), { recursive: true });
cpSync(path.join(root, "engine-dist", "cli.mjs"), path.join(stage, "engine-dist", "cli.mjs"));
if (existsSync(path.join(root, "public"))) copy(path.join(root, "public"), path.join(stage, "public"));
for (const file of ["LICENSE"]) if (existsSync(path.join(root, file))) cpSync(path.join(root, file), path.join(stage, file));

console.log("Tracing the engine and Excel worker dependencies…");
// These entry points are outside Next's route graph. Trace them separately so migration and
// workbook-worker dependencies are present without reinstalling every production package.
const allowedDependency = (file: string) => ["node_modules", "engine-dist", "package.json"].includes((path.isAbsolute(file) ? path.relative(root, file) : file).split(/[\\/]/)[0]!);
// Trace external imports, not the engine's reads of user-selected backup/data folders.
const meta = JSON.parse(readFileSync(path.join(root, "engine-dist", "meta.json"), "utf8")) as { outputs: Record<string, { imports: { path: string; external?: boolean }[] }> };
const imports = new Set(Object.values(meta.outputs).flatMap((output) => output.imports.filter((item) => item.external && !item.path.startsWith("node:") && !builtinModules.includes(item.path)).map((item) => fileURLToPath(import.meta.resolve(item.path)))));
const traced = await nodeFileTrace([...imports, require.resolve("exceljs")], { base: root, ignore: (file) => !allowedDependency(file) });
for (const relative of traced.fileList) {
  if (!["node_modules", "engine-dist", "package.json"].includes(relative.split(/[\\/]/)[0]!)) throw new Error(`Unexpected engine dependency: ${relative}`);
  const source = path.resolve(root, relative);
  if (!source.startsWith(root + path.sep)) throw new Error(`Dependency outside the project: ${relative}`);
  const destination = path.join(stage, relative);
  mkdirSync(path.dirname(destination), { recursive: true });
  copy(source, destination);
  // Entry points may not trace their own export map; preserve package boundaries for ESM.
  for (let folder = path.dirname(source); folder.startsWith(path.join(root, "node_modules") + path.sep); folder = path.dirname(folder)) {
    if (existsSync(path.join(folder, "package.json"))) {
      const target = path.join(stage, path.relative(root, folder));
      mkdirSync(target, { recursive: true });
      cpSync(path.join(folder, "package.json"), path.join(target, "package.json"));
    }
  }
}
// Keep each included package's licence, including ones not needed by the runtime trace.
for (const entry of readdirSync(path.join(stage, "node_modules"), { withFileTypes: true, recursive: true })) {
  if (!entry.isFile() || entry.name !== "package.json") continue;
  const relative = path.relative(stage, entry.parentPath);
  const original = path.join(root, relative);
  if (!existsSync(original)) continue;
  for (const name of readdirSync(original)) {
    if (/^(licen[sc]e|copying|notice)(\.|$)/i.test(name) && statSync(path.join(original, name)).isFile()) cpSync(path.join(original, name), path.join(entry.parentPath, name));
  }
}
// Password hashing must work on a clean Windows machine.
if (!readdirSync(path.join(stage, "node_modules", "@node-rs")).some((name) => name.startsWith("argon2-win32"))) throw new Error("The password-hashing library's Windows binary was not installed.");
for (const name of ["playwright", "playwright-core", "typescript", "@next/swc-win32-x64-msvc"]) {
  if (existsSync(path.join(stage, "node_modules", name))) throw new Error(`Build/test tools must not ship: ${name}`);
}
cpSync(path.join(root, "package.json"), path.join(stage, "package.json"));

console.log("Bundling the runtimes…");
const runtime = path.join(stage, "runtime");
mkdirSync(path.join(runtime, "node"), { recursive: true });
cpSync(node, path.join(runtime, "node", "node.exe"));
cpSync(path.join(tools, "node", "LICENSE"), path.join(runtime, "node", "LICENSE"));
for (const part of ["bin", "lib", "share"]) copy(path.join(tools, "pgsql", part), path.join(runtime, "pgsql", part), (source) => !/\.(pdb|lib|a)$/i.test(source) && !/[\\/]share[\\/](doc|man)([\\/]|$)/.test(source));

const licenses = path.join(stage, "licenses");
mkdirSync(licenses, { recursive: true });
for (const [from, to] of [[path.join(tools, "pgsql", "server_license.txt"), "PostgreSQL.txt"], [path.join(tools, "pgsql", "commandlinetools_3rd_party_licenses.txt"), "PostgreSQL-third-party.txt"], [path.join(tools, "node", "LICENSE"), "Node.txt"]] as const) {
  if (existsSync(from)) cpSync(from, path.join(licenses, to));
}
writeFileSync(path.join(licenses, "README.txt"), "AssetFlow bundles these programs unchanged: Node.js (MIT), PostgreSQL (PostgreSQL Licence), Electron (MIT).\nThe licences of the JavaScript packages are in each package's folder under node_modules.\n");

// Nothing private may be in what is shipped.
const forbidden = /(^|[\\/])(\.env(\..*)?|\.devdb|\.files|\.verify|pgdata|secrets|test-results|playwright-report|.*\.(key|pfx|p12|dump))$/i;
let files = 0;
let bytes = 0;
for (const entry of readdirSync(stage, { withFileTypes: true, recursive: true })) {
  const full = path.join(entry.parentPath, entry.name);
  if (forbidden.test(full) && !full.includes(`${path.sep}node_modules${path.sep}`) && !full.includes(`${path.sep}runtime${path.sep}`)) throw new Error(`This must not be shipped: ${full}`);
  if (entry.isFile()) {
    files++;
    bytes += statSync(full).size;
  }
}
const version = (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { version: string }).version;
writeFileSync(path.join(stage, "VERSION"), `${version}\n`);
console.log(`Staged ${files} files, ${Math.round(bytes / 1024 / 1024)} MB, in ${stage}`);
