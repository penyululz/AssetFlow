import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AppError } from "@/lib/server/errors";
import { listInventory } from "@/lib/server/inventory";
import { lookupMutation } from "@/lib/server/mutations";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type Created = { item: { id: string; tag: string; name: string; labId: string; quantity: number; version: number } };

let t: TestDb;
let lab1: string;
let lab2: string;

beforeAll(async () => {
  t = await openTestDb();
  lab1 = (await addLab(t, "Electronics")).lab.id;
  lab2 = (await addLab(t, "Networking")).lab.id;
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

const count = async (sql: string, params: unknown[] = []) =>
  Number((await t.owner.query(sql, params)).rows[0].n);

describe("item.create", () => {
  test("saves an individual asset with only a name and generates its tag", async () => {
    const { item } = await mutate<Created>(t.db, t.admin, "item.create", {
      labId: lab1,
      kind: "equipment",
      name: "Projector",
      tracking: "individual",
    });
    expect(item.tag).toBe("L1-E-001");
    expect(item.quantity).toBe(1);

    const list = await listInventory(t.db, t.admin, { labId: lab1 });
    expect(list.items.map((row) => row.tag)).toContain("L1-E-001");
    expect(list.items.find((row) => row.tag === "L1-E-001")?.name).toBe("Projector");
  });

  test("numbers tags per lab and kind", async () => {
    const tool = await mutate<Created>(t.db, t.admin, "item.create", { labId: lab1, kind: "tool", name: "Multimeter", tracking: "individual" });
    const supply = await mutate<Created>(t.db, t.admin, "item.create", { labId: lab1, kind: "supply", name: "Gloves", quantity: 0, stockUnit: "boxes" });
    const other = await mutate<Created>(t.db, t.admin, "item.create", { labId: lab2, kind: "equipment", name: "Switch", tracking: "individual" });
    expect(tool.item.tag).toBe("L1-T-001");
    expect(supply.item.tag).toBe("L1-S-001");
    expect(other.item.tag).toBe("L2-E-001");
  });

  test("R4: a retry with the same request ID returns the original item and creates nothing new", async () => {
    const requestId = randomUUID();
    const payload = { labId: lab2, kind: "equipment", name: "Router", tracking: "individual" };
    const first = await mutate<Created>(t.db, t.admin, "item.create", payload, requestId);
    const second = await mutate<Created>(t.db, t.admin, "item.create", payload, requestId);
    expect(second.item.id).toBe(first.item.id);
    expect(second.item.tag).toBe(first.item.tag);
    expect(await count("select count(*) n from items i join item_names n on n.id = i.name_id where n.normalized = 'router'")).toBe(1);
  });

  test("R4: two simultaneous sends of one request create exactly one item", async () => {
    const requestId = randomUUID();
    const payload = { labId: lab2, kind: "tool", name: "Crimper", tracking: "individual" };
    const results = await Promise.all([
      mutate<Created>(t.db, t.admin, "item.create", payload, requestId),
      mutate<Created>(t.db, t.admin, "item.create", payload, requestId),
      mutate<Created>(t.db, t.admin, "item.create", payload, requestId),
    ]);
    expect(new Set(results.map((r) => r.item.id)).size).toBe(1);
    expect(await count("select count(*) n from items i join item_names n on n.id = i.name_id where n.normalized = 'crimper'")).toBe(1);
  });

  test("rejects a reused request ID whose payload changed", async () => {
    const requestId = randomUUID();
    await mutate(t.db, t.admin, "item.create", { labId: lab1, kind: "tool", name: "Pliers", tracking: "individual" }, requestId);
    const error = await failure(
      mutate(t.db, t.admin, "item.create", { labId: lab1, kind: "tool", name: "Pliers XL", tracking: "individual" }, requestId),
    );
    expect(error.status).toBe(409);
    expect(error.code).toBe("MUTATION_CHANGED");
    expect(error.message).toBe("This save changed after it was sent. Start again.");
  });

  test("lookupMutation resolves an uncertain save by request ID, and only for its sender", async () => {
    const requestId = randomUUID();
    const created = await mutate<Created>(t.db, t.admin, "item.create", { labId: lab1, kind: "tool", name: "Tweezers", tracking: "individual" }, requestId);
    const found = await lookupMutation(t.db, t.admin, requestId);
    expect((found?.result as Created).item.tag).toBe(created.item.tag);
    expect(await lookupMutation(t.db, t.admin, randomUUID())).toBeNull();
    const approver = await addUser(t, "approver", "Lookup Approver");
    expect(await lookupMutation(t.db, approver, requestId)).toBeNull();
  });

  test("20 concurrent creates get 20 distinct sequential tags", async () => {
    const lab = (await addLab(t, "Concurrency Lab")).lab;
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        mutate<Created>(t.db, t.admin, "item.create", { labId: lab.id, kind: "equipment", name: "Desktop PC", tracking: "individual" }),
      ),
    );
    const tags = results.map((r) => r.item.tag).sort();
    expect(new Set(tags).size).toBe(20);
    expect(tags[0]).toBe(`${lab.code}-E-001`);
    expect(tags[19]).toBe(`${lab.code}-E-020`);
  });
});

