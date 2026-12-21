import { afterEach, beforeEach, expect, test, vi } from "vitest";

const startServer = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/server/startup", () => ({ startServer }));
const { register } = await import("@/instrumentation");

beforeEach(() => {
  startServer.mockClear();
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  vi.stubEnv("DATABASE_URL", undefined);
  vi.stubEnv("DATABASE_URL_FILE", undefined);
});
afterEach(() => vi.unstubAllEnvs());

test.each(["DATABASE_URL", "DATABASE_URL_FILE"])("the safety check and background work start with %s", async (name) => {
  vi.stubEnv(name, "somewhere");
  await register();
  expect(startServer).toHaveBeenCalledOnce();
});
test("a build, which has no database, starts nothing", async () => {
  await register();
  expect(startServer).not.toHaveBeenCalled();
});
