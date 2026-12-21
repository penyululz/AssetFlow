import { productName } from "../../lib/edition/product";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";

const api = path.resolve(import.meta.dirname, "../../app/api");
function routeFiles(dir = api): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? routeFiles(path.join(dir, entry.name)) : entry.name === "route.ts" ? [path.join(dir, entry.name)] : [],
  );
}

test("every route declares a need", () => {
  const files = routeFiles();
  expect(files.length).toBeGreaterThan(45);
  for (const file of files) {
    const name = path.relative(api, file).replaceAll("\\", "/");
    const source = readFileSync(file, "utf8");
    const handlers = source.match(/export async function (GET|POST|PUT|PATCH|DELETE)\b/g) ?? [];
    const guarded = source.match(/\b(route|publicRoute)\(request,/g) ?? [];
    expect(handlers.length, name).toBeGreaterThan(0);
    // Every handler goes through the checkpoint.
    expect(guarded.length, name).toBeGreaterThanOrEqual(handlers.length);
    // Every route( call names what it needs, as a string or an object, right after the request.
    for (const call of source.matchAll(/\broute\(request,\s*([^\n]{0,60})/g)) {
      expect(call[1], `${name}: ${call[0]}`).toMatch(/^("session"|"unmapped"|\{\s*permission:\s*"[a-z]+\.[a-z]+"\s*\})/);
    }
  }
});

// auth/verify is the second half of signing in over the internet: it needs the check cookie that a right password gave.
test("only the readiness check and the ways to start a session are public", () => {
  const publicOnes = routeFiles()
    .filter((file) => /\bpublicRoute\(request,/.test(readFileSync(file, "utf8")))
    .map((file) => path.relative(api, path.dirname(file)).replaceAll("\\", "/"))
    .sort();
  expect(publicOnes).toEqual(String(productName) === "Community" ? ["ready"] : ["auth/activate", "auth/claim", "auth/sign-in", "auth/verify", "ready"]);
});
