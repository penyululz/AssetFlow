/** Follow-up audit R06: a save whose outcome is unknown is never reported as failed, and is never turned into a second, different save. */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ApiError, definitelyRejected, hasUnsettledSave, NetworkError, write } from "@/lib/client/api";

type Call = { method: string; url: string; body: { action: string; requestId: string; payload: unknown } | null };
let calls: Call[];
let script: ((call: Call) => Response | "drop")[];

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const notFound = () => json(404, { error: "Nothing saved under that ID.", code: "NOT_FOUND" });
const posts = () => calls.filter((call) => call.method === "POST").map((call) => call.body!.payload);

beforeEach(() => {
  calls = [];
  script = [];
  vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 400 });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const call: Call = { method: init?.method ?? "GET", url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null };
    calls.push(call);
    const next = script.shift();
    if (!next) throw new Error(`unexpected request ${call.method} ${call.url}`);
    const answer = next(call);
    if (answer === "drop") throw new TypeError("network down");
    return answer;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The host does not answer the save, and four lookups say it has nothing under that ID yet. */
const unanswered = () => script.push(() => "drop", notFound, notFound, notFound, notFound);

describe("a save the host did not answer", () => {
  test("is reported as unknown, not as failed, and stays remembered", async () => {
    unanswered();
    const failure = await write("issue.create", { summary: "No power" }, "id-1").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(NetworkError);
    expect((failure as NetworkError).confirmedNotSaved).toBe(false);
    expect(hasUnsettledSave("id-1")).toBe(true);
    expect(definitelyRejected(failure)).toBe(false);
  });

  test("retried unchanged, it is the same request and returns the saved result", async () => {
    unanswered();
    await write("issue.create", { summary: "No power" }, "id-2").catch(() => undefined);
    script.push(() => json(200, { issue: { ref: "ISS-00001" } }));
    expect(await write("issue.create", { summary: "No power" }, "id-2")).toEqual({ issue: { ref: "ISS-00001" } });
    expect(posts()).toEqual([{ summary: "No power" }, { summary: "No power" }]);
    expect(hasUnsettledSave("id-2")).toBe(false);
  });

  test("retried after the form was changed, the original is settled first and the changed values are never sent under its ID", async () => {
    unanswered();
    await write("issue.create", { summary: "No power" }, "id-3").catch(() => undefined);
    script.push(() => json(200, { issue: { ref: "ISS-00001" } })); // the original turns out to save
    const failure = await write("issue.create", { summary: "No power, and the fan is loud" }, "id-3").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe("EARLIER_SAVE");
    expect(definitelyRejected(failure)).toBe(false); // so the caller does not quietly start a second create
    expect(posts()).toEqual([{ summary: "No power" }, { summary: "No power" }]);
    expect(hasUnsettledSave("id-3")).toBe(false);
  });

  test("if the original is then refused outright, nothing was saved and the changed values may go", async () => {
    unanswered();
    await write("issue.create", { summary: "" }, "id-4").catch(() => undefined);
    script.push(
      () => json(400, { error: "Describe what is wrong.", code: "VALIDATION", issues: [{ path: "summary", message: "Describe what is wrong." }] }),
      () => json(200, { issue: { ref: "ISS-00002" } }),
    );
    expect(await write("issue.create", { summary: "No power" }, "id-4")).toEqual({ issue: { ref: "ISS-00002" } });
    expect(posts()).toEqual([{ summary: "" }, { summary: "" }, { summary: "No power" }]);
  });

  test("a server error is also an unknown outcome; a refusal is definite", async () => {
    script.push(() => json(500, { error: "Something went wrong", code: "INTERNAL", refId: "ERR-ABC123" }));
    const broken = await write("issue.create", { summary: "x" }, "id-5").catch((error: unknown) => error);
    expect(definitelyRejected(broken)).toBe(false);
    expect(hasUnsettledSave("id-5")).toBe(true);
    script.push(() => json(409, { error: "Changed by someone else", code: "VERSION_CONFLICT" }));
    const refused = await write("issue.resolve", { id: "a" }, "id-6").catch((error: unknown) => error);
    expect(definitelyRejected(refused)).toBe(true);
    expect(hasUnsettledSave("id-6")).toBe(false);
  });
});