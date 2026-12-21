import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { lookupCode, normaliseCode } from "@/lib/server/assets/scan";
import { addLab, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; tag: string; version: number } };

let t: TestDb;
let lab: string;

beforeAll(async () => {
  t = await openTestDb("lr3_scan");
  lab = (await addLab(t, "Electronics")).lab.id;
});
afterAll(async () => t.close());

const create = (extra: Record<string, unknown>) => mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Desktop", tracking: "individual", ...extra });
const look = (raw: string) => lookupCode(t.db, t.admin, raw);

describe("scan lookup", () => {
  test("trims what a scanner adds and ignores case", async () => {
    expect(normaliseCode(" \tabc\r\n")).toBe("abc");
    const { item } = await create({ tag: "TTC-ICT001" });
    expect(await look("  ttc-ict001\r\n")).toMatchObject({ itemId: item.id, tag: "TTC-ICT001", via: "tag", formerTag: null, labId: lab });
    expect(await look("ttc-ict001\t")).toMatchObject({ itemId: item.id });
  });

  test("a former tag finds the item under its current tag", async () => {
    const { item } = await create({ tag: "OLD-TAG-1" });
    await mutate(t.db, t.admin, "item.update", { id: item.id, expectedVersion: item.version, name: "Desktop", tag: "NEW-TAG-1" });
    expect(await look("old-tag-1\n")).toMatchObject({ itemId: item.id, tag: "NEW-TAG-1", formerTag: "old-tag-1", via: "tag" });
    expect(await look("NEW-TAG-1")).toMatchObject({ itemId: item.id, formerTag: null });
  });

  test("an asset number matches ignoring spaces and case, not hyphens", async () => {
    const { item } = await create({ assetNumber: "TTC-ICT-2025-001" });
    expect(await look(" ttc-ict-2025-001\t")).toMatchObject({ itemId: item.id, via: "asset_number", formerTag: null });
    expect(await look("TTC-ICT -2025-001")).toMatchObject({ itemId: item.id, via: "asset_number" });
    expect(await look("ttc ict 2025 001")).toBeNull();
  });

  test("when a tag and an asset number are the same text, the tag wins", async () => {
    const tagged = await create({ tag: "CLASH-1" });
    await create({ assetNumber: "clash-1" });
    expect(await look("clash-1")).toMatchObject({ itemId: tagged.item.id, via: "tag" });
  });

  test("an archived item is found", async () => {
    const { item } = await create({ tag: "GONE-1" });
    await mutate(t.db, t.admin, "item.archive", { id: item.id, expectedVersion: item.version, archived: true });
    expect(await look("gone-1")).toMatchObject({ itemId: item.id });
  });

  test("an unknown or empty code finds nothing", async () => {
    expect(await look("nope")).toBeNull();
    expect(await look("  \r\n")).toBeNull();
  });
});
