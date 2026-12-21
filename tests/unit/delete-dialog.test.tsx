// @vitest-environment jsdom
/** The confirmation before deleting an archived thing: what goes with it, any reason it cannot go, and the delete itself. */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

type Plan = { kind: string; id: string; label: string; removes: { what: string; count: number }[]; refusal: string | null };
let plan: Plan;
const writes: { action: string; payload: Record<string, unknown> }[] = [];
const toast = vi.fn();

vi.mock("@/components/shell/AppShell", () => ({ useShell: () => ({ user: { id: "user-1", role: "administrator" }, toast }) }));
vi.mock("@/lib/client/api", async (original) => ({
  ...(await original<typeof import("@/lib/client/api")>()),
  read: async () => ({ plan }),
  write: async (action: string, payload: Record<string, unknown>) => {
    writes.push({ action, payload });
    return { deleted: { kind: "item", id: payload.id, label: plan.label } };
  },
}));

import { DeleteDialog } from "@/components/ui/DeleteDialog";

beforeAll(() => {
  // jsdom has no modal dialogs; opening one only has to make it open here.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});
beforeEach(() => {
  writes.length = 0;
  toast.mockClear();
  plan = { kind: "item", id: "item-1", label: "L1-PC-001 Desktop", removes: [{ what: "inspection results", count: 14 }, { what: "issues", count: 2 }], refusal: null };
});
afterEach(cleanup);

test("names the thing, lists what goes with it, and Cancel has the focus", async () => {
  render(<DeleteDialog kind="item" id="item-1" version={3} onClose={vi.fn()} onDeleted={vi.fn()} />);
  expect(await screen.findByRole("heading", { name: "Delete L1-PC-001 Desktop?" })).toBeTruthy();
  expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["14 inspection results", "2 issues"]);
  expect(screen.getByText(/This cannot be undone\./)).toBeTruthy();
  expect(document.activeElement?.textContent).toBe("Cancel");
});

test("says when nothing else is recorded on it", async () => {
  plan.removes = [];
  render(<DeleteDialog kind="item" id="item-1" version={3} onClose={vi.fn()} onDeleted={vi.fn()} />);
  expect(await screen.findByText("Nothing else is deleted with it.")).toBeTruthy();
});

test("shows the reason it cannot be deleted, with no delete button", async () => {
  plan.refusal = "Used by 1 item. Change it first.";
  render(<DeleteDialog kind="ref" id="item-1" version={3} onClose={vi.fn()} onDeleted={vi.fn()} />);
  expect((await screen.findByRole("alert")).textContent).toBe("Used by 1 item. Change it first.");
  expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
});

test("deletes with the version the page showed and says what was deleted", async () => {
  const onDeleted = vi.fn();
  render(<DeleteDialog kind="item" id="item-1" version={3} onClose={vi.fn()} onDeleted={onDeleted} />);
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  await waitFor(() => expect(onDeleted).toHaveBeenCalledWith("L1-PC-001 Desktop"));
  expect(writes).toEqual([{ action: "item.delete", payload: { id: "item-1", expectedVersion: 3 } }]);
  expect(toast).toHaveBeenCalledWith({ message: "Deleted L1-PC-001 Desktop." });
});
