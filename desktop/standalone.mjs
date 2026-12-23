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
import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session, shell } from "electron";
import { extraMenu, openFromPage, chooseWorkspace, openUtility } from "./edition.mjs";
import { askAboutPrevious } from "./previous.mjs";
import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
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

// Serve only the bundled dialog resources, without granting access to file URLs.
protocol.registerSchemesAsPrivileged([{ scheme: "assetflow", privileges: { standard: true, secure: true } }]);
const splashURL = "assetflow://ui/starting.html";
const passwordURL = "assetflow://ui/password.html";
const recoveryURL="assetflow://ui/recovery.html";
const resources = new Map([
  ["assetflow://ui/recovery.css",["recovery.css","text/css"]],
  ...["gear.svg","archive.svg","key.svg","warning.svg","check.svg","info.svg","logo.png"].map(file=>
    ["assetflow://ui/public/branding/assetflow-ui/"+file,["public/branding/assetflow-ui/"+file,file.endsWith(".png")?"image/png":"image/svg+xml"]]),
  ...["MonaSans-Regular.woff2","MonaSans-SemiBold.woff2"].map(file=>
    ["assetflow://ui/public/fonts/mona-sans/"+file,["public/fonts/mona-sans/"+file,"font/woff2"]]),
  [recoveryURL,["recovery.html","text/html"]],
  ["assetflow://ui/recovery.js",["recovery.js","text/javascript"]],
  [splashURL, ["starting.html", "text/html"]],
  [passwordURL, ["password.html", "text/html"]],
  ["assetflow://ui/password.js", ["password.js", "text/javascript"]],
]);

function loadDialog(window, url) {
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  void window.loadURL(url);
}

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
          if (line.startsWith("READY ")) {
            const address = line.slice(6).trim();
            if (/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(address)) resolve(address);
            else reject(new Error("The local engine returned an unexpected address."));
          }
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
    let stdout = "";
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {stdout+=chunk;output+=chunk;});
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", (error) => resolve({ ok: false, output: error.message }));
    child.on("close", (code) => resolve({ ok: code === 0, output: output.trim(),stdout:stdout.trim() }));
  });
}

