import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Db } from "@/lib/server/db";
import { currentActor, readJson, route } from "@/lib/server/http";
import { LOCAL_WORKSPACE_ID } from "@/lib/server/local-workspace";

const incoming = vi.hoisted(() => ({ host: "127.0.0.1:3100", cookie: undefined as string | undefined }));
const cookies = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: incoming.host }),
  cookies: async () => { cookies(); return { get: () => (incoming.cookie ? { name: "lr3_session", value: incoming.cookie } : undefined) }; },
}));

/** A standalone database that already holds the local workspace: every read answers with its row (and its mode). */
const workspaceDb = () => {
  const execute = vi.fn(async (query: unknown) =>
    JSON.stringify(query).includes("workspace_mode") ? { rows: [{ mode: "standalone" }] } : { rows: [{ id: LOCAL_WORKSPACE_ID, name: "Local workspace" }] },
  );
  return { db: { execute, transaction: vi.fn() } as unknown as Db, execute };
};
/** A database that must never be reached. */
const untouchableDb = () => {
  const execute = vi.fn(async () => { throw new Error("the database was read"); });
  return { db: { execute, transaction: execute } as unknown as Db, execute };
};
const shared = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/server/db", async (importOriginal) => ({ ...(await importOriginal<object>()), getDb: () => shared.db }));

beforeEach(() => {
  incoming.host = "127.0.0.1:3100";
  incoming.cookie = undefined;
  cookies.mockClear();
  shared.db = workspaceDb().db;
});

describe("the local workspace's request boundary", () => {
  test("a foreign host is refused before the database is read", async () => {
    incoming.host = "evil.test:3000";
    const { db, execute } = untouchableDb();
    await expect(currentActor(db)).rejects.toMatchObject({ status: 403, code: "BAD_HOST" });
    expect(execute).not.toHaveBeenCalled();
  });

  test.each(["localhost:3100", "127.0.0.1:3100", "[::1]:3100"])("localhost, 127.0.0.1 and [::1] with a port are served as the local workspace: %s", async (host) => {
    incoming.host = host;
    const { db } = workspaceDb();
    expect(await currentActor(db)).toEqual({ id: LOCAL_WORKSPACE_ID, name: "Local workspace" });
  });

  test("a leftover lr3_session cookie is ignored", async () => {
    incoming.cookie = "a-session-from-an-older-version";
    const { db } = workspaceDb();
    expect(await currentActor(db)).toEqual({ id: LOCAL_WORKSPACE_ID, name: "Local workspace" });
    expect(cookies).not.toHaveBeenCalled();
  });

  test.each(["attacker.example:3100", "127.0.0.1.attacker.example:3100", "localhost.attacker.example", "user@127.0.0.1:3100", ""])(
    "refuses a foreign Host on reads and writes: %s", async (host) => {
      incoming.host = host;
      const { db, execute } = untouchableDb();
      shared.db = db;
      for (const method of ["GET", "POST"]) {
        const run = vi.fn(async () => ({ ok: true }));
        const response = await route(new Request("http://127.0.0.1:3100/api/mutate", { method, headers: { origin: `http://${host}` } }), "unmapped", run);
        expect(response.status).toBe(403);
        expect((await response.json()).code).toBe("BAD_HOST");
        expect(run).not.toHaveBeenCalled();
      }
      expect(execute).not.toHaveBeenCalled();
    },
  );

  test.each(["127.0.0.1:3100", "localhost:3100", "[::1]:3100"])("allows loopback requests, acting as the local workspace: %s", async (host) => {
    incoming.host = host;
    const response = await route(new Request(`http://${host}/api/mutate`, { method: "POST", headers: { origin: `http://${host}` } }), "unmapped", async ({ actor }) => ({ id: actor.id }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: LOCAL_WORKSPACE_ID });
  });

  test("GET /api/ready answers { ready: true } once the local workspace is open, and nothing to a foreign host", async () => {
    const { GET } = await import("@/app/api/ready/route");
    const { db, execute } = workspaceDb();
    shared.db = db;
    const response = await GET(new Request("http://127.0.0.1:3100/api/ready"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ready: true });
    expect(execute).toHaveBeenCalled(); // it really asked the database

    incoming.host = "evil.test:3000";
    const refused = untouchableDb();
    shared.db = refused.db;
    const foreign = await GET(new Request("http://127.0.0.1:3100/api/ready"));
    expect(foreign.status).toBe(403);
    expect(refused.execute).not.toHaveBeenCalled();
  });

  test("refuses a write sent by another website's page", async () => {
    const response = await route(new Request("http://127.0.0.1:3100/api/mutate", { method: "POST", headers: { origin: "https://another-site.example" } }), "unmapped", async () => ({ ok: true }));
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("BAD_ORIGIN");
  });

  test("refuses cross-site browser writes even when Origin is absent", async () => {
    const response = await route(new Request("http://127.0.0.1:3100/api/mutate", { method: "POST", headers: { "sec-fetch-site": "cross-site" } }), "unmapped", async () => ({ ok: true }));
    expect(response.status).toBe(403);
  });
});

describe("JSON request limits", () => {
  test("keeps valid object parsing and malformed-input validation behavior", async () => {
    for (const [body, expected] of [["{\"name\":\"item\"}", { name: "item" }], ["[]", {}], ["broken", {}], ["null", {}]] as const) {
      expect(await readJson(new Request("http://localhost", { method: "POST", body }))).toEqual(expected);
    }
  });

  test("refuses an oversized declared body without reading it", async () => {
    const request = new Request("http://localhost", { method: "POST", headers: { "content-length": String(3 * 1024 * 1024) }, body: "{}" });
    await expect(readJson(request)).rejects.toMatchObject({ status: 413, code: "TOO_LARGE" });
    expect(request.bodyUsed).toBe(false);
  });

  test("bounds a streamed body even when its declared size is missing or false", async () => {
    for (const headers of [{}, { "content-length": "2" }]) {
      const cancel = vi.fn();
      let chunks = 0;
      const body = new ReadableStream<Uint8Array>({ pull(controller) { if (chunks++ < 8) controller.enqueue(new Uint8Array(512 * 1024)); else controller.close(); }, cancel });
      const request = new Request("http://localhost", { method: "POST", headers, body, duplex: "half" } as RequestInit);
      await expect(readJson(request)).rejects.toMatchObject({ status: 413, code: "TOO_LARGE" });
      expect(cancel).toHaveBeenCalledOnce();
    }
  });
});
