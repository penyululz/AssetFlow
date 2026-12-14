/**
 * AssetFlow as one program on one computer.
 *
 * Opening it starts the records' database and the application on this computer only (the host program's
 * "standalone" command), shows a small "starting" window, and then the application itself. Closing the window
 * stops both. There is nothing to set up, nobody to connect to, and no administrator prompt.
 *
 * The records are in %LOCALAPPDATA%\AssetManagement. Backups go where the person chooses (Documents by
 * default) from the File menu, and a daily automatic one goes to Documents\Asset Management backups\Automatic
 * (and to the linked Google Drive, if there is one; the engine does that, not this window).
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } from "electron";
import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync } from "node:fs";
import path from "node:path";

// Nothing in this program uses a network. The browser engine underneath is told not to either: no update
// checks, no reporting, no look-ups of its own.
for (const off of ["disable-background-networking", "disable-component-update", "disable-domain-reliability", "disable-sync", "no-pings", "disable-breakpad"]) app.commandLine.appendSwitch(off);
app.commandLine.appendSwitch("disable-features", "MediaRouter,OptimizationHints,Translate,AutofillServerCommunication,CertificateTransparencyComponentUpdater");

const development = !app.isPackaged;
const install = development ? path.resolve(import.meta.dirname, "..") : path.join(process.resourcesPath, "app");
const node = existsSync(path.join(install, "runtime", "node", "node.exe")) ? path.join(install, "runtime", "node", "node.exe") : path.join(install, ".tools", "node", "node.exe");
const cli = path.join(install, "engine-dist", "cli.mjs");
const dataDir = process.env.AM_DATA_DIR ?? path.join(process.env.LOCALAPPDATA ?? path.join(app.getPath("home"), "AppData", "Local"), "AssetManagement");
const env = { ...process.env, AM_DATA_DIR: dataDir, AM_INSTALL_DIR: install };

let engine = null; // the running "standalone" command
let origin = null; // where the application is, once it is ready
let main = null;
let splash = null;
let quitting = false;
let said = []; // the engine's last lines, for an error message
const expectedStops = new WeakSet();
let maintenance = false;

/** Starts the engine. Resolves with the application's address once it can be opened. */
function startEngine(onStatus) {
  mkdirSync(path.join(dataDir, "logs"), { recursive: true });
  const log = createWriteStream(path.join(dataDir, "logs", "standalone.log"), { flags: "a" });
  log.write(`\n--- started ${new Date().toISOString()} ---\n`);
  said = [];
  return new Promise((resolve, reject) => {
    log.on("error", reject);
    if (!existsSync(node) || !existsSync(cli)) {
      log.end();
      return reject(new Error("Part of AssetFlow is missing from this installation. Install it again."));
    }
    env.AM_BACKUPS_DIR ??= backupsFolder(); // where the engine puts the daily automatic backups
    const child = spawn(node, [cli, "standalone"], { env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    engine = child;
    // stdout carries the status protocol; stderr can arrive between fragments of a stdout line.
    const take = () => {
      let buffer = "";
      return (chunk) => {
        log.write(chunk);
        buffer += chunk.toString();
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (line.trim()) said = [...said.slice(-11), line.trim()];
          if (line.startsWith("STATUS ")) onStatus(line.slice(7));
          if (line.startsWith("READY ")) resolve(line.slice(6).trim());
          if (line.startsWith("FAILED ")) reject(new Error(line.slice(7)));
        }
      };
    };
    child.stdout.on("data", take());
    child.stderr.on("data", take());
    child.stdin.on("error", () => undefined); // a process that just exited can close its pipe before stop is written
    child.on("error", (error) => reject(error));
    child.on("exit", (code) => {
      log.end(`--- ended (${code}) ${new Date().toISOString()} ---\n`);
      if (engine === child) engine = null;
      reject(new Error(said.filter((line) => !/^(STATUS|READY) /.test(line)).slice(-4).join("\n") || `It stopped while starting (code ${code}).`));
      // Stopping by itself after it was ready: the window has nothing behind it any more.
      if (!expectedStops.has(child) && !quitting && origin && main && !main.isDestroyed()) {
        void dialog.showMessageBox(main, { type: "error", message: "AssetFlow has stopped.", detail: "Its records are safe. Close this window and open AssetFlow again." });
      }
    });
  });
}

/** Asks the engine to stop (application, then database) and waits for it. */
function stopEngine() {
  const child = engine;
  if (!child) return Promise.resolve();
  expectedStops.add(child);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill(); // its input closing makes it stop too; this is the last resort
      resolve();
    }, 30_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      child.stdin.write("stop\n");
    } catch {
      child.kill();
    }
  });
}

