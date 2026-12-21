import { expect, test } from "vitest";
import { gate } from "@/lib/edition/request";
import { HERE } from "@/lib/server/local-gate";

const ask = (method: string, site: string | null, mode = "cors") => {
  const headers = new Headers({ host: "127.0.0.1:4000", "sec-fetch-mode": mode, ...(site ? { "sec-fetch-site": site } : {}) });
  const request = new Request("http://127.0.0.1:4000/api/inventory", { method, headers });
  return () => gate.origin(request, headers, HERE);
};

test("another website open in a browser on this computer cannot ask AssetFlow for anything", () => {
  for (const method of ["GET", "HEAD", "POST"]) expect(ask(method, "cross-site"), method).toThrow(/did not come from/);
  expect(ask("GET", "cross-site", "no-cors")).toThrow(/did not come from/);
});
test("the app itself, a download opened as a page, and Google sending the person back still work", () => {
  expect(ask("GET", "same-origin")).not.toThrow();
  expect(ask("GET", null)).not.toThrow();
  expect(ask("GET", "cross-site", "navigate")).not.toThrow();
  expect(ask("POST", "cross-site", "navigate")).toThrow();
});
