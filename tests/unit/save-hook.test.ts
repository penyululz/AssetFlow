/**
 * Audit N01, N02, N04: the save hooks keep nothing in the component. This runs the real hooks with a
 * stand-in for React that has no memory of its own (every call is a fresh mount reading the store), which
 * is exactly the situation of a form closed and opened again. It is not a browser render.
 */
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("react", () => ({
  useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
  useState: (initial: unknown) => [initial, () => undefined],
  useEffect: () => undefined,
}));

import { clearAllDrafts, getDraft } from "@/lib/client/drafts";
import { useKept, useSaver } from "@/lib/client/save";

type Sent = { action: string; requestId: string; payload: unknown };
let sent: Sent[];
let answers: ((call: Sent) => Response | Promise<Response> | "drop")[];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const USER = "user-1";

beforeEach(() => {
  sent = [];
  answers = [];
  clearAllDrafts();
  vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 400 });
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    if ((init?.method ?? "GET") !== "POST") return json(404, { error: "Nothing saved under that ID.", code: "NOT_FOUND" });
    const call = JSON.parse(String(init!.body)) as Sent;
    sent.push(call);
    const next = answers.shift();
    if (!next) throw new Error(`unexpected save ${call.action}`);
    const answer = await next(call);
    if (answer === "drop") throw new TypeError("network down");
    return answer;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("N01: a form opened again during a save sees it finish, loses the saved draft, and its next save is a new request", async () => {
  let release!: (response: Response) => void;
  answers.push(() => new Promise<Response>((resolve) => (release = resolve)));
  const key = "issue:new:item-1";
  const first = { form: useKept(USER, key, { summary: "" }), saver: useSaver(USER, key) };
  first.form.set({ summary: "No power" });
  const draft = useKept(USER, key, { summary: "" });
  const pending = first.saver.save("issue.create", draft.value, draft);
  await vi.waitFor(() => expect(sent).toHaveLength(1));

  // The form is closed and opened again: a new mount, which was never told anything by the first one.
  const during = { form: useKept(USER, key, { summary: "" }), saver: useSaver(USER, key) };
  expect(during.saver.busy).toBe(true);
  expect(during.form.value).toEqual({ summary: "No power" });
  expect(during.saver.discard(during.form)).toBe(false); // cannot be discarded while the save is on its way

  release(json(200, { issue: { ref: "ISS-00001" } }));
  expect(await pending).toMatchObject({ ok: true, keptNewer: false });

  const after = { form: useKept(USER, key, { summary: "" }), saver: useSaver(USER, key) };
  expect(after.saver.busy).toBe(false);
  expect(after.saver.state).toBe("idle");
  expect(after.form.dirty).toBe(false); // the saved draft is gone for the new mount too
  expect(getDraft(USER, `${key}#request`)).toBeUndefined();

  // A second, intentional, identical create is a different request, so the host creates a second record.
  answers.push(() => json(200, { issue: { ref: "ISS-00002" } }));
  after.form.set({ summary: "No power" });
  const again = useKept(USER, key, { summary: "" });
  expect(await after.saver.save("issue.create", again.value, again)).toMatchObject({ ok: true, result: { issue: { ref: "ISS-00002" } } });
  expect(sent.map((call) => call.payload)).toEqual([{ summary: "No power" }, { summary: "No power" }]);
  expect(sent[1]!.requestId).not.toBe(sent[0]!.requestId);
});

test("N02: the same component pointed at another record has that record's draft and no identity from the first", async () => {
  answers.push(() => "drop");
  const a = "handout:item-1:request-A";
  const b = "handout:item-1:request-B";
  useKept(USER, a, { to: "" }).set({ to: "Aina" });
  const draftA = useKept(USER, a, { to: "" });
  await useSaver(USER, a).save("checkout.create", { requestId: "request-A", to: "Aina" }, draftA);
  expect(useSaver(USER, a).state).toBe("unknown");

  const onB = { form: useKept(USER, b, { to: "" }), saver: useSaver(USER, b) };
  expect(onB.form.value).toEqual({ to: "" }); // not A's recipient
  expect(onB.saver.state).toBe("idle");
  answers.push(() => json(200, { checkout: { ref: "CO-00002" } }));
  onB.form.set({ to: "Badrul" });
  await onB.saver.save("checkout.create", { requestId: "request-B", to: "Badrul" }, useKept(USER, b, { to: "" }));
  expect(sent[1]!.requestId).not.toBe(sent[0]!.requestId);
  expect(useSaver(USER, a).state).toBe("unknown"); // A's unsettled save is untouched
  expect(useKept(USER, a, { to: "" }).value).toEqual({ to: "Aina" });
});

test("N04: an unknown save can be settled from a screen that no longer has its form, by sending exactly what was sent", async () => {
  answers.push(() => "drop");
  const key = "assess:amend:rev-1";
  useKept(USER, key, { reason: "" }).set({ reason: "typo" });
  const draft = useKept(USER, key, { reason: "" });
  const submitted = { id: "rev-1", reason: "typo", groups: [{ quantity: 20 }] };
  expect(await useSaver(USER, key).save("assessment.amend", submitted, draft)).toMatchObject({ ok: false });
  // typed after the save was sent
  useKept(USER, key, { reason: "" }).set({ reason: "typo, and more" });

  const recovery = useSaver(USER, key);
  expect(recovery.state).toBe("unknown");
  expect(recovery.discard()).toBe(false);
  answers.push(() => json(200, { assessment: { ref: "ASM-00001", revision: 2 } }));
  const kept = useKept(USER, key, { reason: "" });
  const outcome = await recovery.retry<{ assessment: { revision: number } }>(kept);
  expect(outcome).toMatchObject({ ok: true, result: { assessment: { revision: 2 } }, keptNewer: true });
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]); // same action, same identity, same payload
  expect(sent[1]!.payload).toEqual(submitted);
  expect(useSaver(USER, key).state).toBe("idle");
  expect(useKept(USER, key, { reason: "" }).value).toEqual({ reason: "typo, and more" }); // newer typing is not thrown away
});

test("N04: a refusal on retry is definite; the slot is released and the draft is kept", async () => {
  answers.push(() => "drop");
  const key = "assess:amend:rev-9";
  useKept(USER, key, { reason: "" }).set({ reason: "typo" });
  await useSaver(USER, key).save("assessment.amend", { id: "rev-9" }, useKept(USER, key, { reason: "" }));
  answers.push(() => json(409, { error: "Changed by someone else", code: "VERSION_CONFLICT" }));
  expect(await useSaver(USER, key).retry()).toMatchObject({ ok: false });
  expect(getDraft(USER, `${key}#request`)).toBeUndefined();
  expect(useKept(USER, key, { reason: "" }).value).toEqual({ reason: "typo" });
  expect(useSaver(USER, key).retry()).toBeNull(); // nothing left to resend
});
