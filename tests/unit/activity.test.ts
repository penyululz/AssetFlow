import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { ACTIVITY_LABEL, activityLabel } from "@/lib/domain/activity";

it("has words for every change to an item, its stock or a site that the server records", () => {
  const files = readdirSync("lib/server", { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".ts"));
  const used = new Set(files.flatMap((name) => [...readFileSync(path.join("lib/server", name), "utf8").matchAll(/"((?:item|stock|lab)\.[a-zA-Z_.]+)"/g)].map((m) => m[1]!)));
  // Requests that are recorded as one line for each item, under the name of the change itself.
  for (const request of ["item.bulkEdit", "item.bulkArchive"]) used.delete(request);
  used.delete("item.attachment."); // the start of the three attachment names
  expect([...used].filter((action) => !ACTIVITY_LABEL[action])).toEqual([]);
});

it("never shows a code for a change it does not know", () => {
  expect(activityLabel("item.newThing")).toBe("New thing");
});
