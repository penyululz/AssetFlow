// The password window's one way out: the typed password, sent to the window that asked for it.
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("assetflow", { answer: (value) => ipcRenderer.send("assetflow-password", String(value ?? "")) });

document.addEventListener("click",event=>{
  const page=event.target.closest?.("button[data-page]")?.dataset.page;
  if(event.isTrusted&&page)ipcRenderer.send("assetflow-backup-page",page);
});
