import { expect, test } from "vitest";
import { missingRequired, requiredSummary } from "@/lib/client/required";

// Add item and Add multiple refuse to save until these four are filled in.

const filled = { labId: "lab-1", name: "Projector", productTypeId: "type-1", placeId: "place-1" };

test("all four empty are listed in form order with their messages", () => {
  expect(missingRequired({ labId: "", name: "", productTypeId: "", placeId: "" })).toEqual([
    { path: "labId", message: "Choose a site." },
    { path: "name", message: "Enter the item name." },
    { path: "productTypeId", message: "Choose the product type." },
    { path: "placeId", message: "Choose a place." },
  ]);
});

test("a name of only spaces counts as empty", () => {
  expect(missingRequired({ ...filled, name: "   " }).map((entry) => entry.path)).toEqual(["name"]);
});

test("nothing is missing when all four are filled", () => {
  expect(missingRequired(filled)).toEqual([]);
});

test("the summary names what is missing in plain words", () => {
  expect(requiredSummary(missingRequired({ ...filled, productTypeId: "", placeId: "" }))).toBe("Fill in Product type and Place to save this item.");
  expect(requiredSummary(missingRequired({ ...filled, name: "", productTypeId: "", placeId: "" }))).toBe("Fill in Item name, Product type and Place to save this item.");
  expect(requiredSummary(missingRequired({ ...filled, placeId: "" }))).toBe("Fill in Place to save this item.");
});
