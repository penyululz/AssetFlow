"use strict";
const get=id=>document.getElementById(id);
const element=(tag,text,style="")=>{
  const node=document.createElement(tag);
  node.textContent=text;
  node.className=style;
  return node;
};
const date=value=>new Date(value).toLocaleString("en-GB",{dateStyle:"medium",timeStyle:"short"});
const size=bytes=>bytes>=1048576?(bytes/1048576).toLocaleString("en",{maximumFractionDigits:1})+" MB":bytes.toLocaleString()+" bytes";
let answered=false;
function answer(value=""){
  if(answered)return;
  answered=true;
  window.assetflow.answer(value);
}
get("cancel").onclick=()=>answer();
document.addEventListener("keydown",event=>{if(event.key==="Escape")answer();});
function screen(title,subtitle,heading,note,tip,style=""){
  document.querySelector("h1").textContent=title;
  get("subtitle").textContent=subtitle;
  get("heading").textContent=heading;
  get("note").textContent=note;
  get("tip").textContent=tip;
  document.querySelector(".notice").className="notice "+style;
  for(const id of ["facts","fields","actions"])get(id).replaceChildren();
}
function fact(name,value,style=""){
  const row=document.createElement("div");
  const dd=element("dd",String(value),style);
  row.append(element("dt",name),dd);
  get("facts").append(row);
  return dd;
}
function field(text,control){
  const label=element("label",text);
  label.append(control);
  get("fields").append(label);
}
function button(text,action="",style=""){
  const b=element("button",text,style);
  b.type="button";
  b.onclick=typeof action==="function"?action:()=>answer(action);
  get("actions").append(b);
  return b;
}
// This preview cannot replace records. Only a completed host test can open replacement review.
function preview(copy,index){
  screen("Restore a backup","Attention required","Restore from a backup","What happens next",
    "Testing a backup never changes your current records.");
  document.querySelector("main").classList.add("preview");
  fact("Selected",date(copy.madeAt));
  fact("Integrity","Verified","ok");
  fact("Backup size",size(copy.bytes));
  const notice=element("div","","notice success");
  const message=element("div");
  message.append(element("strong","Testing changes nothing"),
    element("p","Your current records stay as they are. If you replace them later, AssetFlow makes and checks a safety copy first."));
  notice.append(element("span","","icon"),message);
  get("fields").append(notice);
  button("Test this backup","recent-"+index,"primary");
  button("Cancel").focus();
}
function pick(copies){
  screen("Choose a backup","Choose which copy to test. Your current records stay available.","Recovery source",
    "Recover on a new computer","You can also open an encrypted .afbackup file. Keep the original backup password ready.");
  if(copies.length){
    const bytes=fact("Size",size(copies[0].bytes));
    fact("File check","Verified","ok");
    fact("Location","Local backup folder");
    const select=document.createElement("select");
    copies.forEach((copy,i)=>select.add(new Option(date(copy.madeAt),String(i))));
    select.onchange=()=>{bytes.textContent=size(copies[select.selectedIndex].bytes);};
    field("Backup",select);
    button("Test selected copy",()=>preview(copies[select.selectedIndex],select.selectedIndex),"primary");
  }else fact("Recent copies","None verified on this PC");
  button("Choose a backup folder","folder",copies.length?"":"primary");
  button("Open a file instead","file");
  button("Cancel").focus();
}
function confirmReplacement(report){
  screen("Replace current records?","Changes made after the selected backup will be lost. Drive uploads will pause.",
    "Final review","Plan for downtime","Save your work. AssetFlow will close and verify a safety copy before replacing the current records.","warning");
  fact("Workspace",report.name);
  fact("Selected backup",date(report.madeAt));
  fact("Test restore","Passed","ok");
  fact("Current records",report.current.sites+" sites · "+report.current.items+" items · "+report.current.uploads+" uploads");
  fact("Current data safety copy","Required before replacement");
  const input=document.createElement("input");
  input.autocomplete="off";
  input.spellcheck=false;
  field("Workspace name",input);
  get("fields").append(element("p","Type the workspace name exactly to confirm."));
  button("Cancel");
  const replace=button("Replace current records",()=>{
    if(input.value&&input.value===report.name)answer(input.value);
  },"danger");
  replace.disabled=true;
  input.oninput=()=>{replace.disabled=!input.value||input.value!==report.name;};
  input.focus();
}
function display(report){
  switch(report.mode){
    case "pick": return pick(report.copies);
    case "file":
      screen("Open a backup file","Choose an encrypted .afbackup file from this device. Google sign-in is not required.",
        "Local backup file","Use the original backup password","A successful unlock creates a new local folder. Test its contents before replacing any records.");
      fact("Selected file",report.name);
      fact("Size",size(report.bytes));
      fact("Format","AssetFlow · .afbackup");
      fact("Source","This computer");
      button("Check and unlock","unlock","primary").focus();
      button("Choose another source","choose");
      button("Cancel");
      break;
    case "wrong":
      screen("Check your backup password","The file could not be unlocked. Your current records did not change.","Unlock failed",
        "Check your password","Use the backup password for this copy. If the file is damaged or storage is full, check the file and free space before retrying.","warning");
      fact("File",report.name);
      fact("Recovery","Stopped","stop");
      button("Try another password","retry","primary").focus();
      button("Choose another backup","choose");
      button("Cancel");
      break;
    case "failed":
      screen("Restore stopped","This backup did not pass the recovery checks. The original workspace is still in place.",
        "Current records protected","Do not use this copy","Keep it for review. Check the backup version, file contents and free space or choose another backup.","warning");
      fact("Recovery","Stopped","stop");
      fact("Original workspace","Unchanged");
      button("Choose another backup","choose","primary").focus();
      button("Cancel");
      break;
    case "done":
      screen("Restore complete","The restored workspace is ready for review on this computer.","Recovery complete",
        "Review the backup connection","Check the destination before resuming automatic uploads. Keep the safety copy until you finish checking the restored records.","success");
      fact("Selected backup",date(report.madeAt));
      fact("Data check","Passed","ok");
      fact("Files",report.files+" verified");
      fact("Google Drive uploads","Paused for review");
      fact("Safety copy","Retained");
      if(report.detail)get("fields").append(element("p",report.detail));
      button("Return to workspace","","primary").focus();
      break;
    case "test":
      screen("Test restore passed","The test workspace opened and its contents matched the backup manifest.",
        "Test results","The test is complete","You can stop here. Continue to replacement only if you intend to replace the current workspace with this backup.","success");
      fact("Backup made",date(report.madeAt));
      fact("Database","Verified","ok");
      fact("Sites",report.sites);
      fact("Assets",report.items+" matched");
      fact("Attachments",report.files+" verified · "+size(report.bytes));
      fact("Live workspace","Unchanged");
      button("Finish test","","primary").focus();
      button("Review replacement",()=>confirmReplacement(report));
      break;
    default: throw Error("Unknown recovery screen");
  }
}
window.assetflow.review().then(display).catch(()=>{
  screen("Recovery unavailable","Close this window and try again.","Review unavailable","Check this computer","No replacement was requested.","warning");
  button("Close").focus();
});