describe("tags", () => {
  test("accepts a manual tag and rejects the same tag in another case", async () => {
    const made = await mutate<Created>(t.db, t.admin, "item.create", { labId: lab1, kind: "equipment", name: "Printer", tracking: "individual", tag: "PRN-9" });
    expect(made.item.tag).toBe("PRN-9");
    const error = await failure(
      mutate(t.db, t.admin, "item.create", { labId: lab2, kind: "equipment", name: "Printer", tracking: "individual", tag: " prn-9 " }),
    );
    expect(error.status).toBe(409);
    expect(error.code).toBe("DUPLICATE_TAG");
    expect(error.issues[0]?.path).toBe("tag");
  });

  test("automatic numbering skips a number that someone already typed by hand", async () => {
    const lab = (await addLab(t, "Skip Lab")).lab;
    await mutate(t.db, t.admin, "item.create", { labId: lab.id, kind: "equipment", name: "Scanner", tracking: "individual", tag: `${lab.code}-e-001` });
    const auto = await mutate<Created>(t.db, t.admin, "item.create", { labId: lab.id, kind: "equipment", name: "Scanner", tracking: "individual" });
    expect(auto.item.tag).toBe(`${lab.code}-E-002`);
  });
});

describe("shared names", () => {
  test("reuses a name regardless of case and spacing", async () => {
    await mutate(t.db, t.admin, "item.create", { labId: lab1, kind: "equipment", name: "Document Camera", tracking: "individual" });
    await mutate(t.db, t.admin, "item.create", { labId: lab2, kind: "equipment", name: "  document   CAMERA ", tracking: "individual" });
    expect(await count("select count(*) n from item_names where normalized = 'document camera'")).toBe(1);
  });

  test("a failed save leaves no orphan name behind", async () => {
    await mutate(t.db, t.admin, "item.create", { labId: lab1, kind: "equipment", name: "Oscilloscope", tracking: "individual", tag: "OSC-1" });
    await failure(
      mutate(t.db, t.admin, "item.create", { labId: lab1, kind: "equipment", name: "Brand New Never Saved Name", tracking: "individual", tag: "osc-1" }),
    );
    expect(await count("select count(*) n from item_names where normalized = 'brand new never saved name'")).toBe(0);
  });

  test("an archived name cannot be used until an administrator restores it", async () => {
    await mutate(t.db, t.admin, "item.create", { labId: lab1, kind: "tool", name: "Retired Thing", tracking: "individual" });
    await t.owner.query("update item_names set archived_at = now() where normalized = 'retired thing'");
    const error = await failure(
      mutate(t.db, t.admin, "item.create", { labId: lab1, kind: "tool", name: "retired  thing", tracking: "individual" }),
    );
    expect(error.status).toBe(409);
    expect(error.code).toBe("NAME_ARCHIVED");
    expect(error.issues[0]?.path).toBe("name");
  });
});

