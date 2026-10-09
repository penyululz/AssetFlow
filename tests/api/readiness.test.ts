/**
 * "Started" is not "working" (hosting/readiness.ts). Stand-in servers play a broken application, some other
 * program on the port, and a database that is not one. The gateway's check (a certificate from the host's own
 * authority, and the question passed through) is exercised by the host smoke test, not here.
 */
import http from "node:http";
import net from "node:net";
import { afterEach, expect, test } from "vitest";
import type { HostConfig } from "../../hosting/config";
import { answering, appReady, databaseReady } from "../../hosting/readiness";

const open: (http.Server | net.Server)[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});
async function listen(server: http.Server | net.Server): Promise<number> {
  open.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as net.AddressInfo).port;
}
const web = (status: number, body: string) => listen(http.createServer((_request, response) => response.writeHead(status, { "content-type": "application/json" }).end(body)));

test("S01: an application that answers with an error, or something else on its port, is not ready", async () => {
  expect(await appReady(await web(500, "Internal Server Error"))).toBe(false);
  expect(await appReady(await web(502, "Bad Gateway"))).toBe(false);
  expect(await appReady(await web(200, "<html>some other program</html>"))).toBe(false);
  expect(await appReady(await web(200, JSON.stringify({ hello: "world" })))).toBe(false);
  expect(await appReady(await web(200, JSON.stringify({ needsSetup: true })))).toBe(true);
  expect(await appReady(await web(200, JSON.stringify({ needsSetup: false })))).toBe(true);
  const closed = await listen(net.createServer());
  await new Promise((resolve) => open.pop()!.close(resolve));
  expect(await appReady(closed)).toBe(false);
});

test("S01: a port that accepts connections is not a database", async () => {
  const port = await listen(net.createServer((socket) => socket.on("data", () => socket.end("hello"))));
  const config = { ports: { database: port, app: 0, https: 0, local: 0 }, database: "asset_management" } as unknown as HostConfig;
  expect(await databaseReady(config, "not-the-password")).toBe(false);
});

test("set-up is not complete until every started service does its job, and says which one does not", async () => {
  const config = { ports: { database: 0, app: 0, https: 0, local: 0 } } as unknown as HostConfig;
  const asked: string[] = [];
  const checks = {
    AssetManagementDatabase: async () => (asked.push("database"), true),
    AssetManagementApp: async () => (asked.push("app"), false),
    AssetManagementGateway: async () => (asked.push("gateway"), true),
  };
  await expect(answering(config, ["AssetManagementDatabase", "AssetManagementApp", "AssetManagementGateway"], "", { seconds: 1, checks })).rejects.toThrow(/AssetManagementApp was started but is not doing its job/);
  expect(asked).not.toContain("gateway"); // stopped at the first that fails
  // a service that was not meant to be started is not waited for
  asked.length = 0;
  await answering(config, ["AssetManagementDatabase"], "", { seconds: 1, checks });
  expect(asked).toEqual(["database"]);
});
