/**
 * "Started" is not "working" (engine/readiness.ts). Stand-in servers play a broken application, some other
 * program on the port, and a database that is not one.
 */
import http from "node:http";
import net from "node:net";
import { afterEach, expect, test } from "vitest";
import type { Settings } from "../../engine/config";
import { appReady, databaseReady } from "../../engine/readiness";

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
  // the old setup question is no longer an answer
  expect(await appReady(await web(200, JSON.stringify({ needsSetup: false })))).toBe(false);
  expect(await appReady(await web(200, JSON.stringify({ ready: false })))).toBe(false);
  expect(await appReady(await web(200, JSON.stringify({ ready: "yes" })))).toBe(false);
  expect(await appReady(await web(200, JSON.stringify({ ready: true })))).toBe(true);
  const closed = await listen(net.createServer());
  await new Promise((resolve) => open.pop()!.close(resolve));
  expect(await appReady(closed)).toBe(false);
});

test("S01: a port that accepts connections is not a database", async () => {
  const port = await listen(net.createServer((socket) => socket.on("data", () => socket.end("hello"))));
  const config = { ports: { database: port, app: 0, https: 0, local: 0 }, database: "asset_management" } as unknown as Settings;
  expect(await databaseReady(config, "not-the-password")).toBe(false);
});
