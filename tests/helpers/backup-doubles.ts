import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { sha256 } from "../../engine/backup";

export async function makeBackup(folder:string) {
  mkdirSync(folder,{recursive:true});
  const dump = path.join(folder,"database.dump");
  writeFileSync(dump,"sample");
  writeFileSync(path.join(folder,"manifest.json"),JSON.stringify({ version:2, automatic:true, database:"test",
    madeAt:new Date().toISOString(), migrations:40,dump:{file:"database.dump",bytes:6,sha256:await sha256(dump)},
    files:{count:0,bytes:0,entries:[]} }));
}

/** A private clock per fixture. Never change the process or browser clock. */
export function backupClock(start = "2026-12-17T01:00:00Z") {
  let at = Date.parse(start);
  return { now: () => new Date(at), advance: (ms:number) => { at += ms; } };
}

/** Unexpected calls fail locally. No fallback to a real network request. */
export function fakeProvider(...responses: Array<Response | Error | ((req: Request) => Response | Promise<Response>)>) {
  const calls: {method:string; path:string}[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    calls.push({method:req.method,path:new URL(req.url).pathname});
    const next = responses.shift();
    if (!next) throw Error("Unexpected provider call");
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next(req) : next;
  };
  return { fetcher, calls };
}
