// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useWorkspaceWrite } from "@/components/shell/WorkspaceData";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test("the buttons stay busy until the page shows what was saved", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true, result: {} })));
  const { result } = renderHook(() => useWorkspaceWrite());
  let shown = () => {};
  const refreshed = new Promise<void>(done => { shown = done; });
  const saved = vi.fn(() => refreshed);
  act(() => result.current.save("account.suspend", {}, saved));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  // Saved, but the page still shows the earlier state: the next action must wait for it.
  await act(async () => {});
  expect(result.current.busy).toBe(true);
  await act(async () => shown());
  expect(result.current.busy).toBe(false);
});

test("a refresh that fails after a save is not reported as an unconfirmed save", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true, result: {} })));
  const { result } = renderHook(() => useWorkspaceWrite());
  await act(async () => result.current.save("account.suspend", {}, async () => { throw new Error("offline"); }));
  await waitFor(() => expect(result.current.busy).toBe(false));
});
