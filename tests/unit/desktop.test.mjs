import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

let app, dialog, windows, children, menu, protocol, ipc, handlers;
const tick = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(async () => {
  vi.resetModules();
  windows = [];
  handlers=new Map();
  ipc=Object.assign(new EventEmitter(),{handle:(key,fn)=>handlers.set(key,fn),removeHandler:key=>handlers.delete(key)});
  children = [];
  protocol = { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() };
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
      this.show = vi.fn(); this.hide = vi.fn(); this.setProgressBar=vi.fn();
      this.close=()=>this.destroy();
    }
    setMenu() {}
    isDestroyed() { return !!this.destroyed; }
    destroy() { this.destroyed = true; this.emit("closed"); }
  }
  vi.doMock("electron", () => ({
    app, dialog, protocol, BrowserWindow: Window, ipcMain: ipc,
    Menu: { buildFromTemplate: (items) => items, setApplicationMenu: (items) => { menu = items; } },
    session: { defaultSession: {
      webRequest: { onBeforeRequest() {}, onHeadersReceived() {} },
      setSpellCheckerEnabled() {}, setPermissionRequestHandler() {}, setPermissionCheckHandler() {},
    } },
    shell: { showItemInFolder() {}, openPath: async () => {} },
  }));
  vi.doMock("node:fs", () => ({ readFileSync, statSync:()=>({size:45}), existsSync: () => true, mkdirSync() {}, createWriteStream: () => Object.assign(new EventEmitter(), { write() {}, end() {} }) }));
  vi.doMock("node:child_process", () => ({ spawn: vi.fn(() => {
    const child = Object.assign(new EventEmitter(), {
      stdout: Object.assign(new EventEmitter(),{setEncoding(){}}), stderr: new EventEmitter(),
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

test("the desktop loads the bundled starting page and password resources", async () => {
  expect(windows[0].loadURL).toHaveBeenCalledWith("assetflow://ui/starting.html");
  expect(protocol.handle).toHaveBeenCalledWith("assetflow", expect.any(Function));
  const serve = protocol.handle.mock.calls[0][1];
  for (const file of ["starting.html", "password.html", "password.js","recovery.html","recovery.js","recovery.css"]) {
    const response = await serve({ method: "GET", url: "assetflow://ui/" + file });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(file.endsWith(".css")?"text/css; charset=utf-8":file.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8");
    expect(await response.text()).toBe(readFileSync(new URL("../../desktop/ui/" + file, import.meta.url), "utf8"));
  }
  const css=readFileSync(new URL("../../desktop/ui/recovery.css",import.meta.url),"utf8");
  for(const [,ref] of css.matchAll(/url\("([^"]+)"\)/g)){
    const url=new URL(ref,"assetflow://ui/recovery.css").href;
    expect((await serve({method:"GET",url})).status).toBe(200);
  }
  expect((await serve({method:"GET",url:"assetflow://ui/public/other.html"})).status).toBe(404);
});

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

async function commandResult(child,output,code=0){
  child.stdout.emit("data",output);
  child.emit("close",code);
  await tick();
}
function dialogEvent(){
  const prompt=windows.at(-1);
  const sender=prompt.webContents;
  sender.mainFrame={url:prompt.loadURL.mock.calls[0][0]};
  return {sender,senderFrame:sender.mainFrame};
}

test("restore stops the engine only after the user reviews the right workspace",async()=>{
  await ready();
  menu[0].submenu[1].click();
  await commandResult(children[1],JSON.stringify([{madeAt:"2026-12-16",folder:"private",bytes:14}]));
  const pick=dialogEvent();
  expect(handlers.get("assetflow-review")(pick)).toEqual({mode:"pick",copies:[{madeAt:"2026-12-16",bytes:14}]});
  ipc.emit("assetflow-confirm",pick,"recent-0");
  await tick();
  expect(menu[0].submenu[0].enabled).toBe(false);
  const report={name:"North",receipt:"private",madeAt:"2026-12-16",sites:1,items:2,files:3,bytes:34,current:{sites:1,items:4,uploads:0}};
  await commandResult(children[2],JSON.stringify(report));
  const confirm=dialogEvent();
  expect(handlers.get("assetflow-review")(confirm)).not.toHaveProperty("receipt");
  ipc.emit("assetflow-confirm",pick,"North");
  expect(children[0].stdin.write).not.toHaveBeenCalled();
  ipc.emit("assetflow-confirm",confirm,"North");
  await tick();await tick();await tick();
  expect(children[0].stdin.write).toHaveBeenCalledWith("stop\n");
  expect(children[3].stdin.end).toHaveBeenCalledWith(JSON.stringify({name:"North",receipt:"private"}));
  await commandResult(children[3],"Retained previous records.");
  children[4].stdout.emit("data",Buffer.from("READY http://127.0.0.1:3100\n"));
  await tick();
  const done=dialogEvent();
  expect(handlers.get("assetflow-review")(done)).toMatchObject({mode:"done",files:3});
  ipc.emit("assetflow-confirm",done,"");
  await tick();
  expect(menu[0].submenu[0].enabled).toBe(true);
  expect(dialog.showMessageBox.mock.calls.some(args=>args.some(arg=>arg?.message==="AssetFlow has stopped."))).toBe(false);
});

test("a backup from an older version can be restored: its upgrade messages come before the answer",async()=>{
  const older="[upgrade] 15 schema changes to apply (from 34 to 49).\n[upgrade] Schema changes applied. The database is at 49.\n";
  const report={name:"North",receipt:"private",madeAt:"2026-12-14",sites:2,items:7,files:2,bytes:34,current:{sites:0,items:0,uploads:0}};
  await ready();
  const choose=async(at,answer)=>{
    menu[0].submenu[1].click();
    await commandResult(children[at],"[]");
    ipc.emit("assetflow-confirm",dialogEvent(),"folder");
    await tick();
    await commandResult(children[at+1],answer);
    return handlers.get("assetflow-review")(dialogEvent());
  };
  expect(await choose(1,older+JSON.stringify(report)+"\r\n\r\n")).toMatchObject({mode:"test",name:"North",sites:2,items:7,files:2});
  ipc.emit("assetflow-confirm",dialogEvent(),"");
  await tick();
  // An answer that cannot be read is a failed test, never a raw error.
  expect(await choose(3,older)).toEqual({mode:"failed"});
  expect(dialog.showMessageBox).not.toHaveBeenCalled();
  expect(children[0].stdin.write).not.toHaveBeenCalled();
});

test("an unknown source cannot be supplied by a dialog and a failed test cannot replace records",async()=>{
  await ready();
  menu[0].submenu[1].click();
  await commandResult(children[1],"[]");
  ipc.emit("assetflow-confirm",dialogEvent(),"unknown");
  await tick();
  expect(children).toHaveLength(2);
  menu[0].submenu[1].click();
  await commandResult(children[2],"[]");
  ipc.emit("assetflow-confirm",dialogEvent(),"folder");
  await tick();
  await commandResult(children[3],"",1);
  const failed=dialogEvent();
  expect(handlers.get("assetflow-review")(failed)).toEqual({mode:"failed"});
  ipc.emit("assetflow-confirm",failed,"North");
  await tick();
  expect(children[0].stdin.write).not.toHaveBeenCalled();
  expect(handlers.size).toBe(0);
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

test("backup shortcuts close a trusted recovery window and open only fixed local destinations",async()=>{
  await ready();
  menu[0].submenu[1].click();
  await commandResult(children[1],"[]");
  const pick=dialogEvent();
  ipc.emit("assetflow-backup-page",pick,"https://example.invalid");
  expect(windows.at(-1).isDestroyed()).toBe(false);
  ipc.emit("assetflow-backup-page",pick,"history");
  await tick();
  expect(windows[1].loadURL).toHaveBeenCalledWith("http://127.0.0.1:3100/settings?backups=history");
  expect(windows.at(-1).isDestroyed()).toBe(true);
  expect(ipc.listenerCount("assetflow-backup-page")).toBe(0);
  expect(children).toHaveLength(2);
});
