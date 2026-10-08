import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AppError } from "@/lib/server/errors";
import { getItemDetail, listInventory } from "@/lib/server/inventory";
import type { TransferOrder } from "@/lib/server/transfers";
import { itemsExistSince, addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; tag: string; version: number; quantity: number; labId: string } };
type Order = { transfer: TransferOrder };

let t: TestDb;
let labA: string;
let labB: string;

beforeAll(async () => {
  t = await openTestDb("lr3_holds");
  await itemsExistSince(t, "2026-01-01");
  labA = (await addLab(t, "Electronics")).lab.id;
  labB = (await addLab(t, "Networking")).lab.id;
});
afterAll(async () => t.close());

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected the call to be rejected");
}
const group = (name: string, quantity: number) => mutate<One>(t.db, t.admin, "item.create", { labId: labA, kind: "tool", name, tracking: "group", quantity });
const supply = (name: string, quantity: number) => mutate<One>(t.db, t.admin, "item.create", { labId: labA, kind: "supply", name, quantity, stockUnit: "boxes" });
const send = (lines: unknown[]) => mutate<Order>(t.db, t.admin, "transfer.dispatch", { fromLabId: labA, toLabId: labB, lines });
const receive = (order: TransferOrder, lineIndex: number, quantity: number) =>
  mutate<Order>(t.db, t.admin, "transfer.receive", { id: order.id, expectedVersion: order.version, lines: [{ lineId: order.lines[lineIndex]!.id, quantity }] });
const resolve = (order: TransferOrder, kind: string, quantity: number, actor = t.admin, note = "Checked with both labs") =>
  mutate<Order>(t.db, actor, "transfer.resolve", { id: order.id, expectedVersion: order.version, lineId: order.lines[0]!.id, kind, quantity, note });
const qty = async (name: string, labId: string) => (await listInventory(t.db, t.admin, { labId, q: name })).items.reduce((sum, row) => sum + row.quantity, 0);
const noDrift = async () =>
  Number((await t.owner.query("select count(*) n from items i where i.tracking = 'stock' and i.quantity <> (select coalesce(sum(delta), 0) from stock_movements m where m.item_id = i.id)")).rows[0].n);

describe("L1: part of a grouped item can be transferred", () => {
  test("10 screwdrivers: send 4, receive 4; Lab A holds 6, Lab B holds 4 under its own tag, 10 in total", async () => {
    const source = await group("Split Screwdriver", 10);
    const sent = await send([{ itemId: source.item.id, quantity: 4 }]);
    expect(sent.transfer.lines[0]).toMatchObject({ quantity: 4, unresolved: 4 });
    expect(await qty("Split Screwdriver", labA)).toBe(6);
    expect(await qty("Split Screwdriver", labB)).toBe(0); // in transit is not at the destination

    const done = await receive(sent.transfer, 0, 4);
    expect(done.transfer.status).toBe("received");
    const there = await listInventory(t.db, t.admin, { labId: labB, q: "Split Screwdriver" });
    expect(there.items).toHaveLength(1);
    expect(there.items[0]).toMatchObject({ quantity: 4, tracking: "group" });
    expect(there.items[0]!.tag).not.toBe(source.item.tag);
    const here = await getItemDetail(t.db, t.admin, source.item.id);
    expect(here).toMatchObject({ quantity: 6, tag: source.item.tag, inTransit: false });
    const lineage = await t.owner.query("select split_from_item_id from items where id = $1", [there.items[0]!.id]);
    expect(lineage.rows[0].split_from_item_id).toBe(source.item.id);
    expect((await qty("Split Screwdriver", labA)) + (await qty("Split Screwdriver", labB))).toBe(10);
  });

  test("a partial group arrives in parts into one destination record; over-sending is refused; a whole group keeps its tag", async () => {
    const source = await group("Part Pliers", 8);
    expect((await failure(send([{ itemId: source.item.id, quantity: 9 }]))).code).toBe("INSUFFICIENT_QUANTITY");
    const sent = await send([{ itemId: source.item.id, quantity: 5 }]);
    const first = await receive(sent.transfer, 0, 3);
    expect(first.transfer.status).toBe("partially_received");
    await receive(first.transfer, 0, 2);
    const there = await listInventory(t.db, t.admin, { labId: labB, q: "Part Pliers" });
    expect(there.items.map((row) => row.quantity)).toEqual([5]);
    expect(await qty("Part Pliers", labA)).toBe(3);

    const whole = await group("Whole Kit", 4);
    const moved = await send([{ itemId: whole.item.id }]);
    await receive(moved.transfer, 0, 4);
    expect(await getItemDetail(t.db, t.admin, whole.item.id)).toMatchObject({ labId: labB, tag: whole.item.tag, quantity: 4 });
  });

  test("earlier inspection results stay with the original record and are not copied to the new one", async () => {
    const source = await group("Inspected Meter", 6);
    const week = await mutate<{ inspection: { id: string } }>(t.db, t.admin, "inspection.open", { labId: labA, weekEnding: "2026-10-02" });
    await mutate(t.db, t.admin, "inspection.observe", { inspectionId: week.inspection.id, itemId: source.item.id, groups: [{ quantity: 6, presence: "present", condition: "working" }] });
    const sent = await send([{ itemId: source.item.id, quantity: 2 }]);
    await receive(sent.transfer, 0, 2);
    const copies = await t.owner.query(
      "select count(*) n from observations o join items i on i.id = o.item_id join item_names n on n.id = i.name_id where n.name = 'Inspected Meter' and i.lab_id = $1",
      [labB],
    );
    expect(Number(copies.rows[0].n)).toBe(0);
  });
});

