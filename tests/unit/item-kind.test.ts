import { expect, test } from "vitest";
import { showsItFields } from "@/lib/client/item-kind";
import type { Classification } from "@/lib/client/reference";

// IP address, AnyDesk ID and computer specifications are shown for IT equipment only.

// Only id, seedKey and parentId matter to the rule; the rest of an option is not needed here.
const option = (id: string, seedKey: string | null, parentId: string | null) => ({ id, seedKey, parentId }) as unknown as Classification["types"][number];
const lists: Classification = {
  groups: [option("it", "product_group.it", null), option("non-it", "product_group.non_it", null)],
  categories: [option("computing", null, "it"), option("tools", null, "non-it")],
  types: [option("laptop", null, "computing"), option("drill", null, "tools")],
};
const item = (patch: Partial<{ kind: string; name: string; productTypeId: string; stored: boolean }>) => ({ kind: "equipment", name: "Thing", productTypeId: "", stored: false, ...patch });

test("an IT product type shows the fields, a tool's type does not", () => {
  expect(showsItFields(item({ productTypeId: "laptop" }), lists)).toBe(true);
  expect(showsItFields(item({ kind: "tool", productTypeId: "drill" }), lists)).toBe(false);
});

test("with no type yet, a computer-like name shows them", () => {
  expect(showsItFields(item({ name: "Student laptop" }), lists)).toBe(true);
  expect(showsItFields(item({ name: "Soldering iron" }), lists)).toBe(false);
});

test("a supply never shows them, unless a value is already stored", () => {
  expect(showsItFields(item({ kind: "supply", name: "Desktop PC cleaning wipes" }), lists)).toBe(false);
  expect(showsItFields(item({ kind: "tool", productTypeId: "drill", stored: true }), lists)).toBe(true);
});

test("while the lists are loading, a chosen type shows them rather than hide them wrongly", () => {
  expect(showsItFields(item({ productTypeId: "drill" }), null)).toBe(true);
});
