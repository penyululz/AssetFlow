"use strict";
const field=document.getElementById("password");
let sent=false;
function answer(value){
  if(sent)return;
  sent=true;
  field.value="";
  window.assetflow.answer(value);
}
document.getElementById("form").addEventListener("submit",event=>{
  event.preventDefault();
  if(field.value)answer(field.value);
});
document.getElementById("cancel").onclick=()=>answer("");
document.addEventListener("keydown",event=>{if(event.key==="Escape")answer("");});
field.focus();
