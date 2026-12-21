import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { verifyStagedPackages } from "../../scripts/stage-versions";

const lock = {
  "": { dependencies: { book: "^1.0.0" } },
  "node_modules/book": { version: "1.2.0" },
  "node_modules/book/node_modules/@example/zip": { version: "2.0.1" },
  "node_modules/test-runner": { version: "1.0.0", dev: true },
};

let stage: string;
function add(location: string, version: string) {
  const file = join(stage, location, "package.json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ name: location.split("node_modules/").pop(), version }));
}

function fixture() {
  stage = mkdtempSync(join(tmpdir(), "assetflow-stage-test-"));
  add("node_modules/book", "1.2.0");
}
afterEach(() => { if (stage) rmSync(stage, { recursive: true, force: true }); });

test("staging checks nested scoped packages and ignores internal module format markers", () => {
  fixture();
  add("node_modules/book/node_modules/@example/zip", "2.0.1");
  add("node_modules/book/dist", "0.0.0");
  expect(verifyStagedPackages(stage, lock)).toBe(2);
  add("node_modules/book/node_modules/@example/zip", "2.0.0");
  expect(() => verifyStagedPackages(stage, lock)).toThrow(/zip.*2\.0\.0.*2\.0\.1/);
});

test("staging refuses missing direct packages, untracked packages and development tools", () => {
  fixture();
  expect(() => verifyStagedPackages(stage, { ...lock, "": { dependencies: { missing: "1" } } })).toThrow(/missing/);
  add("node_modules/unknown", "1.0.0");
  expect(() => verifyStagedPackages(stage, lock)).toThrow(/unknown/);
  add("node_modules/test-runner", "1.0.0");
  expect(() => verifyStagedPackages(stage, { ...lock, "node_modules/unknown": { version: "1.0.0" } })).toThrow(/test-runner/);
});

test("Zod may be bundled but optional Next compilers must stay out", () => {
  fixture();
  const withZod = { ...lock, "": { dependencies: { book: "^1.0.0", zod: "^4.6.7" } } };
  expect(verifyStagedPackages(stage, withZod)).toBe(1);
  add("node_modules/@next/swc-win32-x64-msvc", "16.5.2");
  expect(() => verifyStagedPackages(stage, {
    ...withZod, "node_modules/@next/swc-win32-x64-msvc": { version: "16.5.2" },
  })).toThrow(/swc-win32/);
});
