import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

for (const root of ["../..", "../../desktop"]) {
  test(`registry archive names match the versions in ${root}/package-lock.json`, () => {
    const lock = JSON.parse(readFileSync(new URL(`${root}/package-lock.json`, import.meta.url), "utf8"));
    const mismatches = [];
    for (const [location, entry] of Object.entries<{ resolved?: string; version: string }>(lock.packages)) {
      if (!entry.resolved?.startsWith("https://registry.npmjs.org/")) continue;
      if (!new URL(entry.resolved).pathname.endsWith(`-${entry.version}.tgz`)) mismatches.push(location);
    }
    expect(mismatches).toEqual([]);
  });
}

test("the Windows desktop lock matches the approved tool versions", () => {
  const { packages } = JSON.parse(readFileSync(new URL("../../desktop/package-lock.json", import.meta.url), "utf8"));
  for (const [name, version] of Object.entries({electron:"45.8.2","electron-builder":"26.18.0"})) {
    const entry = packages["node_modules/" + name];
    expect(entry.version).toBe(version);
    expect(entry.integrity).toMatch(/^sha512-/);
  }
});
