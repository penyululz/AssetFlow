/**
 * The Asset Management launcher.
 *
 * On a host computer it shows where the host can be reached and opens it. On any other Windows computer it
 * finds a host on the network (or takes an address), checks it against the host's public certificate, and
 * opens it. It can also set this computer up as a host, which Windows asks an administrator to approve.
 *
 * Closing the launcher stops nothing: a host is run by Windows services, not by this window.
 */
import { app, BrowserWindow, dialog, ipcMain, session, shell } from "electron";
import { copyFileSync, existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { discover } from "./lib/discover.mjs";
import { appDir, localHost, runElevated } from "./lib/host.mjs";
import { checkHost, installTrust, readAuthority, trustInstalled, validateChain } from "./lib/trust.mjs";

const development = !app.isPackaged;
const here = import.meta.dirname;
let main = null;
/** The authority the person has chosen to recognise hosts by, in this run of the launcher. */
let authority = null;
let authorityFile = null;

function createMain() {
  main = new BrowserWindow({
    width: 920, height: 720, minWidth: 420, minHeight: 520, title: "Asset Management", autoHideMenuBar: true, backgroundColor: "#f4f6f8",
    webPreferences: { preload: path.join(here, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  // The launcher's own page is a local file and goes nowhere else.
  main.webContents.on("will-navigate", (event) => event.preventDefault());
  main.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  void main.loadFile(path.join(here, "ui", "index.html"));
}

/**
 * Opens a host in a window of its own. The window trusts exactly one authority: the one given. A certificate
 * from anyone else, or for another address, is refused as it would be in any browser.
 */
function openHost(url, trusted) {
  const origin = new URL(url).origin;
  const hostSession = session.fromPartition(`host:${trusted.fingerprint}`, { cache: true });
  hostSession.setCertificateVerifyProc((request, callback) => {
    // Every connection this window makes, the first and every later one, is decided here, by the chosen authority
    // alone. What Windows or Chromium think of the certificate is not asked: a certificate they accept from some
    // other authority is refused, and the host's own is accepted without being installed anywhere.
    const chain = [];
    for (let certificate = request.certificate; certificate && chain.length < 6; certificate = certificate.issuerCert) {
      chain.push(certificate.data);
      if (!certificate.issuerCert || certificate.issuerCert.fingerprint === certificate.fingerprint) break;
    }
    // Two conditions, both on this very connection:
    //  1. Chromium's own full validation has passed (which it only does once the person has chosen to trust the
    //     host's authority on this computer), and
    //  2. the certificate comes from the ONE authority chosen for this window, not merely from any trusted one.
    // The launcher's own checks are a pin on top of the browser's validation, never a replacement for it.
    const decided = validateChain(chain, trusted, request.hostname);
    if (!decided.ok || request.errorCode !== 0) return callback(-2);
    callback(-3); // keep Chromium's verdict
  });  hostSession.setPermissionRequestHandler((_contents, permission, allow) => allow(permission === "media" || permission === "clipboard-sanitized-write"));
  const window = new BrowserWindow({ width: 1280, height: 860, minWidth: 360, minHeight: 480, title: "Asset Management", autoHideMenuBar: true, webPreferences: { session: hostSession, contextIsolation: true, nodeIntegration: false, sandbox: true } });
  // The window stays on the host. A link to anywhere else opens in the person's own browser.
  const stay = (target) => {
    try {
      return new URL(target).origin === origin;
    } catch {
      return false;
    }
  };
  window.webContents.on("will-navigate", (event, target) => {
    if (!stay(target)) {
      event.preventDefault();
      if (/^https?:/i.test(target)) void shell.openExternal(target);
    }
  });
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    if (stay(target)) return { action: "allow" };
    if (/^https?:/i.test(target)) void shell.openExternal(target);
    return { action: "deny" };
  });
  void window.loadURL(url).catch(() => {
    void dialog.showMessageBox(window, { type: "error", message: "Asset Management could not be opened.", detail: "The host did not answer, or could not prove it is the right host. Check that it is on and that this device is on the same network." });
  });
}

/** Whether anything accepts a connection on a port of this computer. */
const listening = (port) =>
  new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port: Number(port) });
    const done = (answer) => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(2500, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });

const describe = (found) => ({ subject: found.subject, fingerprint: found.fingerprint, validTo: found.validTo });

