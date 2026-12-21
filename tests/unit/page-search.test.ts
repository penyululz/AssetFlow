import { expect, test } from "vitest";
import { hostedPages, pageMatches } from "@/lib/domain/hosted-path";

test("a page is found by its name, the menu's word and the names used before 3.4", () => {
  const found = (typed: string) => hostedPages.filter((page) => pageMatches(page, typed));
  expect(found("Loans")).toEqual(["checkouts"]);
  expect(found("Checkout")).toContain("checkouts");
  expect(found("repair")).toContain("maintenance");
  expect(found("Inspections")).toContain("inspections");
  expect(found("procurement")).toEqual(["purchases"]);
  expect(found("  ")).toEqual([]);
});
