import { productName } from "../../lib/edition/product";
import {test,expect} from "vitest";
import {readFileSync} from "node:fs";
const text=(file:string)=>readFileSync(file,"utf8");
test("host beta version matches both lockfiles and includes service-aware hooks",()=>{
  for(const root of ["","desktop/"]){
    const p=JSON.parse(text(root+"package.json")), lock=JSON.parse(text(root+"package-lock.json"));
    expect(p.version).toBe("3.4.0-beta.1");
    expect(lock.version).toBe(p.version);
    expect(lock.packages[""].version).toBe(p.version);
  }
  expect(JSON.parse(text("desktop/package.json")).build.nsis.include).toBe("build/installer.nsh");
  expect(JSON.parse(text("desktop/package.json")).build.nsis.artifactName)
    .toBe("AssetFlow-" + productName + "-Setup-${version}.exe");
  const script=text("desktop/build/installer.nsh");
  expect(script).toContain("customInit");
  if (String(productName) === "Community") expect(script).not.toMatch(/customUnInstall|Stop-Service|sc\.exe/);
  else expect(script).toContain("customUnInstall");
  expect(script).toContain("Abort");
  expect(script).not.toMatch(/^\s*(RMDir|Delete)\s/im);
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