describe("L2: what does not arrive is held as unresolved, never put back as available", () => {
  const start = async (name: string) => {
    const boxes = await supply(name, 20);
    const sent = await send([{ itemId: boxes.item.id, quantity: 8 }]);
    const part = await receive(sent.transfer, 0, 5);
    const closed = await mutate<Order>(t.db, t.admin, "transfer.close", { id: part.transfer.id, expectedVersion: part.transfer.version, note: "3 boxes not delivered" });
    return { boxes, closed: closed.transfer };
  };
  const owned = async (name: string, order: TransferOrder) => {
    const line = (await t.owner.query("select quantity - received_quantity - returned_quantity - written_off_quantity as u from transfer_lines where order_id = $1", [order.id])).rows[0];
    return (await qty(name, labA)) + (await qty(name, labB)) + Number(line.u);
  };

  test("20 boxes, 8 sent, 5 received, closed: A 12, B 5, 3 unresolved; 20 still on the books but not 20 available", async () => {
    const { closed } = await start("Hold Gloves");
    expect(closed.status).toBe("closed_unresolved");
    expect(closed.discrepancy).toBe(true);
    expect(closed.lines[0]).toMatchObject({ quantity: 8, receivedQuantity: 5, returnedQuantity: 0, writtenOffQuantity: 0, unresolved: 3 });
    expect(await qty("Hold Gloves", labA)).toBe(12);
    expect(await qty("Hold Gloves", labB)).toBe(5);
    expect(await owned("Hold Gloves", closed)).toBe(20);
    expect(await noDrift()).toBe(0);
  });

  test("confirmed returned to the sender: A becomes 15, nothing unresolved, transfer reconciled", async () => {
    const { closed } = await start("Return Gloves");
    const fixed = await resolve(closed, "returned_to_sender", 3);
    expect(fixed.transfer.status).toBe("received");
    expect(fixed.transfer.lines[0]).toMatchObject({ returnedQuantity: 3, unresolved: 0 });
    expect(fixed.transfer.resolutions.map((r) => [r.kind, r.quantity, r.note])).toEqual([["returned_to_sender", 3, "Checked with both labs"]]);
    expect(await qty("Return Gloves", labA)).toBe(15);
    expect(await qty("Return Gloves", labB)).toBe(5);
  });

  test("received later at the destination: B becomes 8", async () => {
    const { closed } = await start("Late Gloves");
    const late = await receive(closed, 0, 3);
    expect(late.transfer.status).toBe("received");
    expect(await qty("Late Gloves", labB)).toBe(8);
    expect(await qty("Late Gloves", labA)).toBe(12);
  });

  test("a confirmed loss is written off only by an administrator: 17 remain on the books", async () => {
    const { closed } = await start("Lost Gloves");
    const tech = await addUser(t, "technician", "Loss Tech", [labA, labB]);
    const refused = await failure(resolve(closed, "written_off", 3, tech));
    expect(refused.status).toBe(403);
    // the technician can report it; reporting changes no quantity
    const reported = await resolve(closed, "reported_lost", 3, tech, "Courier cannot find them");
    expect(reported.transfer.lines[0]!.unresolved).toBe(3);
    expect(reported.transfer.status).toBe("closed_unresolved");
    const written = await resolve(reported.transfer, "written_off", 3, t.admin, "Courier confirmed loss, ref C-118");
    expect(written.transfer.lines[0]).toMatchObject({ writtenOffQuantity: 3, unresolved: 0 });
    expect(written.transfer.status).toBe("received");
    expect((await qty("Lost Gloves", labA)) + (await qty("Lost Gloves", labB))).toBe(17);
    expect(await noDrift()).toBe(0);
  });

  test("the same units cannot be resolved twice or beyond what is unresolved; a reason is required", async () => {
    const { closed } = await start("Twice Gloves");
    expect((await failure(resolve(closed, "returned_to_sender", 4))).code).toBe("OVER_RESOLUTION");
    expect((await failure(resolve(closed, "returned_to_sender", 3, t.admin, "  "))).issues[0]?.path).toBe("note");
    const once = await resolve(closed, "returned_to_sender", 2);
    expect((await failure(resolve(once.transfer, "never_dispatched", 2))).code).toBe("OVER_RESOLUTION");
    expect((await failure(resolve(closed, "returned_to_sender", 1))).code).toBe("VERSION_CONFLICT");
    const rest = await resolve(once.transfer, "never_dispatched", 1);
    expect(rest.transfer.lines[0]).toMatchObject({ returnedQuantity: 3, unresolved: 0 });
    expect(await qty("Twice Gloves", labA)).toBe(15);
  });

  test("an asset that did not arrive stays unavailable until resolved; written off, it is marked lost and kept on record", async () => {
    const pc = await mutate<One>(t.db, t.admin, "item.create", { labId: labA, kind: "equipment", name: "Held PC", tracking: "individual" });
    const sent = await send([{ itemId: pc.item.id }]);
    const closed = await mutate<Order>(t.db, t.admin, "transfer.close", { id: sent.transfer.id, expectedVersion: sent.transfer.version, note: "Did not arrive" });
    expect(closed.transfer.status).toBe("closed_unresolved");
    expect((await getItemDetail(t.db, t.admin, pc.item.id)).inTransit).toBe(true);
    expect((await failure(mutate(t.db, t.admin, "item.archive", { id: pc.item.id }))).code).toBe("IN_TRANSIT");
    await resolve(closed.transfer, "written_off", 1, t.admin, "Not found after search, ref L-9");
    const after = await getItemDetail(t.db, t.admin, pc.item.id);
    expect(after).toMatchObject({ lifecycle: "lost", inTransit: false, labId: labA });
    expect((await listInventory(t.db, t.admin, { labId: labA, q: pc.item.tag })).total).toBe(0);
  });

  test("a partly sent group that never arrives: returned units rejoin the original record", async () => {
    const source = await group("Bounce Cutters", 10);
    const sent = await send([{ itemId: source.item.id, quantity: 4 }]);
    const closed = await mutate<Order>(t.db, t.admin, "transfer.close", { id: sent.transfer.id, expectedVersion: sent.transfer.version, note: "Van never left" });
    expect(await qty("Bounce Cutters", labA)).toBe(6);
    await resolve(closed.transfer, "never_dispatched", 4, t.admin, "Driver confirmed nothing was loaded");
    expect(await qty("Bounce Cutters", labA)).toBe(10);
    expect(await qty("Bounce Cutters", labB)).toBe(0);
  });
});