/**
 * Reading a list somebody already keeps: which row holds the headings, what each column is, and how the values people
 * type (dates, prices, placeholders) are read. Everything here is a suggestion the person sees and can change.
 */
import { describe, expect, test } from "vitest";
import { dateFrom, dateOrderOf, headingRowOf, LIST_FIELDS, moneyFrom, quantityFrom, suggestColumns, textFrom } from "@/lib/domain/asset-list";

const suggest = (headings: (string | null)[], rows: (string | null)[][] = [headings.map(() => "x")]) => suggestColumns(headings, rows);

describe("the row that holds the headings", () => {
  test("is found under a title and a blank line", () => {
    expect(headingRowOf([["Riverside Makerspace equipment list", null, null], [null, null, null], ["Asset Tag", "Description", "Serial No."], ["RM-001", "Laptop", "SN1"]])).toBe(2);
  });
  test("is the first row with several words when none of them is known", () => {
    expect(headingRowOf([["Inventar"], ["Bezeichnung", "Raum"], ["Laptop", "Büro"]])).toBe(1);
  });
  test("is the first row of a plain table", () => {
    expect(headingRowOf([["Name", "Qty"], ["Chair", "24"]])).toBe(0);
  });
  test("a data row that happens to hold a known word does not win over the real headings", () => {
    expect(headingRowOf([["Item", "Make", "Location"], ["Label printer", "Brother", "Store"], ["Serial cable", "Belkin", "Store"]])).toBe(0);
  });
});

describe("what each column is", () => {
  test("a typical equipment list is matched, and what has no field is kept in the notes", () => {
    expect(suggest(["Asset Tag", "Description", "Category", "Make", "Model", "Serial No.", "Room", "Assigned To", "Qty", "Date Purchased", "Cost", "Supplier", "Warranty Expiry", "Condition", "Remarks"])).toEqual([
      "tag", "name", "type", "brand", "model", "serial", "place", "person", "quantity", "purchaseDate", "cost", "supplier", "warrantyEnd", "keep", "notes",
    ]);
  });
  test("each field is used once: the more exact heading wins and the other is kept in the notes", () => {
    expect(suggest(["Description", "Item name", "Location", "Room"])).toEqual(["keep", "name", "location", "place"]);
  });
  test("headings are read whatever their case, punctuation or a unit in brackets", () => {
    expect(suggest(["ITEM  NAME *", "Unit price (RM)", "S/N", "Qty."], [["Laptop", "10", "ABC1", "1"]])).toEqual(["name", "cost", "serial", "quantity"]);
  });
  test("a running number is left out, not taken for a serial number or a tag", () => {
    const rows = [["1", "Laptop"], ["2", "Projector"], ["3", "Drill"]];
    expect(suggest(["No.", "Equipment"], rows)).toEqual(["skip", "name"]);
    expect(suggest(["S/N", "Equipment"], rows)).toEqual(["skip", "name"]);
  });
  test("a column with nothing in it is left out", () => {
    expect(suggest(["Name", "Colour", null], [["Laptop", null, null]])).toEqual(["name", "skip", "skip"]);
  });
  test("a column without a heading that holds something is kept, not dropped", () => {
    expect(suggest(["Name", null], [["Laptop", "blue"]])).toEqual(["name", "keep"]);
  });
  test("the headings AssetFlow itself writes are all recognised", () => {
    expect(suggest(["Asset tag", "Item name", "Kind", "Product type", "Brand", "Model", "Serial number", "Asset number", "Quantity", "Unit", "Site", "Room or storage", "Spot in the room", "Person in charge", "Purchase date", "Price of one", "Supplier", "Warranty end", "IP address", "Notes"])).toEqual([
      "tag", "name", "kind", "type", "brand", "model", "serial", "assetNumber", "quantity", "unit", "site", "place", "location", "person", "purchaseDate", "cost", "supplier", "warrantyEnd", "ipAddress", "notes",
    ]);
  });
  test("every suggestion is a field the screen offers", () => {
    const keys = LIST_FIELDS.map((field) => field.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const field of suggest(["Whatever", "Item"])) expect(keys).toContain(field);
  });
});

describe("values as people type them", () => {
  test("placeholders mean nothing is recorded", () => {
    for (const text of ["-", "–", "N/A", "n.a.", "nil", "None", "  "]) expect(textFrom(text)).toBeNull();
    expect(textFrom("  Office   2 ")).toBe("Office 2");
    expect(textFrom(1001)).toBe("1001");
    expect(textFrom({ date: "2024-03-04" })).toBe("2024-03-04");
  });
  test("a leading apostrophe that only protects a formula is taken off", () => {
    expect(textFrom("'=SUM(A1)")).toBe("=SUM(A1)");
    expect(textFrom("'90s radio")).toBe("'90s radio");
  });
  test("dates", () => {
    expect(dateFrom({ date: "2024-03-04" }, "dmy")).toBe("2024-03-04");
    expect(dateFrom("4/3/2024", "dmy")).toBe("2024-03-04");
    expect(dateFrom("4/3/2024", "mdy")).toBe("2024-04-03");
    expect(dateFrom("2024-03-04", "mdy")).toBe("2024-03-04");
    expect(dateFrom("4 Mar 2024", "dmy")).toBe("2024-03-04");
    expect(dateFrom("March 4, 2024", "dmy")).toBe("2024-03-04");
    expect(dateFrom(45355, "dmy")).toBe("2024-03-04"); // a date whose cell lost its format
    expect(dateFrom("2019", "dmy")).toBeNull();
    expect(dateFrom(2019, "dmy")).toBeNull();
    expect(dateFrom("31/02/2024", "dmy")).toBeNull();
    expect(dateFrom("about 2018", "dmy")).toBeNull();
  });
  test("the order of day and month is taken from dates that can only be read one way", () => {
    expect(dateOrderOf(["03/14/2024", "04/05/2024"])).toEqual({ order: "mdy", sure: true });
    expect(dateOrderOf(["14/03/2024", "04/05/2024"])).toEqual({ order: "dmy", sure: true });
    expect(dateOrderOf(["04/05/2024"])).toEqual({ order: "dmy", sure: false });
    expect(dateOrderOf(["2024-05-04", { date: "2024-01-01" }])).toEqual({ order: "dmy", sure: true });
  });
  test("prices", () => {
    expect(moneyFrom(4200)).toBe("4200.00");
    expect(moneyFrom(33.333333)).toBe("33.33");
    expect(moneyFrom("RM 389.00")).toBe("389.00");
    expect(moneyFrom("$1,299.50")).toBe("1299.50");
    expect(moneyFrom("1.299,50 €")).toBe("1299.50");
    expect(moneyFrom("1,299")).toBe("1299.00");
    expect(moneyFrom("12,5")).toBe("12.50");
    expect(moneyFrom("about 50")).toBeNull();
    expect(moneyFrom("-20")).toBeNull();
    expect(moneyFrom("free")).toBeNull();
  });
  test("quantities are whole numbers, or not used", () => {
    expect(quantityFrom(24)).toBe(24);
    expect(quantityFrom("24")).toBe(24);
    expect(quantityFrom("1,200")).toBe(1200);
    expect(quantityFrom("24 pcs")).toBe(24);
    expect(quantityFrom(1.5)).toBeNull();
    expect(quantityFrom("a few")).toBeNull();
    expect(quantityFrom("-3")).toBeNull();
  });
});
