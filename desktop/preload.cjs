// The only things the launcher's page can ask the launcher to do. It has no other access to the computer.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("launcher", {
  state: () => ipcRenderer.invoke("state"),
  openLocal: () => ipcRenderer.invoke("open-local"),
  trustLocal: () => ipcRenderer.invoke("trust-local"),
  saveCertificate: () => ipcRenderer.invoke("save-certificate"),
  admin: (command) => ipcRenderer.invoke("admin", command),
  discover: () => ipcRenderer.invoke("discover"),
  chooseCertificate: () => ipcRenderer.invoke("choose-certificate"),
  check: (url) => ipcRenderer.invoke("check", url),
  openRemote: (url) => ipcRenderer.invoke("open-remote", url),
  trust: () => ipcRenderer.invoke("trust"),
  openBrowser: (url) => ipcRenderer.invoke("open-browser", url),
  guide: (name) => ipcRenderer.invoke("guide", name),
});
