// Refuse a partial stage or a standalone-only stage before calling the package tool.
import { existsSync,readFileSync,statSync } from "node:fs";
import path from "node:path";
const root=path.resolve(import.meta.dirname,"..");
const stage=path.join(root,"dist","stage","app");
const desktop=JSON.parse(readFileSync(path.join(root,"desktop","package.json"),"utf8"));
const expected=desktop.version;
const edition=readFileSync(path.join(stage,"EDITION"),"utf8").trim();
if (!["Community","Professional","Owner"].includes(edition)) throw Error("Unknown Windows edition");
if (desktop.build.nsis.artifactName !== "AssetFlow-" + edition + "-Setup-${version}.exe")
  throw Error("Refusing to package a different edition under this installer name.");
const hosted=["AssetFlowHost.exe","service.ps1","host-check.ps1","console-dist/index.html","console-dist/console.js","console-dist/console.css","drizzle/extension/meta/_journal.json"];
if (edition==="Community" && [...hosted,"console-dist","drizzle/extension","runtime/caddy","runtime/cloudflared"].some(file=>existsSync(path.join(stage,file)))) throw Error("Shared files in Community stage");
for(const relative of [...(edition==="Community"?[]:hosted),"engine-dist/cli.mjs","server.js","runtime/node/node.exe",
  "runtime/pgsql/bin/postgres.exe","licenses/PostgreSQL.txt","licenses/Node.txt"]){
  const info=statSync(path.join(stage,relative));
  if(!info.isFile() || !info.size)throw Error("Missing Windows host file "+relative);
}
for(const name of ["caddy","cloudflared"]) // Optional, but never without its licence.
  if(existsSync(path.join(stage,"runtime",name)) && !(statSync(path.join(stage,"runtime",name,name+".exe")).size && statSync(path.join(stage,"licenses",name+".txt")).size))
    throw Error("Incomplete gateway program "+name);
if(readFileSync(path.join(stage,"VERSION"),"utf8").trim()!==expected)throw Error("The desktop and staged host versions differ.");
