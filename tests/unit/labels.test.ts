import { describe, expect, test } from "vitest";
import { labelSlot, labelsPdf, parseStart, type LabelData } from "@/lib/server/assets/labels";

const MM = 72 / 25.4;
const label = (n: number): LabelData => ({ tag: `TTC-ICT${String(n).padStart(3, "0")}`, name: "Desktop computer", assetNumber: null, siteCode: "TTC", placePath: "Room 1" });

describe("label sheet", () => {
  test("slots follow the 3 by 8 grid of the A4 sheet", () => {
    expect(labelSlot(1).x).toBeCloseTo(7.25 * MM, 6);
    expect(labelSlot(1).y).toBeCloseTo(12.9 * MM, 6);
    expect(labelSlot(2).x - labelSlot(1).x).toBeCloseTo(66 * MM, 6);
    expect(labelSlot(4).y - labelSlot(1).y).toBeCloseTo(33.9 * MM, 6);
    expect(labelSlot(24).x).toBeCloseTo((7.25 + 2 * 66) * MM, 6);
    expect(labelSlot(24).y).toBeCloseTo((12.9 + 7 * 33.9) * MM, 6);
    expect(labelSlot(1)).toMatchObject({ width: 63.5 * MM, height: 33.9 * MM });
  });

  test("30 labels starting at position 20 take three sheets", async () => {
    const pdf = await labelsPdf(Array.from({ length: 30 }, (_, i) => label(i)), 20);
    const pages = (pdf.toString("latin1").match(/\/Type \/Page(?!s)/g) ?? []).length;
    expect(pages).toBe(3);
    expect((await labelsPdf([label(1)], 1)).subarray(0, 5).toString()).toBe("%PDF-");
  });

  test("a tag too long for the code is refused", async () => {
    await expect(labelsPdf([{ ...label(1), tag: "X".repeat(63) }], 1)).rejects.toThrow("Text is too long for a QR label (62 bytes at most).");
  });

  test("the start position must be 1 to 24", () => {
    expect(parseStart(null)).toBe(1);
    expect(parseStart("24")).toBe(24);
    for (const bad of ["0", "25", "1.5", "x"]) expect(() => parseStart(bad)).toThrow("Choose a start position from 1 to 24.");
  });
});
