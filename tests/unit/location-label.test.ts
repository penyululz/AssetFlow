import { expect, test } from "vitest";
import { locationLabel } from "@/lib/domain/whole-site";

test("a location names the permanent place first, then the spot, and never hides a recorded place", () => {
  expect(locationLabel({ placePath: "Block A › Room 2", location: "Bench 3" })).toBe("Block A › Room 2 · Bench 3");
  expect(locationLabel({ placePath: "Room A", location: null })).toBe("Room A");
  expect(locationLabel({ placePath: null, wholeSite: true, location: null })).toBe("Anywhere in the site");
  expect(locationLabel({ placePath: null, location: "Bench 3" })).toBe("Bench 3");
  expect(locationLabel({ placePath: null, location: "" })).toBe("Location not recorded");
});