ipcMain.handle("state", async () => {
  const host = localHost();
  let local = null;
  if (host?.certificate) {
    try {
      local = readAuthority(host.certificate);
    } catch {
      local = null;
    }
  }
  return { host, hostCertificate: local ? describe(local) : null, authority: authority ? { ...describe(authority), file: authorityFile, installed: await trustInstalled(authority) } : null, development, version: app.getVersion() };
});
ipcMain.handle("trust-local", async () => {
  const host = localHost();
  return host?.certificate ? installTrust(host.certificate) : { ok: false, reason: "The certificate is not available until the host has started once." };
});
ipcMain.handle("open-local", async () => {
  const host = localHost();
  if (!host?.certificate) return { ok: false, reason: "This computer's host is not running yet. If it has just been set up, wait a minute and try again." };
  const local = readAuthority(host.certificate);
  // Nothing listening: the services are stopped or were removed. Said as that, with what to do, not as a certificate problem.
  if (!(await listening(new URL(host.local).port))) return { ok: false, reason: "This computer's host is not running. Open \"Looking after this host\" below and choose \"Repair or update the host's services\". If you chose \"Stop being a host\", that is also how to make it a host again: its records are still here." };
  if (!(await trustInstalled(local))) return { ok: false, needsTrust: true, reason: "Before it can be opened here, this computer has to trust the host's certificate. Press \"Trust this host's certificate\" below; Windows will ask you to confirm. This is done once." };
  openHost(host.local, local);
  return { ok: true };
});
ipcMain.handle("save-certificate", async () => {
  const host = localHost();
  if (!host?.certificate) return { ok: false, reason: "The certificate is not available until the host has started once." };
  const chosen = await dialog.showSaveDialog(main, { title: "Save the certificate for other devices", defaultPath: "asset-management-ca.crt", filters: [{ name: "Certificate", extensions: ["crt"] }] });
  if (chosen.canceled || !chosen.filePath) return { ok: false, reason: "" };
  copyFileSync(host.certificate, chosen.filePath);
  return { ok: true, file: chosen.filePath };
});
ipcMain.handle("admin", async (_event, command) => {
  // Only these, exactly: the page cannot ask for anything else to be run as an administrator.
  const allowed = { install: ["install"], uninstall: ["uninstall"], backup: ["backup"] };
  if (!Object.hasOwn(allowed, command)) return { ok: false, output: "That is not something the launcher can do." };
  return runElevated(appDir(process.resourcesPath, development), allowed[command]);
});
ipcMain.handle("discover", () => discover(3000));
ipcMain.handle("choose-certificate", async () => {
  const chosen = await dialog.showOpenDialog(main, { title: "Choose the host's certificate", properties: ["openFile"], filters: [{ name: "Certificate", extensions: ["crt", "cer", "pem"] }] });
  if (chosen.canceled || !chosen.filePaths[0]) return { ok: false, reason: "" };
  try {
    authority = readAuthority(chosen.filePaths[0]);
    authorityFile = chosen.filePaths[0];
    return { ok: true, authority: { ...describe(authority), file: authorityFile, installed: await trustInstalled(authority) } };
  } catch (error) {
    return { ok: false, reason: error.message };
  }
});
ipcMain.handle("check", async (_event, url) => (authority ? checkHost(String(url), authority) : { ok: false, reason: "Choose the host's certificate first." }));
ipcMain.handle("open-remote", async (_event, url) => {
  if (!authority) return { ok: false, reason: "Choose the host's certificate first." };
  if (!(await trustInstalled(authority))) return { ok: false, reason: "Before the host can be opened, this computer has to trust its certificate. Press \"Trust this certificate on this computer\"; Windows will ask you to confirm." };
  const checked = await checkHost(String(url), authority);
  if (checked.ok) openHost(String(url), authority);
  return checked;
});
ipcMain.handle("trust", async () => (authority && authorityFile ? installTrust(authorityFile) : { ok: false, reason: "Choose the host's certificate first." }));
ipcMain.handle("open-browser", async (_event, url) => {
  if (!authority) return { ok: false, reason: "Choose the host's certificate first." };
  const checked = await checkHost(String(url), authority);
  if (checked.ok) await shell.openExternal(String(url));
  return checked;
});
ipcMain.handle("guide", (_event, name) => {
  const file = path.join(development ? path.resolve(here, "..", "docs", "guides") : path.join(process.resourcesPath, "guides"), `${String(name).replace(/[^a-z-]/g, "")}.html`);
  if (existsSync(file)) void shell.openPath(file);
  return existsSync(file);
});

app.whenReady().then(createMain);
app.on("window-all-closed", () => app.quit()); // the host itself is run by Windows services and carries on
