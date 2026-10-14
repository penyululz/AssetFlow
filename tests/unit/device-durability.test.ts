import { describe, expect, test, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DeviceSync, emptyState, fileDeviceStore, LeaseExpired, type DeviceState, type DeviceStore, type SyncTransport } from "@/lib/sync/device";

function fixture(seed: DeviceState = emptyState()) {
  let disk = structuredClone(seed);
  const store: DeviceStore = { load: async () => structuredClone(disk), save: vi.fn(async (state) => { disk = structuredClone(state); }) };
  const transport: SyncTransport = {
    lease: async () => new Date(Date.now() + 86_400_000).toISOString(),
    bootstrap: async () => ({ protocol: 1, generation: "generation", changeCursor: 0, options: null, tickets: [], next: null }),
    pull: async () => ({ protocol: 1, generation: "generation", reset: false, cursor: 0, tickets: [], removed: [], more: false }),
    push: vi.fn(async ({ operations }: Parameters<SyncTransport["push"]>[0]) => { await new Promise((resolve) => setImmediate(resolve)); return { acks: operations.map(({ requestId }) => ({ requestId, status: "applied" as const, result: {} })), resolved: {} }; }),
  };
  return { store, transport, disk: () => structuredClone(disk) };
}
const input = { subject: "Offline entry", description: "Keep my words", categoryId: "category" };

describe("durable offline changes", () => {
  test("an unreadable cache is reported instead of opened as an empty outbox", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "af-cache-audit-"));
    try {
      const store = fileDeviceStore(dir);
      expect(await store.load()).toBeNull();
      mkdirSync(path.join(dir, "team-cache.json"));
      await expect(store.load()).rejects.toMatchObject({ code: "EISDIR" });
    } finally {
      if (path.dirname(dir) !== path.resolve(os.tmpdir()) || !path.basename(dir).startsWith("af-cache-audit-")) throw new Error("Unsafe test folder.");
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a failed save is not remembered as queued; retrying must really save it", async () => {
    const f = fixture();
    const device = await DeviceSync.open(f.store, f.transport);
    await device.sync();
    vi.mocked(f.store.save).mockRejectedValueOnce(new Error("disk full"));
    await expect(device.createTicket(input, new Date(), "same-request")).rejects.toThrow("disk full");
    expect(device.pending()).toHaveLength(0);
    expect(f.disk().outbox).toHaveLength(0);
    await device.createTicket(input, new Date(), "same-request");
    expect(f.disk().outbox).toHaveLength(1);
    expect((await DeviceSync.open(f.store, f.transport)).pending()).toHaveLength(1);
  });

  test("a review retry after lease expiry keeps the refused entry, including after another save", async () => {
    const state = emptyState();
    state.leaseUntil = "2000-01-01T00:00:00Z";
    state.review.push({ change: { requestId: "refused", action: "ticket.create", payload: input, summary: "Original entry", queuedAt: "2000-01-01T00:00:00Z" }, status: "rejected", code: "VALIDATION", message: "Correct it", issues: [], at: "2000-01-01T00:00:00Z" });
    const f = fixture(state);
    const device = await DeviceSync.open(f.store, f.transport);
    await expect(device.retryReviewed(0, input)).rejects.toBeInstanceOf(LeaseExpired);
    expect(device.reviewList()).toHaveLength(1);
    await device.discardReviewed(20);
    expect((await DeviceSync.open(f.store, f.transport)).reviewList()).toHaveLength(1);
    await device.discardReviewed(-1);
    expect(device.reviewList()).toHaveLength(1);
  });

  test("a review retry that cannot be saved keeps the original review and no pending duplicate", async () => {
    const state = emptyState();
    state.leaseUntil = new Date(Date.now() + 86_400_000).toISOString();
    state.review.push({ change: { requestId: "refused", action: "ticket.create", payload: input, summary: "Original entry", queuedAt: new Date().toISOString() }, status: "rejected", code: "VALIDATION", message: "Correct it", issues: [], at: new Date().toISOString() });
    const f = fixture(state);
    const device = await DeviceSync.open(f.store, f.transport);
    vi.mocked(f.store.save).mockRejectedValueOnce(new Error("disk full"));
    await expect(device.retryReviewed(0, { ...input, subject: "Corrected" })).rejects.toThrow("disk full");
    expect(device.reviewList()).toHaveLength(1);
    expect(device.pending()).toHaveLength(0);
    expect(f.disk().review).toHaveLength(1);
  });

  test("overlapping sync requests cannot shift a later unsent entry out of the outbox", async () => {
    const f = fixture();
    const device = await DeviceSync.open(f.store, f.transport);
    await device.sync();
    for (let i = 0; i < 51; i++) await device.createTicket({ ...input, subject: `Entry ${i}` });
    await Promise.all([device.sync(), device.sync()]);
    const sent = vi.mocked(f.transport.push).mock.calls.flatMap(([body]) => body.operations.map((op) => op.requestId));
    expect(new Set(sent).size).toBe(51);
    expect(device.pending()).toHaveLength(0);
    expect(f.disk().outbox).toHaveLength(0);
  });

  test("an access reset removes the old cache even if copying its replacement is interrupted", async () => {
    const state = emptyState();
    state.generation = "old-access";
    state.options = { categories: [], priorities: [], assignees: [{ id: "private-staff", name: "Restricted staff name", role: "technician" }], sites: [], support: true };
    const f = fixture(state);
    const device = await DeviceSync.open(f.store, f.transport);
    await device.sync();
    expect(JSON.stringify(f.disk())).toContain("Restricted staff name");
    f.transport.pull = async () => ({ protocol: 1, generation: "new-access", reset: true, cursor: 0, tickets: [], removed: [], more: false });
    f.transport.bootstrap = async () => { throw new Error("connection lost"); };
    expect(await device.sync()).toMatchObject({ reachable: false, restarted: true });
    expect(f.disk()).toMatchObject({ generation: null, tickets: {}, options: null });
    expect(device.status().copied).toBe(false);
  });
});
