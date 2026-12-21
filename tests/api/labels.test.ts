import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { GET, POST } from "@/app/api/labels/route";
import { labelData } from "@/lib/server/assets/labels";
import { addLab, failure, mutate, openTestDb, type TestDb } from "../helpers/testdb";

vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "localhost:3000" }) }));

type One = { item: { id: string; tag: string; version: number } };
let t: TestDb;
let lab: string;

beforeAll(async () => {
  t = await openTestDb("lr3_labels");
  lab = (await addLab(t, "Electronics")).lab.id;
  (globalThis as { __lr3Db?: unknown }).__lr3Db = t.db;
});
afterAll(async () => {
  delete (globalThis as { __lr3Db?: unknown }).__lr3Db;
  await t.close();
});

const create = (extra: Record<string, unknown> = {}) => mutate<One>(t.db, t.admin, "item.create", { labId: lab, kind: "equipment", name: "Desktop", tracking: "individual", ...extra });

describe("label data", () => {
  test("archived items are left out and named", async () => {
    const live = await create();
    const gone = await create();
    await mutate(t.db, t.admin, "item.archive", { id: gone.item.id, expectedVersion: gone.item.version, archived: true });
    const result = await labelData(t.db, t.admin, { ids: [live.item.id, gone.item.id] });
    expect(result.labels.map((l) => l.tag)).toEqual([live.item.tag]);
    expect(result.leftOut).toEqual([{ tag: gone.item.tag, name: "Desktop" }]);
  });

  test("a place includes the places inside it, with the path", async () => {
    const room = (await mutate<{ place: { id: string } }>(t.db, t.admin, "place.create", { labId: lab, name: "Store" })).place;
    const shelf = (await mutate<{ place: { id: string } }>(t.db, t.admin, "place.create", { labId: lab, name: "Shelf", parentId: room.id })).place;
    const outside = (await mutate<{ place: { id: string } }>(t.db, t.admin, "place.create", { labId: lab, name: "Elsewhere" })).place;
    const a = await create({ placeId: room.id });
    const b = await create({ placeId: shelf.id, assetNumber: "AN-77" });
    await create({ placeId: outside.id });
    const result = await labelData(t.db, t.admin, { placeId: room.id });
    expect(result.labels.map((l) => l.tag).sort()).toEqual([a.item.tag, b.item.tag].sort());
    expect(result.labels.find((l) => l.tag === b.item.tag)).toMatchObject({ placePath: "Store › Shelf", assetNumber: "AN-77", siteCode: expect.any(String) });
    expect((await labelData(t.db, t.admin, { itemId: a.item.id })).labels).toHaveLength(1);
  });

  test("more than 500 ids are refused", async () => {
    const ids = Array.from({ length: 501 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    expect((await failure(labelData(t.db, t.admin, { ids }))).issues[0]?.message).toBe("Choose 500 items or fewer for one sheet run.");
  });
});

describe("a room whose items are all inside it", () => {
  test("a place with only nested items still has labels", async () => {
    const room = (await mutate<{ place: { id: string } }>(t.db, t.admin, "place.create", { labId: lab, name: "Workshop" })).place;
    const shelf = (await mutate<{ place: { id: string } }>(t.db, t.admin, "place.create", { labId: lab, name: "Rack", parentId: room.id })).place;
    const kept = await create({ placeId: shelf.id });
    const result = await labelData(t.db, t.admin, { placeId: room.id });
    expect(result.labels.map((l) => l.tag)).toEqual([kept.item.tag]);
  });
});

describe("GET and POST /api/labels", () => {
  const post = (body: unknown) => POST(new Request("http://localhost:3000/api/labels", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));

  test("POST with two ids returns the PDF", async () => {
    const a = await create();
    const b = await create();
    const response = await post({ ids: [a.item.id, b.item.id], start: 3 });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
    expect(response.headers.get("Content-Disposition")).toMatch(/^attachment; filename="labels-\d{4}-\d{2}-\d{2}\.pdf"$/);
    expect(Buffer.from(await response.arrayBuffer()).subarray(0, 5).toString()).toBe("%PDF-");
  });

  test("POST with 501 ids is refused with the copy", async () => {
    const ids = Array.from({ length: 501 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    const response = await post({ ids, start: 1 });
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain("Choose 500 items or fewer for one sheet run.");
  });

  test("GET with start=0 is refused", async () => {
    const one = await create();
    const response = await GET(new Request(`http://localhost:3000/api/labels?item=${one.item.id}&start=0`));
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain("Choose a start position from 1 to 24.");
    expect((await GET(new Request(`http://localhost:3000/api/labels?item=${one.item.id}&start=2`))).status).toBe(200);
  });
});
