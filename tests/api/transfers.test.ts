import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AppError } from "@/lib/server/errors";
import { getItemDetail, listInventory } from "@/lib/server/inventory";
import { getTransfer, listTransfers, type TransferOrder } from "@/lib/server/transfers";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; tag: string; version: number; quantity: number; labId: string } };
type Order = { transfer: TransferOrder };

let t: TestDb;
let labA: string;
let labB: string;

beforeAll(async () => {
  t = await openTestDb("lr3_transfer");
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
const asset = (name: string, labId = labA) => mutate<One>(t.db, t.admin, "item.create", { labId, kind: "equipment", name, tracking: "individual" });
const supply = (name: string, quantity: number, labId = labA) => mutate<One>(t.db, t.admin, "item.create", { labId, kind: "supply", name, quantity, stockUnit: "boxes" });
/** Everything the organisation owns of a supply name: balances in every lab plus what is on the way. */
const owned = async (name: string) =>
  Number(
    (
      await t.owner.query(
        `select (select coalesce(sum(i.quantity), 0) from items i join item_names n on n.id = i.name_id where n.name = $1)
              + (select coalesce(sum(l.quantity - l.received_quantity - l.returned_quantity - l.written_off_quantity), 0) from transfer_lines l
                 join items i on i.id = l.item_id join item_names n on n.id = i.name_id
                 join transfer_orders o on o.id = l.order_id where n.name = $1 and i.tracking = 'stock') as n`,
        [name],
      )
    ).rows[0].n,
  );

describe("scenario I: a transfer with assets and pooled stock", () => {
  test("dispatch, partial receipt, discrepancy and close: nothing is created or lost along the way", async () => {
    const pc1 = await asset("Transfer PC");
    const pc2 = await asset("Transfer PC");
    const gloves = await supply("Transfer Gloves", 20);
    expect(await owned("Transfer Gloves")).toBe(20);

    // Dispatch two assets and 8 boxes.
    const sent = await mutate<Order>(t.db, t.admin, "transfer.dispatch", {
      fromLabId: labA, toLabId: labB, note: "Term 2 set-up",
      lines: [{ itemId: pc1.item.id }, { itemId: pc2.item.id }, { itemId: gloves.item.id, quantity: 8 }],
    });
    expect(sent.transfer.status).toBe("in_transit");
    expect(sent.transfer.ref).toMatch(/^TR-\d{5}$/);
    expect(sent.transfer.lines).toHaveLength(3);

    // In transit: gone from what the source can issue, not yet available at the destination.
    expect((await getItemDetail(t.db, t.admin, gloves.item.id)).quantity).toBe(12);
    expect((await listInventory(t.db, t.admin, { labId: labB, q: "Transfer" })).total).toBe(0);
    const stillAtSource = await listInventory(t.db, t.admin, { labId: labA, q: "Transfer PC" });
    expect(stillAtSource.items.every((row) => row.inTransit)).toBe(true);
    expect(await owned("Transfer Gloves")).toBe(20);

    // An item on the way cannot be dispatched again, moved or archived.
    expect((await failure(mutate(t.db, t.admin, "transfer.dispatch", { fromLabId: labA, toLabId: labB, lines: [{ itemId: pc1.item.id }] }))).code).toBe("IN_TRANSIT");
    expect((await failure(mutate(t.db, t.admin, "item.archive", { id: pc1.item.id }))).code).toBe("IN_TRANSIT");

    // Partial receipt: one PC and 5 boxes arrive.
    const lines = sent.transfer.lines;
    const part = await mutate<Order>(t.db, t.admin, "transfer.receive", {
      id: sent.transfer.id, expectedVersion: sent.transfer.version,
      lines: [{ lineId: lines[0]!.id, quantity: 1 }, { lineId: lines[2]!.id, quantity: 5 }],
    });
    expect(part.transfer.status).toBe("partially_received");
    expect((await getItemDetail(t.db, t.admin, pc1.item.id)).labId).toBe(labB);
    expect((await getItemDetail(t.db, t.admin, pc2.item.id)).labId).toBe(labA);
    const arrived = await listInventory(t.db, t.admin, { labId: labB, q: "Transfer Gloves" });
    expect(arrived.items[0]).toMatchObject({ quantity: 5, stockUnit: "boxes" });
    expect(await owned("Transfer Gloves")).toBe(20);

    // More than was sent cannot be received.
    const over = await failure(
      mutate(t.db, t.admin, "transfer.receive", { id: sent.transfer.id, expectedVersion: part.transfer.version, lines: [{ lineId: lines[2]!.id, quantity: 4 }] }),
    );
    expect(over.code).toBe("OVER_RECEIPT");

    // Closing with a discrepancy: the missing PC and 3 boxes go back to the source's books for follow-up.
    const closed = await mutate<Order>(t.db, t.admin, "transfer.close", { id: sent.transfer.id, expectedVersion: part.transfer.version, note: "One PC and 3 boxes not delivered" });
    expect(closed.transfer.status).toBe("closed_unresolved");
    expect(closed.transfer.discrepancy).toBe(true);
    // Nothing is put back as available: the 3 boxes and the PC are held as unresolved.
    expect((await getItemDetail(t.db, t.admin, gloves.item.id)).quantity).toBe(12);
    const held = await listInventory(t.db, t.admin, { labId: labA, q: pc2.item.tag });
    expect(held.items[0]).toMatchObject({ inTransit: true, labId: labA });
    expect(await owned("Transfer Gloves")).toBe(20);

    // Every balance is still the sum of its ledger.
    const drift = await t.owner.query(
      "select count(*) n from items i where i.tracking = 'stock' and i.quantity <> (select coalesce(sum(delta), 0) from stock_movements m where m.item_id = i.id)",
    );
    expect(Number(drift.rows[0].n)).toBe(0);
  });

  test("a second delivery of the same supply adds to the destination's existing record", async () => {
    const paper = await supply("Repeat Paper", 10);
    const send = async () => mutate<Order>(t.db, t.admin, "transfer.dispatch", { fromLabId: labA, toLabId: labB, lines: [{ itemId: paper.item.id, quantity: 2 }] });
    for (let i = 0; i < 2; i++) {
      const order = await send();
      await mutate(t.db, t.admin, "transfer.receive", { id: order.transfer.id, expectedVersion: order.transfer.version, lines: [{ lineId: order.transfer.lines[0]!.id, quantity: 2 }] });
    }
    const there = await listInventory(t.db, t.admin, { labId: labB, q: "Repeat Paper" });
    expect(there.total).toBe(1);
    expect(there.items[0]!.quantity).toBe(4);
  });

  test("cancelling before anything arrives puts everything back", async () => {
    const pc = await asset("Cancel PC");
    const wire = await supply("Cancel Wire", 6);
    const order = await mutate<Order>(t.db, t.admin, "transfer.dispatch", { fromLabId: labA, toLabId: labB, lines: [{ itemId: pc.item.id }, { itemId: wire.item.id, quantity: 6 }] });
    expect((await getItemDetail(t.db, t.admin, wire.item.id)).quantity).toBe(0);
    const cancelled = await mutate<Order>(t.db, t.admin, "transfer.cancel", { id: order.transfer.id, expectedVersion: order.transfer.version, note: "Wrong lab" });
    expect(cancelled.transfer.status).toBe("cancelled");
    expect((await getItemDetail(t.db, t.admin, wire.item.id)).quantity).toBe(6);
    expect((await listInventory(t.db, t.admin, { labId: labA, q: pc.item.tag })).items[0]!.inTransit).toBe(false);
    expect((await failure(mutate(t.db, t.admin, "transfer.receive", { id: order.transfer.id, expectedVersion: cancelled.transfer.version, lines: [{ lineId: order.transfer.lines[0]!.id, quantity: 1 }] }))).code).toBe("TRANSFER_CLOSED");
  });
});

describe("transfer rules", () => {
  test("cannot send more stock than there is, the same item twice, to the same lab, or an empty list", async () => {
    const tape = await supply("Rule Tape", 3);
    const send = (body: Record<string, unknown>) => failure(mutate(t.db, t.admin, "transfer.dispatch", { fromLabId: labA, toLabId: labB, ...body }));
    expect((await send({ lines: [{ itemId: tape.item.id, quantity: 4 }] })).code).toBe("INSUFFICIENT_STOCK");
    expect((await send({ lines: [{ itemId: tape.item.id, quantity: 1 }, { itemId: tape.item.id, quantity: 1 }] })).status).toBe(400);
    expect((await send({ toLabId: labA, lines: [{ itemId: tape.item.id, quantity: 1 }] })).status).toBe(400);
    expect((await send({ lines: [] })).status).toBe(400);
    const elsewhere = await asset("Wrong Lab PC", labB);
    expect((await send({ lines: [{ itemId: elsewhere.item.id }] })).status).toBe(400);
    expect((await getItemDetail(t.db, t.admin, tape.item.id)).quantity).toBe(3);
  });

  test("the sender needs the source lab, the receiver the destination; others see nothing", async () => {
    const pc = await asset("Scoped PC");
    const sender = await addUser(t, "technician", "Sender Sam", [labA]);
    const receiver = await addUser(t, "technician", "Receiver Rina", [labB]);
    const other = await addUser(t, "technician", "Other Omar", [(await addLab(t, "Elsewhere")).lab.id]);
    expect((await failure(mutate(t.db, receiver, "transfer.dispatch", { fromLabId: labA, toLabId: labB, lines: [{ itemId: pc.item.id }] }))).status).toBe(403);
    const order = await mutate<Order>(t.db, sender, "transfer.dispatch", { fromLabId: labA, toLabId: labB, lines: [{ itemId: pc.item.id }] });
    const receipt = { id: order.transfer.id, expectedVersion: order.transfer.version, lines: [{ lineId: order.transfer.lines[0]!.id, quantity: 1 }] };
    expect((await failure(mutate(t.db, sender, "transfer.receive", receipt))).status).toBe(403);
    expect((await failure(getTransfer(t.db, other, order.transfer.id))).status).toBe(403);
    expect((await listTransfers(t.db, other)).transfers.some((row) => row.id === order.transfer.id)).toBe(false);
    expect((await listTransfers(t.db, receiver)).transfers.some((row) => row.id === order.transfer.id)).toBe(true);
    const done = await mutate<Order>(t.db, receiver, "transfer.receive", receipt);
    expect(done.transfer.status).toBe("received");
    expect(done.transfer.lines[0]!.receivedBy).toBe("Receiver Rina");
  });

  test("two receipts at once cannot both take the same units; a stale receipt is refused", async () => {
    const nuts = await supply("Race Nuts", 5);
    const order = await mutate<Order>(t.db, t.admin, "transfer.dispatch", { fromLabId: labA, toLabId: labB, lines: [{ itemId: nuts.item.id, quantity: 5 }] });
    const receipt = { id: order.transfer.id, expectedVersion: order.transfer.version, lines: [{ lineId: order.transfer.lines[0]!.id, quantity: 4 }] };
    const results = await Promise.allSettled([mutate(t.db, t.admin, "transfer.receive", receipt), mutate(t.db, t.admin, "transfer.receive", receipt)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason.code).toBe("VERSION_CONFLICT");
    expect((await listInventory(t.db, t.admin, { labId: labB, q: "Race Nuts" })).items[0]!.quantity).toBe(4);
  });
});

describe("disposal and retirement", () => {
  test("disposing of stock needs a reason, reduces the balance and is its own kind of movement", async () => {
    const acid = await supply("Expired Flux", 9);
    expect((await failure(mutate(t.db, t.admin, "stock.dispose", { itemId: acid.item.id, quantity: 2 }))).issues[0]?.path).toBe("note");
    const after = await mutate<One>(t.db, t.admin, "stock.dispose", { itemId: acid.item.id, quantity: 2, note: "Expired" });
    expect(after.item.quantity).toBe(7);
    const kinds = await t.owner.query("select kind, delta from stock_movements where item_id = $1 order by created_at desc limit 1", [acid.item.id]);
    expect(kinds.rows[0]).toEqual({ kind: "dispose", delta: -2 });
    expect((await failure(mutate(t.db, t.admin, "stock.dispose", { itemId: acid.item.id, quantity: 8, note: "Too many" }))).code).toBe("INSUFFICIENT_STOCK");
  });

  test("retiring an asset is a recorded lifecycle change, not a deletion, and can be reversed by an administrator", async () => {
    const old = await asset("Old CRT");
    expect((await failure(mutate(t.db, t.admin, "item.retire", { id: old.item.id, lifecycle: "disposed" }))).issues[0]?.path).toBe("reason");
    const retired = await mutate<{ item: { lifecycle: string } }>(t.db, t.admin, "item.retire", { id: old.item.id, lifecycle: "disposed", reason: "Beyond repair, sent for e-waste" });
    expect(retired.item.lifecycle).toBe("disposed");
    expect((await listInventory(t.db, t.admin, { labId: labA, q: old.item.tag })).total).toBe(0);
    const shown = await listInventory(t.db, t.admin, { labId: labA, q: old.item.tag, archived: true });
    expect(shown.items[0]).toMatchObject({ lifecycle: "disposed", archived: false });
    const detail = await getItemDetail(t.db, t.admin, old.item.id);
    expect(detail.history[0]).toMatchObject({ action: "item.retire" });
    expect(detail.retireReason).toBe("Beyond repair, sent for e-waste");
    // its tag is still taken, and it cannot be dispatched
    expect((await failure(mutate(t.db, t.admin, "item.create", { labId: labA, kind: "equipment", name: "New", tracking: "individual", tag: old.item.tag }))).code).toBe("DUPLICATE_TAG");
    expect((await failure(mutate(t.db, t.admin, "transfer.dispatch", { fromLabId: labA, toLabId: labB, lines: [{ itemId: old.item.id }] }))).status).toBe(409);

    const tech = await addUser(t, "technician", "Retire Tech", [labA]);
    expect((await failure(mutate(t.db, tech, "item.retire", { id: old.item.id, lifecycle: "active", reason: "Mistake" }))).status).toBe(403);
    const back = await mutate<{ item: { lifecycle: string } }>(t.db, t.admin, "item.retire", { id: old.item.id, lifecycle: "active", reason: "Retired by mistake" });
    expect(back.item.lifecycle).toBe("active");
  });
});
