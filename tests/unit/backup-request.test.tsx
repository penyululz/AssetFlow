// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { GoogleDriveSection } from "@/components/backup/GoogleDriveSection";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const status = {
  automatic: true, kept: 14, folder: "AssetFlow backups", copies: [] as unknown[], missed: [], warnings: [], linked: null, signIn: null,
  policy: { revision: 1, localKeep: 14, driveKeep: 14, zone: "Asia/Kuala_Lumpur", time: "08:00", weekdays: [1] },
  backups: { lastLocalAt: "2026-12-20T08:00:00.000Z" } as Record<string, string>,
};
function serve(backups: () => Record<string, string>) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ status: { ...status, backups: backups() }, ...status, backups: backups() })));
}

test("a requested backup is followed until it has finished", async () => {
  let backups = { ...status.backups };
  serve(() => backups);
  render(<GoogleDriveSection />);
  fireEvent.click(await screen.findByText("Back up now"));
  await screen.findByText(/Backup requested/);
  backups = { lastLocalAt: "2026-12-22T10:00:00.000Z" };
  // Seconds, not the half minute this page otherwise waits between looks.
  await vi.advanceTimersByTimeAsync(2500);
  await screen.findByText(/Backup finished/);
  expect(screen.queryByText(/Backup requested/)).toBeNull();
});

test("a requested backup that fails is not left waiting", async () => {
  let backups = { ...status.backups };
  serve(() => backups);
  render(<GoogleDriveSection />);
  fireEvent.click(await screen.findByText("Back up now"));
  await screen.findByText(/Backup requested/);
  backups = { ...backups, lastError: "The automatic backup was not made. Check free space and backup storage.", lastErrorAt: "2026-12-22T10:00:00.000Z" };
  await vi.advanceTimersByTimeAsync(2500);
  expect((await screen.findByRole("alert")).textContent).toMatch(/did not finish/);
});
