import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { askAboutPrevious, useRecords } from "../../desktop/previous.mjs";

let root, install, dataDir, store, backups, dialog;
const put = (file, text = "x") => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };
const records = (folder, name, day) => {
  put(path.join(folder, "config", "settings.json"), name);
  const control = path.join(folder, "pgdata", "global", "pg_control");
  put(control);
  utimesSync(control, new Date(day), new Date(day));
};
const name = () => readFileSync(path.join(dataDir, "config", "settings.json"), "utf8");
const answer = (text) => { dialog.showMessageBox.mockImplementation(async ({ buttons }) => ({ response: buttons.findIndex((b) => b.startsWith(text)) })); };
const ask = () => askAboutPrevious({ dialog, install, dataDir, backups });

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "af-previous-"));
  install = path.join(root, "app"); dataDir = path.join(root, "AssetManagement"); store = dataDir + "-previous"; backups = path.join(root, "backups");
  put(path.join(install, "first-install.txt"), "one");
  dialog = { showMessageBox: vi.fn() };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("a first installation with nothing to find opens without a question, and never asks about its own records", async () => {
  expect(await ask()).toBeNull();
  records(dataDir, "new", "2026-12-22");
  expect(await ask()).toBeNull();
  expect(dialog.showMessageBox).not.toHaveBeenCalled();
});

test("an update leaves the records alone and does not ask", async () => {
  rmSync(path.join(install, "first-install.txt"));
  records(dataDir, "current", "2026-12-22");
  expect(await ask()).toBeNull();
  expect(dialog.showMessageBox).not.toHaveBeenCalled();
  expect(name()).toBe("current");
});

test("records put away by an uninstall can be used again", async () => {
  records(path.join(store, "20261222-100000"), "old", "2026-12-22");
  answer("Use these");
  expect(await ask()).toBeNull();
  expect(name()).toBe("old");
  await ask();
  expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
});

test("starting empty keeps the earlier records, and the next installation offers them again", async () => {
  records(path.join(store, "20261222-100000"), "old", "2026-12-22");
  answer("Start empty");
  await ask();
  await ask();
  expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
  expect(existsSync(dataDir)).toBe(false);
  put(path.join(install, "first-install.txt"), "two");
  answer("Use these");
  await ask();
  expect(name()).toBe("old");
});

test("records an older uninstaller left in place are asked about, and starting empty puts them away", async () => {
  records(dataDir, "left", "2026-12-20");
  answer("Start empty");
  await ask();
  expect(existsSync(dataDir)).toBe(false);
  const kept = readdirSync(store).find((entry) => entry.startsWith("kept-"));
  expect(readFileSync(path.join(store, kept, "config", "settings.json"), "utf8")).toBe("left");
});

test("cancel changes nothing and asks again next time", async () => {
  records(dataDir, "left", "2026-12-20");
  answer("Cancel");
  expect(await ask()).toBe("cancel");
  expect(await ask()).toBe("cancel");
  expect(name()).toBe("left");
});

test("with several, the newest comes first and the one in place is kept when another is chosen", async () => {
  records(dataDir, "left", "2026-12-20");
  records(path.join(store, "a"), "newest", "2026-12-22");
  dialog.showMessageBox.mockResolvedValue({ response: 0 });
  await ask();
  expect(dialog.showMessageBox.mock.calls[0][0].buttons).toHaveLength(4);
  expect(name()).toBe("newest");
  expect(readdirSync(store).some((entry) => entry.startsWith("kept-"))).toBe(true);
});

test("a complete backup in Documents is offered when there are no records, a broken one is not", async () => {
  put(path.join(backups, "broken", "manifest.json"));
  const good = path.join(backups, "Automatic", "good");
  put(path.join(good, "manifest.json")); put(path.join(good, "database.dump"));
  answer("Restore this backup");
  expect(await ask()).toBe(good);
  expect(existsSync(dataDir)).toBe(false);
});

test("if the chosen folder cannot be moved, the one in place is put back", () => {
  records(dataDir, "current", "2026-12-22");
  expect(() => useRecords({ store, dataDir, folder: path.join(store, "gone") })).toThrow();
  expect(name()).toBe("current");
});
