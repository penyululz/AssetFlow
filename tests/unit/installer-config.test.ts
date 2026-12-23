import { productName } from "../../lib/edition/product";
import {test,expect} from "vitest";
import {readFileSync} from "node:fs";
const text=(file:string)=>readFileSync(file,"utf8");
test("host version matches both lockfiles and includes service-aware hooks",()=>{
  for(const root of ["","desktop/"]){
    const p=JSON.parse(text(root+"package.json")), lock=JSON.parse(text(root+"package-lock.json"));
    expect(p.version).toBe("3.4.0");
    expect(lock.version).toBe(p.version);
    expect(lock.packages[""].version).toBe(p.version);
  }
  expect(JSON.parse(text("desktop/package.json")).build.nsis.include).toBe("build/installer.nsh");
  expect(JSON.parse(text("desktop/package.json")).build.nsis.artifactName)
    .toBe("AssetFlow-" + productName + "-Setup-${version}.exe");
  const script=text("desktop/build/installer.nsh");
  expect(script).toContain("customInit");
  if (String(productName) === "Community") expect(script).not.toMatch(/Stop-Service|sc\.exe/);
  for (const macro of ["recordsInit", "recordsInstalled", "recordsUninstalled"]) expect(script).toContain("!insertmacro " + macro);
  const records = text("desktop/build/records.nsh");
  expect(records).toMatch(/recordsUninstalled\s+\$\{IfNot\} \$\{isUpdated\}/);
  expect(records).not.toMatch(/^\s*(RMDir|Delete)\s/im);
  expect(JSON.parse(text("desktop/package.json")).build.files).toContain("previous.mjs");
  expect(script).toContain("Abort");
  // The one thing it may delete is its own Start menu shortcut. Records and other files are never deleted.
  expect(script.replace(/^  Delete "\$SMPROGRAMS\\AssetFlow Host\.lnk"\r?$/m,"")).not.toMatch(/^\s*(RMDir|Delete)\s/im);
});
test("the installer says which stage it is on, and what to do when it ends",()=>{
  const progress=text("desktop/build/progress.nsh"), script=text("desktop/build/installer.nsh");
  // The template prints nothing while it copies, which takes minutes. Every stage is named instead.
  for(const n of [1,2,3])expect(progress+script).toContain("Step "+n+" of 3");
  expect(progress).toMatch(/several minutes/);
  expect(progress).toContain("!macro customFiles_x64");
  expect(progress).toContain("MUI_FINISHPAGE_TEXT");
  for(const macro of ["progressPage","progressInit","progressFinishing"])expect(script).toContain("!insertmacro "+macro);
  if(String(productName)!=="Community"){
    // Stopping the service can take a minute, before any installer window exists.
    expect(script.indexOf("Banner::show")).toBeGreaterThan(0);
    expect(script.indexOf("Banner::show")).toBeLessThan(script.indexOf("WaitForStatus"));
    expect(script.indexOf("Banner::destroy")).toBeGreaterThan(script.indexOf("WaitForStatus"));
  }
});
test("installed desktop checks for a service before starting any standalone workspace",()=>{
  const entry=text("desktop/standalone.mjs");
  expect(entry.indexOf("await chooseWorkspace(")).toBeGreaterThan(0);
  expect(entry.indexOf("await chooseWorkspace(")).toBeLessThan(entry.lastIndexOf("origin = await startEngine"));
  const edition = text("desktop/edition.mjs");
  if (String(productName) === "Community") {
    expect(edition).not.toMatch(/--host|AssetFlowHost|host-window|openExternal/);
    expect(text("engine/standalone.ts")).toContain("moved-to-host.json");
  } else expect(edition).toContain("moved-to-host.json");
});