function showSplash() {
  splash = new BrowserWindow({ width: 460, height: 260, resizable: false, minimizable: false, maximizable: false, title: "AssetFlow", autoHideMenuBar: true, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  splash.setMenu(null);
  loadDialog(splash, splashURL);
  splash.on("closed", () => {
    splash = null;
    // Closed while still starting: the person has changed their mind.
    if (!main && !quitting) void quit();
  });
}
const status = (text) => {
  if (splash && !splash.isDestroyed()) void splash.webContents.executeJavaScript(`document.getElementById("status").textContent = ${JSON.stringify(text)}`).catch(() => undefined);
};

function restrictNavigation(window) {
  const stay = (target) => {
    try {
      const url = new URL(target);
      return url.protocol === "http:" && url.origin === origin && !url.username && !url.password;
    } catch {
      return false;
    }
  };
  // The window shows the application and nothing else. A link to anywhere else goes nowhere: there is no
  // "anywhere else" for an offline program.
  window.webContents.on("will-navigate", (event, target) => {
    if (!stay(target)) event.preventDefault();
  });
  window.webContents.on("did-create-window", restrictNavigation);
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (window === main && openFromPage(url, { development, install, origin })) return { action: "deny" };
    if (stay(url)) return { action: "allow" };
    // The one exception: Google's sign-in page, when linking Google Drive under Settings. It opens in the
    // computer's own browser, never in this window, so this window's network lock stays as it is.
    if (window === main && isGoogleSignIn(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
}

function showMain() {
  if (quitting) return;
  main = new BrowserWindow({ width: 1320, height: 880, minWidth: 360, minHeight: 480, title: "AssetFlow", autoHideMenuBar: false, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  restrictNavigation(main);
  main.once("ready-to-show", () => {
    main.show();
    if (splash && !splash.isDestroyed()) splash.destroy();
  });
  main.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    void quit();
  });
  // A window that goes away without being asked to close must not leave the program and its database running unseen.
  main.on("closed", () => void quit());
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
  const answer = await dialog.showMessageBox(main, { type: "info", message: "Backup made.", detail: `${folder}\n\nIt holds all the records and uploaded files as they are now. Copy the whole folder somewhere safe, such as a USB drive.`, buttons: ["OK", "Show the folder","Test restore"], defaultId: 0 });
  if (answer.response === 1) shell.showItemInFolder(folder);
  if (answer.response === 2) await restoreBackup(folder);
}

/** Google's sign-in page for installed programs, and nothing else from Google. */
function isGoogleSignIn(target) {
  try {
    const url = new URL(target);
    return url.protocol === "https:" && !url.username && !url.password && url.host === "accounts.google.com" && url.pathname === "/o/oauth2/v2/auth";
  } catch {
    return false;
  }
}

/** A shortcut cancels the modal and opens one known page in the main window. */
function backupShortcuts(prompt,url){
  const pages=new Map([["overview","/settings?backups=overview"],["history","/settings?backups=history"],
    ["options","/settings?backups=options"],["settings","/settings?view=local"]]);
  const navigate=(event,key)=>{
    const target=pages.get(key);
    const frame=event.senderFrame;
    if(!target||!origin||quitting||!frame||prompt.isDestroyed()||event.sender!==prompt.webContents||
      frame!==prompt.webContents.mainFrame||frame.url!==url)return;
    prompt.close();
    void main.loadURL(new URL(target,origin).href);
  };
  ipcMain.on("assetflow-backup-page",navigate);
  prompt.once("closed",()=>ipcMain.removeListener("assetflow-backup-page",navigate));
}

/** Asks for the backup password in a small window of its own. Resolves to null if it is closed instead. */
function askPassword() {
  return new Promise((resolve) => {
    const prompt = new BrowserWindow({
      parent: main, modal: true, width: 1440, height: 960, resizable: true, minimizable: false, maximizable: false, title: "Backup password", autoHideMenuBar: true, show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(import.meta.dirname, "ui", "password-preload.cjs") },
    });
    prompt.setMenu(null);
    let answered = false;
    const answer = (event, value) => {
      if (prompt.isDestroyed() || event.sender !== prompt.webContents || typeof value !== "string") return;
      const frame = event.senderFrame;
      if (!frame || frame !== prompt.webContents.mainFrame || frame.url !== passwordURL) return;
      answered = true;
      ipcMain.removeListener("assetflow-password", answer);
      resolve(value || null);
      if (!prompt.isDestroyed()) prompt.close();
    };
    ipcMain.on("assetflow-password", answer);
    prompt.on("closed", () => {
      ipcMain.removeListener("assetflow-password", answer);
      if (!answered) resolve(null);
    });
    prompt.once("ready-to-show", () => prompt.show());
    backupShortcuts(prompt,passwordURL);
    loadDialog(prompt, passwordURL);
  });
}

/** Only the main process keeps paths, private recovery receipts and command arguments. */
function recoveryDialog(model,allowed){
  return new Promise((resolve,reject)=>{
    const prompt=new BrowserWindow({parent:main,modal:true,width:1440,height:960,title:"Backup recovery",show:false,
      webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,preload:path.join(import.meta.dirname,"ui","recovery-preload.cjs")}});
    prompt.setMenu(null);
    const trusted=event=>!prompt.isDestroyed() && event.sender===prompt.webContents &&
      event.senderFrame===prompt.webContents.mainFrame && event.senderFrame.url===recoveryURL;
    let result=null;
    const answer=(event,value)=>{
      if(!trusted(event)||result!==null)return;
      result=typeof value==="string"&&allowed.includes(value)?value:"";
      prompt.close();
    };
    ipcMain.handle("assetflow-review",event=>{
      if(!trusted(event))throw Error("The local review is closed.");
      return model;
    });
    ipcMain.on("assetflow-confirm",answer);
    prompt.on("closed",()=>{
      ipcMain.removeHandler("assetflow-review");
      ipcMain.removeListener("assetflow-confirm",answer);
      resolve(result||null);
    });
    prompt.once("ready-to-show",()=>prompt.show());
    prompt.webContents.once("did-fail-load",()=>{
      reject(Error("The recovery window could not open."));
      prompt.close();
    });
    backupShortcuts(prompt,recoveryURL);
    loadDialog(prompt,recoveryURL);
  });
}

async function unlockDriveBackup(){
  const chosen=await dialog.showOpenDialog(main,{title:"Choose the backup downloaded from Google Drive",defaultPath:app.getPath("downloads"),
    filters:[{name:"Locked AssetFlow backup",extensions:["afbackup"]}],properties:["openFile"],buttonLabel:"Review file"});
  if(chosen.canceled||!chosen.filePaths[0])return;
  const file=chosen.filePaths[0];
  const summary={name:path.basename(file),bytes:statSync(file).size};
  let choice=await recoveryDialog({mode:"file",...summary},["unlock","choose"]);
  while(choice==="unlock"||choice==="retry"){
    const password=await askPassword();
    if(!password)return;
    mkdirSync(backupsFolder(),{recursive:true});
    let folder=path.join(backupsFolder(),"Unlocked "+path.basename(file,path.extname(file)));
    if(existsSync(folder))folder+=" "+stamp();
    const result=await runCommand(["standalone-unlock",file,folder],password);
    if(!result.ok){
      choice=await recoveryDialog({mode:"wrong",...summary},["retry","choose"]);
      continue;
    }
    const answer=await dialog.showMessageBox(main,{type:"info",message:"Backup unlocked.",
      detail:folder+"\n\nChoose Test restore to check this folder in a separate workspace.",
      buttons:["OK","Show the folder","Test restore"],defaultId:0});
    if(answer.response===1)shell.showItemInFolder(folder);
    if(answer.response===2)await restoreBackup(folder);
    return;
  }
  if(choice==="choose")await restoreBackup();
}

async function chooseBackup(){
  const history=await runCommand(["standalone-recent"]);
  const recent=history.ok?JSON.parse(history.stdout):[];
  const copies=recent.map(({madeAt,bytes})=>({madeAt,bytes}));
  const choices=copies.map((_,i)=>"recent-"+i);
  const choice=await recoveryDialog({mode:"pick",copies},["folder","file",...choices]);
  if(!choice)return;
  if(choice==="file"){await unlockDriveBackup();return;}
  if(choice!=="folder")return recent[choices.indexOf(choice)]?.folder;
  const chosen=await dialog.showOpenDialog(main,{title:"Choose a local backup or an unlocked Drive folder",
    defaultPath:existsSync(backupsFolder())?backupsFolder():app.getPath("documents"),properties:["openDirectory"],buttonLabel:"Test this backup"});
  return chosen.canceled?undefined:chosen.filePaths[0];
}

/** The answer is the last line: testing an older backup first upgrades the test copy, and says so above it. */
function reviewAnswer(tested){
  try{return tested.ok?JSON.parse(tested.stdout.trim().split(/\r?\n/).at(-1)):null;}
  catch{return null;}
}

async function restoreBackup(selected){
  const folder=selected??await chooseBackup();
  if(!folder)return;
  main.setProgressBar(2);
  const tested=await runCommand(["standalone-review",folder]);
  main.setProgressBar(-1);
  const report=reviewAnswer(tested);
  if(!report){
    if(await recoveryDialog({mode:"failed"},["choose"])==="choose")await restoreBackup();
    return;
  }
  const {madeAt,current,sites,items,files,bytes}=report;
  const name=await recoveryDialog({mode:"test",name:report.name,madeAt,sites,items,files,bytes,
    current:{sites:current.sites,items:current.items,uploads:current.uploads}},[report.name]);
  if(!name)return;
  main.hide();
  showSplash();
  status("Making a safety copy and restoring records");
  await stopEngine();
  const result=await runCommand(["standalone-restore",folder],JSON.stringify({name,receipt:report.receipt}));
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
  if(result.ok)await recoveryDialog({mode:"done",madeAt,files,detail:result.output},[]);
  else await dialog.showMessageBox(main,{type:"error",message:"The backup was not put back.",detail:result.output||"Check the current workspace before trying again."});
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
          { label: "Test or restore a backup…", enabled: !!origin && !maintenance, click: () => void maintain(restoreBackup) },
          { label: "Unlock a Drive backup…", enabled: !!origin && !maintenance, click: () => void maintain(unlockDriveBackup) },
          { type: "separator" },
          { label: "Backup history and schedule…", enabled: !!origin && !maintenance, click: () => void main.loadURL(new URL("/settings?backups=history#settings-google",origin).href) },
          { label: "Open the backups folder", click: () => (mkdirSync(backupsFolder(), { recursive: true }), void shell.openPath(backupsFolder())) },
          { label: "Open the records folder", click: () => void shell.openPath(dataDir) },
          { type: "separator" },
          { label: "Close AssetFlow", accelerator: "Alt+F4", click: () => void quit() },
        ],
      },
      ...extraMenu({ development, install }),
      { label: "View", submenu: [{ role: "reload" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }] },
      { label: "Help", submenu: [{ label: `AssetFlow ${app.getVersion()}`, enabled: false }, { label: "Works offline. Only a linked Google Drive receives backups.", enabled: false }] },
    ]),
  );
}

