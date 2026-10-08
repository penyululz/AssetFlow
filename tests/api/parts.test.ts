import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { getParts } from "@/lib/server/actions/parts";
import type { Actor } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type One = { item: { id: string; version: number; tag: string } };
let t: TestDb;
let labA: string;
let labB: string;
let tech: Actor;

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected the call to be rejected");
}
const make = (labId: string, name: string, extra: Record<string, unknown> = {}) => mutate<One>(t.db, t.admin, "item.create", { labId, kind: "equipment", name, tracking: "individual", ...extra });
const version = async (id: string) => (await t.owner.query("select version from items where id = $1", [id])).rows[0].version as number;
const attach = async (id: string, parentId: string, actor: Actor = tech) => mutate(t.db, actor, "item.attach", { id, expectedVersion: await version(id), parentId });
const labOf = async (id: string) => (await t.owner.query("select lab_id from items where id = $1", [id])).rows[0].lab_id as string;

beforeAll(async () => {
  t = await openTestDb("lr3_parts");
  labA = (await addLab(t, "Electronics")).lab.id;
  labB = (await addLab(t, "Mechanics")).lab.id;
  tech = await addUser(t, "technician", "Parts Tech", [labA]);
});
afterAll(async () => t.close());

describe("items fitted in other items", () => {
  test("a part is recorded in its parent, cannot form a loop, and must be in the same lab", async () => {
    const pc = await make(labA, "Workstation");
    const ram = await make(labA, "Memory module");
    const gpu = await make(labA, "Graphics card");
    const far = await make(labB, "Far away PC");
    const group = await make(labA, "Chair", { tracking: "group", quantity: 4 });
    await attach(ram.item.id, pc.item.id);
    await attach(gpu.item.id, pc.item.id);
    const view = await getParts(t.db, tech, pc.item.id);
    expect(view.parts.map((part) => part.name)).toEqual(["Workstation", "Memory module", "Graphics card"].filter((name) => name !== "Workstation"));
    expect((await getParts(t.db, tech, ram.item.id)).parent).toMatchObject({ id: pc.item.id });

    expect((await failure(attach(pc.item.id, pc.item.id))).issues[0]?.path).toBe("parentId"); // in itself
    expect((await failure(attach(pc.item.id, ram.item.id))).issues[0]?.message).toContain("go round in a circle");
    expect((await failure(attach(ram.item.id, gpu.item.id))).code).toBe("ATTACHED"); // already fitted somewhere
    const spare = await make(labA, "Spare fan");
    expect((await failure(attach(spare.item.id, far.item.id))).issues[0]?.path).toBe("parentId"); // another lab
    expect((await failure(attach(spare.item.id, group.item.id))).issues[0]?.path).toBe("parentId"); // a group is not one thing
    expect((await failure(mutate(t.db, tech, "item.attach", { id: spare.item.id, expectedVersion: 99, parentId: pc.item.id }))).code).toBe("VERSION_CONFLICT");
  });

  test("a part goes where its parent goes, and cannot be moved, sent, handed out, retired or archived on its own", async () => {
    const camera = await make(labA, "Camera body");
    const lens = await make(labA, "Zoom lens");
    const filter = await make(labA, "Lens filter");
    await attach(lens.item.id, camera.item.id);
    await attach(filter.item.id, lens.item.id); // a part of a part

    const refused = async (action: string, payload: Record<string, unknown>) => (await failure(mutate(t.db, t.admin, action, payload))).code;
    expect(await refused("item.transfer", { id: lens.item.id, expectedVersion: await version(lens.item.id), toLabId: labB })).toBe("ATTACHED");
    expect(await refused("transfer.dispatch", { fromLabId: labA, toLabId: labB, lines: [{ itemId: lens.item.id }] })).toBe("ATTACHED");
    expect(await refused("checkout.create", { itemId: lens.item.id, recipientKind: "person", recipientName: "Student" })).toBe("ATTACHED");
    expect(await refused("item.retire", { id: lens.item.id, expectedVersion: await version(lens.item.id), lifecycle: "retired", reason: "Old" })).toBe("ATTACHED");
    expect(await refused("item.archive", { id: lens.item.id })).toBe("ATTACHED");
    // the parent cannot be retired or archived with things still fitted in it
    expect(await refused("item.retire", { id: camera.item.id, expectedVersion: await version(camera.item.id), lifecycle: "retired", reason: "Old" })).toBe("HAS_PARTS");
    expect(await refused("item.archive", { id: camera.item.id })).toBe("HAS_PARTS");

    // moving the parent moves the part, and the part's part, and their history says so
    await mutate(t.db, t.admin, "item.transfer", { id: camera.item.id, expectedVersion: await version(camera.item.id), toLabId: labB });
    expect([await labOf(camera.item.id), await labOf(lens.item.id), await labOf(filter.item.id)]).toEqual([labB, labB, labB]);
    const history = (await t.owner.query("select lab_id from item_state_history where item_id = $1 order by valid_from", [filter.item.id])).rows.map((row) => row.lab_id);
    expect(history).toEqual([labA, labB]);

    // by transfer order too: the parts arrive with the parent
    const sent = await mutate<{ transfer: { id: string; version: number; lines: { id: string }[] } }>(t.db, t.admin, "transfer.dispatch", { fromLabId: labB, toLabId: labA, lines: [{ itemId: camera.item.id }] });
    expect(await labOf(lens.item.id)).toBe(labB); // still at the sender while in transit
    await mutate(t.db, t.admin, "transfer.receive", { id: sent.transfer.id, expectedVersion: sent.transfer.version, lines: [{ lineId: sent.transfer.lines[0]!.id, quantity: 1 }] });
    expect([await labOf(camera.item.id), await labOf(lens.item.id), await labOf(filter.item.id)]).toEqual([labA, labA, labA]);
  });

  test("taking a part out leaves it in the lab on its own, free to be used elsewhere", async () => {
    const scope = await make(labA, "Oscilloscope");
    const probe = await make(labA, "Probe set");
    await attach(probe.item.id, scope.item.id);
    const outsider = await addUser(t, "technician", "Parts Outsider", [labB]);
    expect((await failure(mutate(t.db, outsider, "item.detach", { id: probe.item.id, expectedVersion: await version(probe.item.id) }))).status).toBe(403);
    await mutate(t.db, tech, "item.detach", { id: probe.item.id, expectedVersion: await version(probe.item.id), note: "Borrowed for the other bench" });
    expect((await getParts(t.db, tech, scope.item.id)).parts).toEqual([]);
    expect((await failure(mutate(t.db, tech, "item.detach", { id: probe.item.id, expectedVersion: await version(probe.item.id) }))).code).toBe("NOT_ATTACHED");
    // now it can be handed out, and while it is out it cannot be fitted
    const out = await mutate<{ checkout: { id: string; version: number } }>(t.db, tech, "checkout.create", { itemId: probe.item.id, recipientKind: "person", recipientName: "Student" });
    expect((await failure(attach(probe.item.id, scope.item.id))).code).toBe("CHECKED_OUT");
    await mutate(t.db, tech, "checkout.return", { id: out.checkout.id, expectedVersion: out.checkout.version });
    await attach(probe.item.id, scope.item.id);
    const trail = (await t.owner.query("select action from audit_events where entity_id = $1 and action in ('item.attach', 'item.detach') order by id", [probe.item.id])).rows.map((row) => row.action);
    expect(trail).toEqual(["item.attach", "item.detach", "item.attach"]);
  });
});
