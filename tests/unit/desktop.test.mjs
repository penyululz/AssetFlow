import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

let app, dialog, windows, children, menu;
const tick = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(async () => {
  vi.resetModules();
  windows = [];
  children = [];
  app = Object.assign(new EventEmitter(), {
    isPackaged: false, commandLine: { appendSwitch: vi.fn() },
    getPath: () => "C:/test", getVersion: () => "test", requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(), exit: vi.fn(),
  });
  dialog = { showMessageBox: vi.fn().mockResolvedValue({ response: 1 }), showOpenDialog: vi.fn().mockResolvedValue({ canceled: false, filePaths: ["C:/backup"] }) };
  class Window extends EventEmitter {
    constructor() {
      super(); windows.push(this);
      this.webContents = Object.assign(new EventEmitter(), { executeJavaScript: async () => {}, setWindowOpenHandler: vi.fn() });
      this.loadURL = vi.fn().mockResolvedValue(undefined);
      this.show = vi.fn(); this.hide = vi.fn();
    }
    loadFile() { return Promise.resolve(); }
    setMenu() {}
    isDestroyed() { return !!this.destroyed; }
    destroy() { this.destroyed = true; this.emit("closed"); }
  }
  vi.doMock("../../desktop/node_modules/electron/index.js", () => ({
    app, dialog, BrowserWindow: Window, ipcMain: { on() {}, removeListener() {} },
    Menu: { buildFromTemplate: (items) => items, setApplicationMenu: (items) => { menu = items; } },
    session: { defaultSession: { webRequest: { onBeforeRequest() {} }, setSpellCheckerEnabled() {}, setPermissionRequestHandler() {} } },
    shell: { showItemInFolder() {}, openPath: async () => {} },
  }));
  vi.doMock("node:fs", () => ({ existsSync: () => true, mkdirSync() {}, createWriteStream: () => Object.assign(new EventEmitter(), { write() {}, end() {} }) }));
  vi.doMock("node:child_process", () => ({ spawn: vi.fn(() => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(), stderr: new EventEmitter(),
      stdin: Object.assign(new EventEmitter(), { write: vi.fn(() => setImmediate(() => child.emit("exit", 0))), end: vi.fn() }), kill: vi.fn(),
    });
    children.push(child);
    return child;
  }) }));
  await import("../../desktop/standalone.mjs");
  await tick();
});
afterEach(() => { vi.clearAllTimers(); vi.restoreAllMocks(); });

const ready = async () => { children[0].stdout.emit("data", Buffer.from("READY http://127.0.0.1:3100\n")); await tick(); };

test("stderr cannot corrupt a fragmented READY line and leave startup stuck", async () => {
  children[0].stdout.emit("data", Buffer.from("REA"));
  children[0].stderr.emit("data", Buffer.from("a diagnostic\n"));
  children[0].stdout.emit("data", Buffer.from("DY http://127.0.0.1:3100\n"));
  await tick();
  expect(windows).toHaveLength(2);
  expect(windows[1].loadURL).toHaveBeenCalledWith("http://127.0.0.1:3100");
});

test("closing the starting window never opens a late main window", async () => {
  windows[0].destroy();
  await ready();
  expect(windows).toHaveLength(1);
  expect(children[0].stdin.write).toHaveBeenCalledWith("stop\n");
});

test("restore's planned engine stop does not show a crash dialog", async () => {
  await ready();
  menu[0].submenu[1].click();
  await tick(); await tick();
  // The one dialog is the restore confirmation, not 'AssetFlow has stopped'.
  expect(dialog.showMessageBox.mock.calls.some((args) => args.some((arg) => arg?.message === "AssetFlow has stopped."))).toBe(false);
  expect(menu[0].submenu[0].enabled).toBe(false);
  const restore = children[1];
  restore.emit("exit", 0);
  await tick();
  children[2].stdout.emit("data", Buffer.from("READY http://127.0.0.1:3100\n"));
  await tick();
  expect(menu[0].submenu[0].enabled).toBe(true);
});

test("an actual unexpected exit still reports the failure", async () => {
  await ready();
  children[0].emit("exit", 1);
  expect(dialog.showMessageBox).toHaveBeenCalledWith(windows[1], expect.objectContaining({ message: "AssetFlow has stopped." }));
});

test("application quit waits for engine shutdown", async () => {
  await ready();
  const event = { preventDefault: vi.fn() };
  app.emit("before-quit", event);
  expect(event.preventDefault).toHaveBeenCalled();
  expect(children[0].stdin.write).toHaveBeenCalledWith("stop\n");
  expect(app.exit).not.toHaveBeenCalled();
  await tick();
  expect(app.exit).toHaveBeenCalledWith(0);
});
