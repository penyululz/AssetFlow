import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { currentActor, publicRoute, readJson } from "@/lib/server/http";

const incoming = vi.hoisted(() => ({ host: "127.0.0.1:3100" }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: incoming.host }), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/server/db", () => ({ getDb: () => ({}) }));

beforeEach(() => { vi.stubEnv("AM_MODE", "local"); vi.stubEnv("AM_REQUIRE_LOGIN", "0"); incoming.host = "127.0.0.1:3100"; });
afterEach(() => vi.unstubAllEnvs());

describe("the local workspace's request boundary", () => {
  test.each(["attacker.example:3100", "127.0.0.1.attacker.example:3100", "localhost.attacker.example", "user@127.0.0.1:3100", ""]) (
    "refuses a foreign Host on reads and writes: %s", async (host) => {
      incoming.host = host;
      for (const method of ["GET", "POST"]) {
        const run = vi.fn(async () => ({ ok: true }));
        const response = await publicRoute(new Request("http://127.0.0.1:3100/api/setup", { method, headers: { origin: `http://${host}` } }), run);
        expect(response.status).toBe(403);
        expect(run).not.toHaveBeenCalled();
      }
      await expect(currentActor()).rejects.toMatchObject({ status: 403, code: "BAD_HOST" });
    },
  );

  test.each(["127.0.0.1:3100", "localhost:3100", "[::1]:3100"]) ("allows loopback requests: %s", async (host) => {
    incoming.host = host;
    const response = await publicRoute(new Request(`http://${host}/api/setup`), async () => ({ ok: true }));
    expect(response.status).toBe(200);
  });

  test("refuses cross-site browser writes even when Origin is absent", async () => {
    const response = await publicRoute(new Request("http://127.0.0.1:3100/api/setup", { method: "POST", headers: { "sec-fetch-site": "cross-site" } }), async () => ({ ok: true }));
    expect(response.status).toBe(403);
  });

  test("keeps configured account workspaces reachable by their own hostname", async () => {
    vi.stubEnv("AM_MODE", "cloud");
    incoming.host = "team.example.org";
    const response = await publicRoute(new Request("https://team.example.org/api/setup", { method: "POST", headers: { origin: "https://team.example.org" } }), async () => ({ ok: true }));
    expect(response.status).toBe(200);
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
