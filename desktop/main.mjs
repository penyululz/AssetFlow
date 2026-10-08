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
import { X509Certificate } from "node:crypto";
import { copyFileSync, existsSync } from "node:fs";
import path from "node:path";
import { discover } from "./lib/discover.mjs";
import { appDir, localHost, runElevated } from "./lib/host.mjs";
import { checkHost, installTrust, issuedBy, readAuthority, trustInstalled } from "./lib/trust.mjs";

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
    if (request.verificationResult === "net::OK") return callback(0);
    // Chromium's only objection may be that it does not know the authority. Any other fault (wrong name, expired) stands.
    if (request.verificationResult !== "net::ERR_CERT_AUTHORITY_INVALID") return callback(-2);
    const chain = [];
    for (let certificate = request.certificate; certificate && chain.length < 6; certificate = certificate.issuerCert) {
      chain.push(certificate.data);
      if (certificate.issuerCert && certificate.issuerCert.fingerprint === certificate.fingerprint) break;
    }
    // The name on the certificate must also be the name asked for.
    let named = false;
    try {
      const leaf = new X509Certificate(request.certificate.data);
      named = /^[\d.]+$/.test(request.hostname) ? leaf.checkIP(request.hostname) !== undefined : leaf.checkHost(request.hostname) !== undefined;
    } catch {
      named = false;
    }
    callback(named && issuedBy(chain, trusted) ? 0 : -2);
  });
  hostSession.setPermissionRequestHandler((_contents, permission, allow) => allow(permission === "media" || permission === "clipboard-sanitized-write"));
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
ipcMain.handle("open-local", () => {
  const host = localHost();
  if (!host?.certificate) return { ok: false, reason: "This computer's host is not running yet. If it has just been set up, wait a minute and try again." };
  openHost(host.local, readAuthority(host.certificate));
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
