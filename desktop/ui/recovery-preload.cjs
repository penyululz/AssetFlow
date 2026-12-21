const {contextBridge,ipcRenderer}=require("electron");
contextBridge.exposeInMainWorld("assetflow",{
  review:()=>ipcRenderer.invoke("assetflow-review"),
  answer:value=>ipcRenderer.send("assetflow-confirm",String(value??"")),
});

document.addEventListener("click",event=>{
  const page=event.target.closest?.("button[data-page]")?.dataset.page;
  if(event.isTrusted&&page)ipcRenderer.send("assetflow-backup-page",page);
});
