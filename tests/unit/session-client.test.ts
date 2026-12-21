import { afterEach, expect, test, vi } from "vitest";
import { beginSession, clearSession, post, write } from "@/lib/client/api";
import { returnPath } from "@/lib/domain/hosted-path";

afterEach(() => { clearSession(); vi.unstubAllGlobals(); });
test("only known local pages can be resumed", () => {
  expect(returnPath("//outside")).toBe("/");
  expect(returnPath("/inventory")).toBe("/inventory");
  expect(returnPath("/settings")).toBe("/settings");
  expect(returnPath("/settings/not-a-page")).toBe("/");
  expect(returnPath("/settings?next=//outside")).toBe("/");
  expect(returnPath("/settings/../inventory")).toBe("/");
});
test("replacement headers on refusal and identical retry after a lost answer", async () => {
  const session = { username:"worker", csrf:"first", permissions:{}, name:"Test", expiresAt: Date.now()+60000 };
  beginSession(session);
  const send = vi.fn().mockResolvedValueOnce(Response.json({ code:"REAUTH_REQUIRED" }, { status:401, headers:{"X-CSRF-Token":"second"} }))
    .mockRejectedValueOnce(Error("lost"))
    .mockResolvedValueOnce(Response.json({ ...session, csrf:"second" }))
    .mockResolvedValueOnce(Response.json({ ok:true }));
  vi.stubGlobal("fetch", send);
  await expect(post("/api/test", {})).rejects.toMatchObject({ code:"REAUTH_REQUIRED" });
  await expect(write("save", { name:"A" }, "one")).resolves.toEqual({ok:true});
  expect(send.mock.calls.map(c => c[0])).toEqual(["/api/test","/api/mutate","/api/auth/session","/api/mutate"]);
  expect(new Headers(send.mock.calls[1]![1].headers).get("x-csrf-token")).toBe("second");
  expect(send.mock.calls[1]![1].body).toBe(send.mock.calls[3]![1].body);
});
