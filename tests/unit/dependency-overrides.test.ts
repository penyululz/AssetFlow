import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire, findPackageJSON } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";

const semver: { satisfies(version: string, range: string): boolean } = createRequire(import.meta.url)("semver");

// Resolve from each consumer. A hoisted copy can differ from the one ExcelJS loads.
function manifest(name: string, parent = import.meta.url): string {
  const file = findPackageJSON(name, parent);
  if (!file) throw new Error(`Cannot resolve ${name} from ${parent}`);
  return file;
}

function check(name: string, parent: string, range: string) {
  const file = manifest(name, parent);
  const { version } = JSON.parse(readFileSync(file, "utf8"));
  expect(semver.satisfies(version, range), `${file} has ${version}, expected ${range}`).toBe(true);
}

const excel = manifest("exceljs");

test("unzipper is patched (GHSA-2756-j7rr-9464)", () => {
  check("unzipper", excel, ">=0.12.5");
});

test("uuid is patched (GHSA-w5hq-g745-h8pq)", () => {
  check("uuid", excel, ">=11.1.1");
});

// Desktop build tools: electron-builder (archive targets, Electron downloads) and node-gyp (header installs).
const desktop = new URL("../../desktop/package.json", import.meta.url).href;
const builderLib = manifest("app-builder-lib", manifest("electron-builder", desktop));
const tarUsers = { "app-builder-lib": builderLib, "node-gyp": manifest("node-gyp", manifest("@electron/rebuild", builderLib)) };

for (const [name, parent] of Object.entries(tarUsers)) {
  test(`desktop tar used by ${name} is patched (GHSA-7c32-79xj-j3jp and 22 more)`, () => {
    check("tar", parent, ">=8.0.2");
  });
}

// tar 8 rewrote its API. These are the calls app-builder-lib 26.18.0 makes, all awaited.
test("desktop tar still works for app-builder-lib's calls", async () => {
  const tar = createRequire(builderLib)("tar");
  const dir = mkdtempSync(path.join(tmpdir(), "tar-check-"));
  try {
    mkdirSync(path.join(dir, "in"));
    writeFileSync(path.join(dir, "in", "a.txt"), "hello");
    // out/targets/archive.js: portable, with a prefix folder.
    const archive = path.join(dir, "x.tar");
    await tar.create({ file: archive, portable: true, cwd: path.join(dir, "in"), prefix: "pkg" }, ["."]);
    // out/util/electronGet.js: a .tar or .tar.gz file, top folder stripped.
    const gz = path.join(dir, "x.tgz");
    await tar.create({ file: gz, gzip: true, cwd: path.join(dir, "in"), prefix: "pkg" }, ["."]);
    for (const file of [archive, gz]) {
      const out = mkdtempSync(path.join(dir, "out-"));
      await tar.extract({ file, cwd: out, strip: 1 });
      expect(readFileSync(path.join(out, "a.txt"), "utf8")).toBe("hello");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// node-gyp 12 pipes downloads into tar.extract() with no file. tar 8 has no such stream, so native
// rebuilds would fail. The desktop package has no native modules, and the build must never rebuild.
test("the desktop build never runs node-gyp", async () => {
  const pkg = JSON.parse(readFileSync(new URL(desktop), "utf8"));
  expect(pkg.dependencies ?? {}).toEqual({});
  expect(pkg.optionalDependencies ?? {}).toEqual({});
  expect(pkg.build.npmRebuild).toBe(false);
  expect(pkg.build.buildDependenciesFromSource ?? false).toBe(false);
  const tar = createRequire(tarUsers["node-gyp"])("tar");
  // If this starts passing a stream again, node-gyp's download path may work and this guard can be revisited.
  await expect(tar.extract({ strip: 1, cwd: tmpdir() })).rejects.toThrow(/needs input or file/);
});

test("glob is patched (GHSA-c6wh-w8c3-cv3g)", () => {
  const archiver = manifest("archiver", excel);
  for (const parent of [archiver, manifest("zip-stream", archiver)]) {
    const utils = manifest("archiver-utils", parent);
    check("glob", utils, ">14.0.5");
    // Both archiver-utils versions use the CommonJS sync API in file.expand.
    const file = createRequire(utils)("./file.js");
    expect(file.expand({ cwd: import.meta.dirname }, "dependency-overrides.*")).toContain("dependency-overrides.test.ts");
  }
});