/** One of the host program's other commands (a backup, a restore), run to its end. `input` goes to it privately. */
function runCommand(args, input = "") {
  return new Promise((resolve) => {
    const child = spawn(node, [cli, ...args], { env, windowsHide: true });
    child.stdin.end(input);
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", (error) => resolve({ ok: false, output: error.message }));
    child.on("exit", (code) => resolve({ ok: code === 0, output: output.trim() }));
  });
}

function showSplash() {
  splash = new BrowserWindow({ width: 460, height: 260, resizable: false, minimizable: false, maximizable: false, title: "AssetFlow", autoHideMenuBar: true, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  splash.setMenu(null);
  void splash.loadFile(path.join(import.meta.dirname, "ui", "starting.html"));
  splash.on("closed", () => {
    splash = null;
    // Closed while still starting: the person has changed their mind.
    if (!main && !quitting) void quit();
  });
}
const status = (text) => {
  if (splash && !splash.isDestroyed()) void splash.webContents.executeJavaScript(`document.getElementById("status").textContent = ${JSON.stringify(text)}`).catch(() => undefined);
};

function showMain() {
  if (quitting) return;
  main = new BrowserWindow({ width: 1320, height: 880, minWidth: 360, minHeight: 480, title: "AssetFlow", autoHideMenuBar: false, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  const stay = (target) => {
    try {
      return new URL(target).origin === origin;
    } catch {
      return false;
    }
  };
  // The window shows the application and nothing else. A link to anywhere else goes nowhere: there is no
  // "anywhere else" for an offline program.
  main.webContents.on("will-navigate", (event, target) => {
    if (!stay(target)) event.preventDefault();
  });
  main.webContents.setWindowOpenHandler(({ url }) => {
    if (stay(url)) return { action: "allow" };
    // The one exception: Google's sign-in page, when linking Google Drive under Settings. It opens in the
    // computer's own browser, never in this window, so this window's network lock stays as it is.
    if (isGoogleSignIn(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  main.once("ready-to-show", () => {
    main.show();
    if (splash && !splash.isDestroyed()) splash.destroy();
  });
  main.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    void quit();
  });
  void main.loadURL(origin);
}

async function quit() {
  if (quitting) return;
  quitting = true;
  if (main && !main.isDestroyed()) main.hide();
  await stopEngine();
  app.exit(0);
}

const stamp = () => new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
const backupsFolder = () => path.join(app.getPath("documents"), "Asset Management backups");

async function backUp() {
  const chosen = await dialog.showOpenDialog(main, { title: "Where should the backup go?", defaultPath: (mkdirSync(backupsFolder(), { recursive: true }), backupsFolder()), properties: ["openDirectory", "createDirectory"], buttonLabel: "Put the backup here" });
  if (chosen.canceled || !chosen.filePaths[0]) return;
  const folder = path.join(chosen.filePaths[0], `Asset Management backup ${stamp()}`);
  const result = await runCommand(["standalone-backup", folder]);
  if (!result.ok) return void dialog.showMessageBox(main, { type: "error", message: "The backup was not made.", detail: result.output || "Nothing was changed." });
  const answer = await dialog.showMessageBox(main, { type: "info", message: "Backup made.", detail: `${folder}\n\nIt holds all the records and uploaded files as they are now. Copy the whole folder somewhere safe, such as a USB drive.`, buttons: ["OK", "Show the folder"], defaultId: 0 });
  if (answer.response === 1) shell.showItemInFolder(folder);
}

/** Google's sign-in page for installed programs, and nothing else from Google. */
function isGoogleSignIn(target) {
  try {
    const url = new URL(target);
    return url.protocol === "https:" && url.host === "accounts.google.com" && url.pathname === "/o/oauth2/v2/auth";
  } catch {
    return false;
  }
}

/** Asks for the backup password in a small window of its own. Resolves to null if it is closed instead. */
function askPassword() {
  return new Promise((resolve) => {
    const prompt = new BrowserWindow({
      parent: main, modal: true, width: 460, height: 300, resizable: false, minimizable: false, maximizable: false, title: "Backup password", autoHideMenuBar: true, show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(import.meta.dirname, "ui", "password-preload.cjs") },
    });
    prompt.setMenu(null);
    let answered = false;
    const answer = (event, value) => {
      if (event.sender !== prompt.webContents) return;
      answered = true;
      ipcMain.removeListener("assetflow-password", answer);
      resolve(typeof value === "string" && value ? value : null);
      if (!prompt.isDestroyed()) prompt.close();
    };
    ipcMain.on("assetflow-password", answer);
    prompt.on("closed", () => {
      ipcMain.removeListener("assetflow-password", answer);
      if (!answered) resolve(null);
    });
    prompt.once("ready-to-show", () => prompt.show());
    void prompt.loadFile(path.join(import.meta.dirname, "ui", "password.html"));
  });
}

/** Unlocks a backup downloaded from Google Drive into a folder that File → Put a backup back… can use. */
async function unlockDriveBackup() {
  const chosen = await dialog.showOpenDialog(main, { title: "Choose the backup downloaded from Google Drive", defaultPath: app.getPath("downloads"), filters: [{ name: "Locked AssetFlow backup", extensions: ["afbackup"] }], properties: ["openFile"], buttonLabel: "Unlock" });
  if (chosen.canceled || !chosen.filePaths[0]) return;
  const file = chosen.filePaths[0];
  const password = await askPassword();
  if (!password) return;
  mkdirSync(backupsFolder(), { recursive: true });
  let folder = path.join(backupsFolder(), `Unlocked ${path.basename(file, path.extname(file))}`);
  if (existsSync(folder)) folder = `${folder} ${stamp()}`;
  const result = await runCommand(["standalone-unlock", file, folder], password);
  if (!result.ok) return void dialog.showMessageBox(main, { type: "error", message: "The backup was not unlocked.", detail: result.output || "Nothing was changed." });
  const answer = await dialog.showMessageBox(main, { type: "info", message: "Backup unlocked.", detail: `${folder}\n\nTo use it, choose File → Put a backup back… and pick this folder.`, buttons: ["OK", "Show the folder"], defaultId: 0 });
  if (answer.response === 1) shell.showItemInFolder(folder);
}

async function restoreBackup() {
  const chosen = await dialog.showOpenDialog(main, { title: "Choose the backup folder to put back", defaultPath: existsSync(backupsFolder()) ? backupsFolder() : app.getPath("documents"), properties: ["openDirectory"], buttonLabel: "Put this backup back" });
  if (chosen.canceled || !chosen.filePaths[0]) return;
  const sure = await dialog.showMessageBox(main, {
    type: "warning", message: "Replace the records with this backup?",
    detail: `${chosen.filePaths[0]}\n\nEverything entered since that backup was made will no longer be shown. What is here now is not deleted: it is kept beside the restored records and can be brought back by someone who knows the database.\n\nAssetFlow will close and open again.`,
    buttons: ["Cancel", "Replace with the backup"], defaultId: 0, cancelId: 0,
  });
  if (sure.response !== 1) return;
  main.hide();
  showSplash();
  status("Putting the backup back");
  await stopEngine();
  const result = await runCommand(["standalone-restore", chosen.filePaths[0]]);
  try {
    origin = await startEngine(status);
  } catch (error) {
    await dialog.showMessageBox({ type: "error", message: "AssetFlow could not be started again.", detail: String(error.message ?? error) });
    return quit();
  }
  await main.loadURL(origin);
  if (quitting) return;
  main.show();
  if (splash && !splash.isDestroyed()) splash.destroy();
  void dialog.showMessageBox(main, result.ok ? { type: "info", message: "The backup has been put back.", detail: result.output } : { type: "error", message: "The backup was not put back.", detail: `${result.output || ""}\n\nThe records are as they were before.`.trim() });
}

async function maintain(work) {
  if (maintenance || quitting || !origin) return;
  maintenance = true;
  setMenu();
  try {
    await work();
  } catch (error) {
    if (!quitting) await dialog.showMessageBox({ type: "error", message: "The operation could not be completed.", detail: String(error.message ?? error) });
  } finally {
    maintenance = false;
    setMenu();
  }
}

function setMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "File",
        submenu: [
          { label: "Back up the records…", enabled: !!origin && !maintenance, click: () => void maintain(backUp) },
          { label: "Put a backup back…", enabled: !!origin && !maintenance, click: () => void maintain(restoreBackup) },
          { label: "Unlock a Drive backup…", enabled: !!origin && !maintenance, click: () => void maintain(unlockDriveBackup) },
          { type: "separator" },
          { label: "Open the backups folder", click: () => (mkdirSync(backupsFolder(), { recursive: true }), void shell.openPath(backupsFolder())) },
          { label: "Open the records folder", click: () => void shell.openPath(dataDir) },
          { type: "separator" },
          { label: "Close AssetFlow", accelerator: "Alt+F4", click: () => void quit() },
        ],
      },
      { label: "View", submenu: [{ role: "reload" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }] },
      { label: "Help", submenu: [{ label: `AssetFlow ${app.getVersion()}`, enabled: false }, { label: "Works offline. Only a linked Google Drive receives backups.", enabled: false }] },
    ]),
  );
}

