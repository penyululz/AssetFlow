/**
 * What Add item and Add multiple need before they save. The server accepts an item without a type or a place
 * (a workbook import has neither), so this check lives in the forms.
 */
export type RequiredField = "labId" | "name" | "productTypeId" | "placeId";

const RULES: { path: RequiredField; label: string; message: string }[] = [
  { path: "labId", label: "Site", message: "Choose a site." },
  { path: "name", label: "Item name", message: "Enter the item name." },
  { path: "productTypeId", label: "Product type", message: "Choose the product type." },
  { path: "placeId", label: "Place", message: "Choose a place." },
];

/** The required fields left empty, in the order they appear in the form. Spaces alone count as empty. */
export function missingRequired(values: Record<RequiredField, string>): { path: RequiredField; message: string }[] {
  return RULES.filter((rule) => !(values[rule.path] ?? "").trim()).map(({ path, message }) => ({ path, message }));
}

/** One sentence naming what is missing, for the top of the form. */
export function requiredSummary(missing: { path: RequiredField }[]): string {
  const labels = missing.map((entry) => RULES.find((rule) => rule.path === entry.path)!.label);
  const list = labels.length > 1 ? `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}` : (labels[0] ?? "");
  return `Fill in ${list} to save this item.`;
}
