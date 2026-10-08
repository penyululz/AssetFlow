/**
 * Puts together everything an installation needs, in dist/stage/app, ready for the installer to wrap.
 *
 *   npx tsx scripts/package.ts            build and stage
 *   npx tsx scripts/package.ts --skip-build   stage what is already built
 *
 *   dist/stage/app/
 *     .next/            the built application
 *     node_modules/     what the application needs at run time, and nothing used only for development
 *     drizzle/          database migrations
 *     host/cli.mjs      the host's command line (set-up, services, backup, restore)
 *     runtime/node      Node
 *     runtime/pgsql     PostgreSQL (server programs only; no pgAdmin, no documentation)
 *     runtime/caddy     the HTTPS proxy
 *     runtime/winsw     the Windows service wrapper
 *     licenses/         the licences of the bundled programs
 *
 * Nothing from a developer's machine that is private goes in: no .env files, no databases, no uploaded
 * files, no certificates, no test results. The script checks that before it finishes.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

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
  run([npm, "run", "build:host"]);
}
for (const needed of [path.join(root, ".next", "BUILD_ID"), path.join(root, "host", "cli.mjs"), node, path.join(tools, "pgsql", "bin", "postgres.exe"), path.join(tools, "caddy", "caddy.exe"), path.join(tools, "winsw", "WinSW-x64.exe")]) {
  if (!existsSync(needed)) throw new Error(`Missing: ${needed}`);
}

console.log("Staging…");
rmSync(path.join(root, "dist", "stage"), { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
// The built application, without the build cache and without anything a development server left behind.
copy(path.join(root, ".next"), path.join(stage, ".next"), (source) => !/[\\/]\.next[\\/](cache|dev|trace)([\\/]|$)/.test(source));
copy(path.join(root, "drizzle"), path.join(stage, "drizzle"));
copy(path.join(root, "host"), path.join(stage, "host"));
if (existsSync(path.join(root, "public"))) copy(path.join(root, "public"), path.join(stage, "public"));
for (const file of ["package.json", "package-lock.json", "next.config.ts", "LICENSE"]) if (existsSync(path.join(root, file))) cpSync(path.join(root, file), path.join(stage, file));

console.log("Installing run-time packages only…");
run([npm, "ci", "--omit=dev", "--no-audit", "--no-fund", "--ignore-scripts"], stage);
// @node-rs/argon2 ships its Windows binary as an optional package; make sure it arrived, since scripts were not run.
if (!readdirSync(path.join(stage, "node_modules", "@node-rs")).some((name) => name.startsWith("argon2-win32"))) throw new Error("The password-hashing library's Windows binary was not installed.");

console.log("Bundling the runtimes…");
const runtime = path.join(stage, "runtime");
mkdirSync(path.join(runtime, "node"), { recursive: true });
cpSync(node, path.join(runtime, "node", "node.exe"));
cpSync(path.join(tools, "node", "LICENSE"), path.join(runtime, "node", "LICENSE"));
for (const part of ["bin", "lib", "share"]) copy(path.join(tools, "pgsql", part), path.join(runtime, "pgsql", part), (source) => !/\.(pdb|lib|a)$/i.test(source) && !/[\\/]share[\\/](doc|man)([\\/]|$)/.test(source));
mkdirSync(path.join(runtime, "caddy"), { recursive: true });
cpSync(path.join(tools, "caddy", "caddy.exe"), path.join(runtime, "caddy", "caddy.exe"));
mkdirSync(path.join(runtime, "winsw"), { recursive: true });
cpSync(path.join(tools, "winsw", "WinSW-x64.exe"), path.join(runtime, "winsw", "WinSW-x64.exe"));

const licenses = path.join(stage, "licenses");
mkdirSync(licenses, { recursive: true });
for (const [from, to] of [[path.join(tools, "pgsql", "server_license.txt"), "PostgreSQL.txt"], [path.join(tools, "pgsql", "commandlinetools_3rd_party_licenses.txt"), "PostgreSQL-third-party.txt"], [path.join(tools, "caddy", "LICENSE"), "Caddy.txt"], [path.join(tools, "node", "LICENSE"), "Node.txt"]] as const) {
  if (existsSync(from)) cpSync(from, path.join(licenses, to));
}
writeFileSync(path.join(licenses, "README.txt"), "Asset Management bundles these programs unchanged: Node.js (MIT), PostgreSQL (PostgreSQL Licence), Caddy (Apache-2.0), WinSW (MIT), Electron (MIT).\nThe licences of the JavaScript packages are in each package's folder under node_modules.\n");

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