describe("validation", () => {
  test("a supply needs a stock unit and accepts an opening quantity of zero", async () => {
    const error = await failure(mutate(t.db, t.admin, "item.create", { labId: lab1, kind: "supply", name: "Paper", quantity: 0 }));
    expect(error.status).toBe(400);
    expect(error.code).toBe("VALIDATION");
    expect(error.issues.map((issue) => issue.path)).toContain("stockUnit");
  });

  test("a grouped quantity must be at least 1", async () => {
    const error = await failure(mutate(t.db, t.admin, "item.create", { labId: lab1, kind: "tool", name: "Screwdriver", tracking: "group", quantity: 0 }));
    expect(error.status).toBe(400);
    expect(error.issues.map((issue) => issue.path)).toContain("quantity");
  });

  test("the IP address must be IPv4 or IPv6", async () => {
    const error = await failure(
      mutate(t.db, t.admin, "item.create", { labId: lab1, kind: "equipment", name: "Desktop PC", tracking: "individual", ipAddress: "10.0.0.999" }),
    );
    expect(error.status).toBe(400);
    expect(error.issues).toEqual([{ path: "ipAddress", message: "IP address must be IPv4 or IPv6." }]);
    const ok = await mutate<Created>(t.db, t.admin, "item.create", {
      labId: lab1, kind: "equipment", name: "Desktop PC", tracking: "individual", ipAddress: "fe80::1", anydeskId: "123 456 789",
    });
    expect(ok.item.tag).toMatch(/^L1-E-\d{3}$/);
  });

  test("the name is required", async () => {
    const error = await failure(mutate(t.db, t.admin, "item.create", { labId: lab1, kind: "equipment", name: "   ", tracking: "individual" }));
    expect(error.status).toBe(400);
    expect(error.issues[0]).toEqual({ path: "name", message: "Enter the item name." });
  });

  test("an unknown action is rejected", async () => {
    const error = await failure(mutate(t.db, t.admin, "item.explode", {}));
    expect(error.status).toBe(400);
  });
});

describe("permissions", () => {
  test("a technician saves in an assigned lab, including a brand-new name", async () => {
    const tech = await addUser(t, "technician", "Tariq Tech", [lab1]);
    const made = await mutate<Created>(t.db, tech, "item.create", { labId: lab1, kind: "tool", name: "Soldering Iron", tracking: "individual" });
    expect(made.item.tag).toMatch(/^L1-T-/);
    const list = await listInventory(t.db, tech, {});
    expect(list.items.every((row) => row.labId === lab1)).toBe(true);
  });

  test("a technician cannot save into, or read, a lab that is not assigned", async () => {
    const tech = await addUser(t, "technician", "Nadia Tech", [lab1]);
    const error = await failure(mutate(t.db, tech, "item.create", { labId: lab2, kind: "tool", name: "Soldering Iron", tracking: "individual" }));
    expect(error.status).toBe(403);
    expect(error.code).toBe("NOT_ASSIGNED");
    const read = await failure(listInventory(t.db, tech, { labId: lab2 }));
    expect(read.status).toBe(403);
  });

  test("R7: a technician with no labs is refused with the administrators named", async () => {
    const tech = await addUser(t, "technician", "Unassigned Una");
    const error = await failure(mutate(t.db, tech, "item.create", { labId: lab1, kind: "tool", name: "Hammer", tracking: "individual" }));
    expect(error.status).toBe(403);
    expect(error.message).toContain("Aisyah Admin");
  });

  test("an approver reads every lab but cannot add items", async () => {
    const approver = await addUser(t, "approver", "Aaron Approver");
    const error = await failure(mutate(t.db, approver, "item.create", { labId: lab1, kind: "tool", name: "Hammer", tracking: "individual" }));
    expect(error.status).toBe(403);
    expect(error.code).toBe("FORBIDDEN");
    const list = await listInventory(t.db, approver, {});
    expect(new Set(list.items.map((row) => row.labId)).size).toBeGreaterThan(1);
  });

  test("only an administrator creates labs", async () => {
    const tech = await addUser(t, "technician", "Lab Maker", [lab1]);
    const error = await failure(mutate(t.db, tech, "lab.create", { name: "My Own Lab" }));
    expect(error.status).toBe(403);
  });
});

describe("audit", () => {
  test("each created item writes one audit event in the same transaction", async () => {
    const made = await mutate<Created>(t.db, t.admin, "item.create", { labId: lab1, kind: "tool", name: "Audited Tool", tracking: "individual" });
    expect(await count("select count(*) n from audit_events where entity = 'item' and entity_id = $1 and action = 'item.create'", [made.item.id])).toBe(1);
  });
});
