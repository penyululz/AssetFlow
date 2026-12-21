import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { listInventory, type ItemRow } from "@/lib/server/assets/inventory";
import { isRetryable } from "@/lib/server/mutations";
import { addLab, failure, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: ItemRow };
type Order = { transfer: { id: string; version: number; lines: { id: string }[] } };

let t: TestDb;
let lab1: string;
let lab2: string;

beforeAll(async () => {
  t = await openTestDb("lr3_identity");
  lab1 = (await addLab(t, "Electronics")).lab.id;
  lab2 = (await addLab(t, "Networking")).lab.id;
});
afterAll(async () => t.close());

const create = (extra: Record<string, unknown>, labId = lab1) =>
  mutate<One>(t.db, t.admin, "item.create", { labId, kind: "equipment", name: "Desktop", tracking: "individual", ...extra });

describe("brand and asset number", () => {
  test("saves brand and asset number and lists them", async () => {
    const { item } = await create({ brand: "  Dell ", assetNumber: " ID-100 " });
    expect(item).toMatchObject({ brand: "Dell", assetNumber: "ID-100" });
    const listed = (await listInventory(t.db, t.admin, { labId: lab1, q: item.tag })).items[0]!;
    expect(listed).toMatchObject({ brand: "Dell", assetNumber: "ID-100" });
    const edited = await mutate<One>(t.db, t.admin, "item.update", { id: item.id, expectedVersion: item.version, name: "Desktop", brand: "HP", assetNumber: "ID-100" });
    expect(edited.item).toMatchObject({ brand: "HP", assetNumber: "ID-100" });
  });

  test("refuses an asset number another live item uses, written differently", async () => {
    const first = await create({ name: "Holder", assetNumber: "TTC-ICT 001" });
    const message = `Asset number ttc-ict001 is already used by ${first.item.tag} Holder.`;
    const check = (error: { issues: { path: string; message: string; row?: number }[] }, row?: number) =>
      expect(error.issues).toContainEqual(expect.objectContaining({ path: "assetNumber", message, ...(row === undefined ? {} : { row }) }));

    check(await failure(create({ name: "Other", assetNumber: "ttc-ict001" }, lab2)));

    const other = await create({ name: "Other", assetNumber: "OTHER-1" }, lab2);
    check(await failure(mutate(t.db, t.admin, "item.update", { id: other.item.id, expectedVersion: other.item.version, name: "Other", assetNumber: "ttc-ict001" })));

    const batch = await failure(
      mutate(t.db, t.admin, "item.batchCreate", {
        labId: lab2, kind: "equipment", name: "Batch",
        rows: [{ assetNumber: "B-1" }, { assetNumber: "ttc-ict001" }],
      }),
    );
    check(batch, 1);
    // nothing from the refused batch was saved
    expect(Number((await t.owner.query("select count(*) n from items where asset_number = 'B-1'")).rows[0].n)).toBe(0);

    // an item keeps its own number when it is edited
    const same = await mutate<One>(t.db, t.admin, "item.update", { id: first.item.id, expectedVersion: first.item.version, name: "Holder", assetNumber: "ttc-ict 001" });
    expect(same.item.assetNumber).toBe("ttc-ict 001");
  });

  test("a clash on the asset number index is run again so the person sees the ordinary message", () => {
    const clash = { code: "23505", constraint: "items_asset_number_uq" };
    expect(isRetryable(clash, 0)).toBe(true);
    expect(isRetryable(clash, 4)).toBe(true);
    expect(isRetryable(clash, 5)).toBe(false);
    expect(isRetryable({ code: "40001" }, 0)).toBe(true);
    expect(isRetryable({ code: "23505", constraint: "items_tag_lower_uq" }, 0)).toBe(false);
    expect(isRetryable({}, 0)).toBe(false);
  });

  test("two people saving the same asset number at once: one saves, the other gets the ordinary message", async () => {
    const results = await Promise.allSettled([
      create({ name: "Race A", assetNumber: "RACE 1" }),
      create({ name: "Race B", assetNumber: "race1" }, lab2),
    ]);
    const saved = results.filter((result) => result.status === "fulfilled");
    const refused = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(saved).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(JSON.stringify(refused[0]!.reason.issues)).toMatch(/Asset number .* is already used by /);
    expect(refused[0]!.reason.code).toBe("VALIDATION");
  });

  test("two rows of one batch cannot share a number", async () => {
    const batch = await failure(
      mutate(t.db, t.admin, "item.batchCreate", { labId: lab2, kind: "equipment", name: "Twin", rows: [{ assetNumber: "TW 1" }, { assetNumber: "tw1" }] }),
    );
    expect(batch.issues).toContainEqual(expect.objectContaining({ path: "assetNumber", row: 1 }));
  });

  test("a retired item keeps its asset number", async () => {
    const holder = await create({ name: "Old", assetNumber: "RET-1" });
    await mutate(t.db, t.admin, "item.retire", { id: holder.item.id, lifecycle: "retired", reason: "Beyond repair" });
    const refused = await failure(create({ name: "New", assetNumber: "ret-1" }, lab2));
    expect(refused.issues[0]).toMatchObject({ path: "assetNumber", message: `Asset number ret-1 is already used by ${holder.item.tag} Old.` });
  });

  test("restoring an archived item clears an asset number now in use", async () => {
    const a = await create({ name: "Archived A", assetNumber: "X1" });
    await mutate(t.db, t.admin, "item.archive", { id: a.item.id });
    const b = await create({ name: "Taker B", assetNumber: "x1" }, lab2);
    const restored = await mutate<One & { message?: string }>(t.db, t.admin, "item.restore", { id: a.item.id });
    expect(restored.item).toMatchObject({ archived: false, assetNumber: null });
    expect(JSON.stringify(restored)).toContain(`${b.item.tag} Taker B`);
    const audit = (await t.owner.query("select detail from audit_events where entity_id = $1 and action = 'item.restore'", [a.item.id])).rows[0].detail;
    expect(audit.clearedAssetNumber).toBe("X1");

    // with no clash the number stays
    const c = await create({ name: "Archived C", assetNumber: "X2" });
    await mutate(t.db, t.admin, "item.archive", { id: c.item.id });
    const back = await mutate<One>(t.db, t.admin, "item.restore", { id: c.item.id });
    expect(back.item.assetNumber).toBe("X2");
  });

  test("search finds asset number and brand", async () => {
    await create({ name: "Findable", brand: "Zebratronic", assetNumber: "QRS-777" });
    expect((await listInventory(t.db, t.admin, { q: "zebratron" })).items.map((row) => row.name)).toContain("Findable");
    expect((await listInventory(t.db, t.admin, { q: "qrs-777" })).items.map((row) => row.name)).toContain("Findable");
    expect((await listInventory(t.db, t.admin, { q: "qr" })).items.map((row) => row.name)).toContain("Findable");
  });

  test("brand and asset number have trigram search indexes", async () => {
    const found = (await t.owner.query("select indexname from pg_indexes where tablename = 'items' and indexname in ('items_brand_trgm', 'items_asset_number_trgm')")).rows;
    expect(found).toHaveLength(2);
  });

  test("existing model text is untouched", async () => {
    const { item } = await create({ name: "Model only", model: "Dell OptiPlex 7010" });
    expect(item).toMatchObject({ model: "Dell OptiPlex 7010", brand: null, assetNumber: null });
  });

  test("a split record gets the brand but not the asset number", async () => {
    const group = await create({ name: "Brand monitors", tracking: "group", quantity: 4, brand: "Samsung", assetNumber: "GRP-9" });
    const sent = await mutate<Order>(t.db, t.admin, "transfer.dispatch", { fromLabId: lab1, toLabId: lab2, lines: [{ itemId: group.item.id, quantity: 2 }] });
    await mutate(t.db, t.admin, "transfer.receive", { id: sent.transfer.id, expectedVersion: sent.transfer.version, lines: [{ lineId: sent.transfer.lines[0]!.id, quantity: 2 }] });
    const split = (await t.owner.query("select brand, asset_number from items where split_from_item_id = $1", [group.item.id])).rows;
    expect(split).toEqual([{ brand: "Samsung", asset_number: null }]);
  });
});