if (!app.requestSingleInstanceLock()) {
  app.exit(0); // it is already open: that window is brought forward instead (below)
} else {
  app.on("second-instance", () => {
    const window = main ?? splash;
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    }
  });
  app.on("window-all-closed", () => undefined); // closing is decided by quit(), which stops the engine first
  app.on("before-quit", (event) => {
    if (!quitting) {
      event.preventDefault();
      void quit();
    }
  });
  void app.whenReady().then(async () => {
    // The one rule that makes "offline" a fact and not a habit: this program's windows may load pages of this
    // program (its own files, and the application on this computer) and nothing else. A request to any other
    // address is cancelled before it leaves.
    session.defaultSession.webRequest.onBeforeRequest((details, respond) => {
      let allowed = false;
      try {
        const target = new URL(details.url);
        allowed = ["file:", "data:", "blob:", "devtools:", "chrome:", "about:"].includes(target.protocol) || ((target.protocol === "http:" || target.protocol === "ws:") && target.hostname === "127.0.0.1");
      } catch {
        allowed = false;
      }
      respond({ cancel: !allowed });
    });
    session.defaultSession.setSpellCheckerEnabled(false); // it would otherwise fetch dictionaries
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, decide) => decide(false));
    setMenu();
    showSplash();
    try {
      origin = await startEngine(status);
    } catch (error) {
      await dialog.showMessageBox({ type: "error", message: "AssetFlow could not be started.", detail: `${String(error.message ?? error)}\n\nThe full log is in ${path.join(dataDir, "logs", "standalone.log")}.` });
      return quit();
    }
    if (!quitting) {
      setMenu();
      showMain();
    }
  });
}
