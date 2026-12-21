import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";
import pkg from "../../package.json";

const root = resolve(import.meta.dirname, "../..");
const pin = () => readFileSync(resolve(root, ".node-version"), "utf8").trim();

test("pinned Node matches .node-version", () => {
  expect(process.version).toBe("v" + pin());
});

test("packageManager pins npm 12.2.3", () => {
  expect(pkg).toHaveProperty("packageManager", "npm@12.2.3");
});

test("setup script downloads the pinned Node", () => {
  const setup = readFileSync(resolve(root, "scripts/setup-new-machine.ps1"), "utf8");
  expect(setup).toContain(`node-v${pin()}-win-x64.zip`);
});
