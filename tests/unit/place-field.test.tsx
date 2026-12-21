// @vitest-environment jsdom
/** The Place drop-down of Add item, Edit item and Add multiple: the site's places, cleared when the site changes, and a place added on the spot. */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

type P = { id: string; labId: string; path: string; archived: boolean };
let stored: P[] = [];
const writes: { action: string; payload: Record<string, unknown> }[] = [];

vi.mock("@/components/shell/AppShell", () => ({ useShell: () => ({ user: { id: "user-1" }, toast: vi.fn() }) }));
vi.mock("@/lib/client/api", async (original) => ({
  ...(await original<typeof import("@/lib/client/api")>()),
  read: async (url: string) => {
    const lab = new URL(url, "http://x").searchParams.get("lab");
    return { places: stored.filter((place) => !lab || place.labId === lab).map((place) => ({ ...place, name: place.path, typeId: null, type: null, parentId: null, storage: false, itemCount: 0, version: 1 })) };
  },
  write: async (action: string, payload: Record<string, unknown>) => {
    writes.push({ action, payload });
    const place = { id: "new-place", labId: payload.labId as string, path: payload.name as string, archived: false };
    stored.push(place);
    return { place };
  },
}));

import { PlaceField } from "@/components/sites/PlaceField";

const fieldId = (path: string) => `f-${path}`;

beforeEach(() => {
  writes.length = 0;
  stored = [
    { id: "room-1", labId: "lab-a", path: "Room 1", archived: false },
    { id: "cab-2", labId: "lab-a", path: "Store room › Cabinet 2", archived: false },
    { id: "gone", labId: "lab-a", path: "Old shed", archived: true },
    { id: "room-9", labId: "lab-b", path: "Room 9", archived: false },
  ];
});
afterEach(cleanup);

test("lists the site's places in use by their path", async () => {
  render(<PlaceField labId="lab-a" value="" onChange={vi.fn()} fieldId={fieldId} required canAdd={false} />);
  await screen.findByRole("option", { name: "Room 1" });
  const names = screen.getAllByRole("option").map((option) => option.textContent);
  expect(names).toEqual(["Choose a place", "Anywhere in the site (no fixed place)", "Room 1", "Store room › Cabinet 2"]);
});

test("changing to a site that does not have the chosen place clears it", async () => {
  const onChange = vi.fn();
  const view = render(<PlaceField labId="lab-a" value="room-1" onChange={onChange} fieldId={fieldId} required canAdd={false} />);
  await screen.findByRole("option", { name: "Room 1" });
  expect(onChange).not.toHaveBeenCalled();
  view.rerender(<PlaceField labId="lab-b" value="room-1" onChange={onChange} fieldId={fieldId} required canAdd={false} />);
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(""));
});

test("a site with no places: Add a place creates one and chooses it", async () => {
  stored = [];
  const onChange = vi.fn();
  render(<PlaceField labId="lab-a" value="" onChange={onChange} fieldId={fieldId} required canAdd />);
  await screen.findByText("This site has no places yet. Add one here, or choose Anywhere in the site.");
  fireEvent.click(screen.getByRole("button", { name: "Add a place" }));
  fireEvent.change(screen.getByLabelText("Place name"), { target: { value: "Bench room" } });
  fireEvent.click(screen.getByRole("button", { name: "Save place" }));
  await waitFor(() => expect(onChange).toHaveBeenCalledWith("new-place"));
  expect(writes).toEqual([{ action: "place.create", payload: { labId: "lab-a", name: "Bench room" } }]);
});

test("Anywhere in the site is a choice of its own, kept when the site changes and explained in the hint", async () => {
  const onChange = vi.fn();
  const view = render(<PlaceField labId="lab-a" value="site" onChange={onChange} fieldId={fieldId} required canAdd={false} />);
  await screen.findByRole("option", { name: "Room 1" });
  expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("site");
  expect(screen.getByText("It has no fixed place; it is somewhere in the site.")).toBeTruthy();
  view.rerender(<PlaceField labId="lab-b" value="site" onChange={onChange} fieldId={fieldId} required canAdd={false} />);
  await screen.findByRole("option", { name: "Room 9" });
  expect(onChange).not.toHaveBeenCalled();
});