if (openUtility(install)) {
  // The utility owns this process.
} else if (!app.requestSingleInstanceLock()) {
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
    protocol.handle("assetflow", ({ url, method }) => {
      const resource = resources.get(url);
      if (!resource || method !== "GET") return new Response(null, { status: 404 });
      const [file, type] = resource;
      const base=file.startsWith("public/")?install:path.join(import.meta.dirname,"ui");
      return new Response(readFileSync(path.join(base,file)), {
        headers: { "Content-Type": type.startsWith("text/") ? type + "; charset=utf-8" : type, "X-Content-Type-Options": "nosniff" },
      });
    });
    // The one rule that makes "offline" a fact and not a habit: this program's windows may load pages of this
    // program (its own files, and the application on this computer) and nothing else. A request to any other
    // address is cancelled before it leaves.
    session.defaultSession.webRequest.onBeforeRequest((details, respond) => {
      let allowed = false;
      try {
        const target = new URL(details.url);
        allowed = resources.has(details.url) || ["data:", "blob:", "devtools:", "chrome:", "about:"].includes(target.protocol)
          || (origin !== null && (target.origin === origin || target.origin === origin.replace("http:", "ws:")));
      } catch {
        allowed = false;
      }
      respond({ cancel: !allowed });
    });
    session.defaultSession.setSpellCheckerEnabled(false); // it would otherwise fetch dictionaries
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, decide) => decide(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    session.defaultSession.webRequest.onHeadersReceived((details, respond) => {
      const headers = details.responseHeaders ?? {};
      // Next bootstraps the page with inline scripts. Preserve stricter policies on file previews.
      if (details.resourceType === "mainFrame" && new URL(details.url).origin === origin &&
          !Object.keys(headers).some((key) => key.toLowerCase() === "content-security-policy")) {
        headers["Content-Security-Policy"] = [
          "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        ];
      }
      respond({ responseHeaders: headers });
    });
    let earlierBackup = null;
    try {
      if(!await chooseWorkspace({ development, install, dataDir }))return quit();
      // A packaged program with its own folder only: never a test or development workspace.
      if (!development && !process.env.AM_DATA_DIR) earlierBackup = await askAboutPrevious({ dialog, install, dataDir, backups: backupsFolder() });
      if (earlierBackup === "cancel") return quit();
      setMenu();
      showSplash();
      origin = await startEngine(status);
    } catch (error) {
      await dialog.showMessageBox({ type: "error", message: "AssetFlow could not be started.", detail: `${String(error.message ?? error)}\n\nThe full log is in ${path.join(dataDir, "logs", "standalone.log")}.` });
      return quit();
    }
    if (!quitting) {
      setMenu();
      showMain();
      if (earlierBackup) void maintain(() => restoreBackup(earlierBackup));
    }
  });
}
