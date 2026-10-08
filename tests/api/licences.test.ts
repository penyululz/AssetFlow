import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Actor } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { getLicence, listLicences, revealLicenceKey, seatsOnItem, type Licence, type Seat } from "@/lib/server/licences";
import { addLab, addUser, mutate, openTestDb, type TestDb } from "../helpers/testdb";

type Saved = { licence: Licence; seats: Seat[] };
let t: TestDb;
let labA: string;
let labB: string;
let tech: Actor;
let outsider: Actor;
const opt: Record<string, string> = {};

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected the call to be rejected");
}
const active = () => ({ lifecycle_status: opt["lifecycle_status.active"]! });
const create = (payload: Record<string, unknown>, actor: Actor = tech) => mutate<Saved>(t.db, actor, "licence.create", { labId: labA, seats: 1, facets: active(), ...payload });
const person = (licenceId: string, name: string, requestId?: string) => mutate<Saved>(t.db, tech, "seat.assign", { licenceId, holderKind: "person", holderName: name }, requestId);

beforeAll(async () => {
  t = await openTestDb("lr3_licence");
  labA = (await addLab(t, "Electronics")).lab.id;
  labB = (await addLab(t, "Mechanics")).lab.id;
  tech = await addUser(t, "technician", "Licence Tech", [labA]);
  outsider = await addUser(t, "technician", "Licence Outsider", [labB]);
  for (const row of (await t.owner.query("select seed_key, id from ref_options where seed_key is not null")).rows) opt[row.seed_key] = row.id;
});
afterAll(async () => t.close());

describe("the ten licence facets", () => {
  test("are all seeded, and a licence records one choice per facet and several programme tags", async () => {
    const counts = (await t.owner.query(`
      select field, count(*)::int as n from ref_options where seed_key is not null and field like 'license.%' group by field`)).rows;
    expect(counts).toHaveLength(10);
    const saved = (await create({
      name: "Circuit Studio", publisher: "Altium", seats: 25, startDate: "2026-01-01", expiryDate: "2099-12-31", purchaseReference: "PO-7781", cost: "12500.50", currency: "myr",
      licenceKey: "AAAA-BBBB-CCCC-DDDD", notes: "Teaching licence",
      facets: {
        lifecycle_status: opt["lifecycle_status.active"], entitlement_type: opt["entitlement_type.application_license"], allocation_basis: opt["allocation_basis.device"],
        commercial_model: opt["commercial_model.paid"], term_type: opt["term_type.subscription"], billing_frequency: opt["billing_frequency.annual"],
        program_tags: [opt["program_tags.education_academic"], opt["program_tags.student"]],
      },
    })).licence;
    expect(saved).toMatchObject({ ref: "LIC-00001", seats: 25, seatsUsed: 0, seatsFree: 25, status: "Active", costMinor: 1250050, currency: "MYR", hasKey: true });
    expect(saved.facets.program_tags!.map((tag) => tag.label)).toEqual(["Education / academic", "Student"]);
    expect(saved.facets.term_type![0]!.label).toBe("Subscription");
    // the key is not in the record or the list
    expect(JSON.stringify(saved)).not.toContain("AAAA-BBBB");
    expect(JSON.stringify(await listLicences(t.db, tech, {}))).not.toContain("AAAA-BBBB");
  });

  test("invalid licences are refused", async () => {
    expect((await failure(create({ name: "" }))).issues[0]?.path).toBe("name");
    expect((await failure(create({ name: "X", seats: 0 }))).issues[0]?.path).toBe("seats");
    expect((await failure(create({ name: "X", facets: {} }))).issues[0]?.path).toBe("lifecycle_status");
    expect((await failure(create({ name: "X", facets: { ...active(), term_type: [opt["term_type.perpetual"], opt["term_type.subscription"]] } }))).issues[0]).toMatchObject({ path: "term_type", message: "Choose one." });
    expect((await failure(create({ name: "X", facets: { ...active(), term_type: opt["commercial_model.paid"] } }))).issues[0]?.path).toBe("term_type");
    expect((await failure(create({ name: "X", startDate: "2026-05-01", expiryDate: "2026-04-01" }))).issues[0]?.path).toBe("expiryDate");
    expect((await failure(create({ name: "X", cost: "12.345", currency: "MYR" }))).issues[0]?.path).toBe("cost");
    expect((await failure(create({ name: "X", cost: "12", currency: "ringgit" }))).issues[0]?.path).toBe("currency");
    expect((await failure(create({ name: "X" }, outsider))).status).toBe(403);
  });
});

describe("seats", () => {
  test("scenario B: the last seat goes to exactly one holder", async () => {
    const licence = (await create({ name: "Single seat tool" })).licence;
    const results = await Promise.allSettled([person(licence.id, "Student A"), person(licence.id, "Student B")]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect((results.find((result) => result.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ status: 409, code: "NO_SEATS" });
    expect((await getLicence(t.db, tech, licence.id)).licence).toMatchObject({ seatsUsed: 1, seatsFree: 0 });
  });

  test("seats go to staff, named people and the lab's equipment; a holder has one seat; a retry does not take two", async () => {
    const licence = (await create({ name: "CAD suite", seats: 3 })).licence;
    const pc = (await mutate<{ item: { id: string; tag: string } }>(t.db, t.admin, "item.create", { labId: labA, kind: "equipment", name: "CAD workstation", tracking: "individual" })).item;
    const elsewhere = (await mutate<{ item: { id: string } }>(t.db, t.admin, "item.create", { labId: labB, kind: "equipment", name: "Other lab PC", tracking: "individual" })).item;
    const requestId = randomUUID();
    await mutate(t.db, tech, "seat.assign", { licenceId: licence.id, holderKind: "item", itemId: pc.id, note: "Installed" }, requestId);
    await mutate(t.db, tech, "seat.assign", { licenceId: licence.id, holderKind: "item", itemId: pc.id, note: "Installed" }, requestId);
    expect((await failure(mutate(t.db, tech, "seat.assign", { licenceId: licence.id, holderKind: "item", itemId: pc.id }))).code).toBe("ALREADY_HAS_SEAT");
    expect((await failure(mutate(t.db, tech, "seat.assign", { licenceId: licence.id, holderKind: "item", itemId: elsewhere.id }))).issues[0]?.path).toBe("itemId");
    const withUser = await mutate<Saved>(t.db, tech, "seat.assign", { licenceId: licence.id, holderKind: "user", userId: tech.id });
    expect(withUser.licence).toMatchObject({ seatsUsed: 2, seatsFree: 1 });
    expect(withUser.seats.map((seat) => [seat.holderKind, seat.holder, seat.tag])).toEqual(expect.arrayContaining([["item", "CAD workstation", pc.tag], ["user", "Licence Tech", null]]));
    expect((await seatsOnItem(t.db, tech, pc.id)).map((seat) => seat.licence)).toEqual(["CAD suite"]);
    expect((await listLicences(t.db, tech, { itemId: pc.id })).map((entry) => entry.name)).toEqual(["CAD suite"]);

    // releasing frees the seat and keeps the record of who had it
    const seat = withUser.seats.find((entry) => entry.holderKind === "user")!;
    const released = await mutate<Saved>(t.db, tech, "seat.release", { id: seat.id, note: "Left the department" });
    expect(released.licence.seatsUsed).toBe(1);
    expect(released.seats.find((entry) => entry.id === seat.id)).toMatchObject({ releasedBy: "Licence Tech", releaseNote: "Left the department" });
    expect((await failure(mutate(t.db, tech, "seat.release", { id: seat.id }))).code).toBe("ALREADY_RELEASED");
    await expect(t.owner.query("update licence_seats set holder_name = 'x' where id = $1", [seat.id])).resolves.toBeDefined(); // owner may; the application role may not:
    await expect(t.db.execute(`update licence_seats set holder_name = 'y' where id = '${seat.id}'` as never)).rejects.toThrow();
  });

  test("only an active, unexpired licence gives out seats; seats cannot be cut below those in use; archiving needs them released", async () => {
    const draft = (await create({ name: "Draft licence", facets: { lifecycle_status: opt["lifecycle_status.draft"] } })).licence;
    expect((await failure(person(draft.id, "X"))).code).toBe("NOT_ACTIVE");
    const expired = (await create({ name: "Expired licence", startDate: "2024-01-01", expiryDate: "2025-12-31" })).licence;
    expect(expired.expiresInDays).toBeLessThan(0);
    expect((await failure(person(expired.id, "X"))).code).toBe("EXPIRED");

    const licence = (await create({ name: "Shrinking licence", seats: 3 })).licence;
    await person(licence.id, "One");
    const two = await person(licence.id, "Two");
    const update = (seats: number, from: Licence) => mutate<Saved>(t.db, tech, "licence.update", { id: from.id, expectedVersion: from.version, name: from.name, seats, facets: active() });
    expect((await failure(update(1, two.licence))).code).toBe("SEATS_IN_USE");
    const cut = await update(2, two.licence);
    expect(cut.licence).toMatchObject({ seats: 2, seatsFree: 0 });
    expect((await failure(update(5, two.licence))).code).toBe("VERSION_CONFLICT"); // a stale screen
    expect((await failure(mutate(t.db, tech, "licence.archive", { id: licence.id, expectedVersion: cut.licence.version }))).code).toBe("SEATS_IN_USE");
    for (const seat of cut.seats) await mutate(t.db, tech, "seat.release", { id: seat.id });
    const archived = await mutate<Saved>(t.db, tech, "licence.archive", { id: licence.id, expectedVersion: cut.licence.version });
    expect(archived.licence.archived).toBe(true);
    expect((await failure(person(licence.id, "Z"))).code).toBe("ARCHIVED");
    expect((await listLicences(t.db, tech, {})).some((entry) => entry.id === licence.id)).toBe(false);
    expect((await listLicences(t.db, tech, { archived: true })).some((entry) => entry.id === licence.id)).toBe(true);
  });
});

describe("visibility, the key and finding licences", () => {
  test("a licence is seen only by its lab; the key is read only by those who can change the lab, and every read is logged", async () => {
    const mine = (await listLicences(t.db, tech, { q: "circuit" }))[0]!;
    expect(await listLicences(t.db, outsider, {})).toEqual([]);
    expect((await failure(getLicence(t.db, outsider, mine.id))).status).toBe(404);
    const approver = await addUser(t, "approver", "Licence Approver");
    expect((await getLicence(t.db, approver, mine.id)).licence.hasKey).toBe(true);
    expect((await failure(t.db.transaction((tx) => revealLicenceKey(tx, approver, mine.id)))).status).toBe(403);
    expect(await t.db.transaction((tx) => revealLicenceKey(tx, tech, mine.id))).toEqual({ key: "AAAA-BBBB-CCCC-DDDD" });
    const log = (await t.owner.query("select count(*)::int as n from audit_events where action = 'licence.revealKey' and entity_id = $1", [mine.id])).rows[0].n;
    expect(log).toBe(1);
    // editing without sending a key keeps it; sending an empty one removes it; the key never reaches the audit trail
    const kept = await mutate<Saved>(t.db, tech, "licence.update", { id: mine.id, expectedVersion: mine.version, name: mine.name, seats: mine.seats, facets: active() });
    expect(kept.licence.hasKey).toBe(true);
    const cleared = await mutate<Saved>(t.db, tech, "licence.update", { id: mine.id, expectedVersion: kept.licence.version, name: mine.name, seats: mine.seats, facets: active(), licenceKey: "" });
    expect(cleared.licence.hasKey).toBe(false);
    expect((await t.owner.query("select count(*)::int as n from audit_events where detail::text like '%AAAA-BBBB%'")).rows[0].n).toBe(0);
    expect((await t.owner.query("select count(*)::int as n from mutation_requests where result::text like '%AAAA-BBBB%'")).rows[0].n).toBe(0);
  });

  test("licences can be found by status and by how soon they expire, and the list pages by name", async () => {
    await create({ name: "Soon to expire", expiryDate: new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10) });
    expect((await listLicences(t.db, tech, { expiringWithinDays: 30 })).map((entry) => entry.name).sort()).toEqual(["Expired licence", "Soon to expire"]);
    expect((await listLicences(t.db, tech, { statusIds: [opt["lifecycle_status.draft"]!] })).map((entry) => entry.name)).toEqual(["Draft licence"]);
    const all = (await listLicences(t.db, tech, {})).map((entry) => entry.name);
    const paged: string[] = [];
    let after: string | undefined;
    for (let page = 0; page < 20; page++) {
      const rows = await listLicences(t.db, tech, { after, limit: 2 });
      if (rows.length === 0) break;
      paged.push(...rows.map((entry) => entry.name));
      after = rows.at(-1)!.cursor;
    }
    expect(paged).toEqual(all);
    expect(all).toEqual([...all].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())));
  });
});
