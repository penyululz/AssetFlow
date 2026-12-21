/** Host state stays outside the business database, snapshots and portable archives. */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { mkdirSync } from "node:fs";
import { publishHealth } from "./edition";
import { DatabaseSync } from "node:sqlite";
import { googleDir, type GoogleLink } from "../lib/server/backup/google-drive";

export type Copy = {
  id:string; folder:string; madeAt:string; digest:string; bytes:number;
  destination:string | null; folderId?:string; owned:boolean; automatic:boolean;
  state:"pending"|"held"|"local"|"verified"|"checking"|"failed";
  attempts:number; retryAt?:string; problem?:string; remoteId?:string; uploadedAt?:string;
  encryptedDigest?:string; encryptedBytes?:number; session?:string; accountKey?:string; reservedId?:string; acknowledged?:number; localRemoved?:boolean; remoteRemoved?:boolean;
};
export type Policy = {
  revision:number; localKeep:number; driveKeep:number; pauseUntil?:string;
  zone?:string; time?:string; weekdays?:number[];
};
export type Journal = {
  version:1; installation:string; workspace:string; policy:Policy; copies:Copy[];
  migrated:boolean; warnings:string[]; generation:number;
  lease?:{holder:string;generation:number;expires:number;copyId?:string};
  creating?:{folder:string;madeAt:string;destination:string|null;folderId?:string;automatic:boolean;occurrence?:string};
  lastOccurrence?:string; missed:string[]; nextRun?:string; lastTest?:{digest:string;at:string};
  review?:{importFrom?:string;digest:string;target:string;name:string;receipt:string;expires:number;mode:string;counts:string;current:string};
};
const initial = ():Journal => ({
  version:1, installation:randomUUID(),workspace:randomUUID(),
  policy:{revision:1,localKeep:14,driveKeep:14},copies:[],migrated:false,warnings:[],generation:0,missed:[],
});

const worker = new AsyncLocalStorage<{holder:string;generation:number;now:()=>number}>();

export async function withWorker<T>(clock:()=>Date, work:()=>Promise<T>) {
  const now=()=>clock().getTime();
  const holder=randomUUID();
  const ttl=5*60000;
  const generation=changeJournal(j=>{
    if(j.lease && j.lease.expires>now()) return;
    j.lease={generation:++j.generation,holder,expires:now()+ttl};
    return j.generation;
  });
  if(!generation) return;
  try {
    return await worker.run({holder,generation,now},async()=>{
      const pulse=setInterval(()=>{
        try { changeJournal(j=>{ j.lease!.expires=now()+ttl; }); }
        catch { clearInterval(pulse); }
      },30000);
      pulse.unref();
      try { return await work(); } finally { clearInterval(pulse); }
    });
  } finally {
    changeJournal(j=>{ if(j.lease?.holder===holder && j.lease.generation===generation) delete j.lease; });
  }
}

/** Only synchronous changes under a short local write lock. Never hold it across network or dump work. */
export function changeJournal<T>(change:(j:Journal)=>T, readOnly=false):T {
  mkdirSync(googleDir(),{recursive:true,mode:0o700});
  const db = new DatabaseSync(path.join(googleDir(),"backup-journal.sqlite"));
  try {
    db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS journal (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL); BEGIN IMMEDIATE");
    const row = db.prepare("SELECT payload FROM journal WHERE id=1").get();
    const j:Journal = row ? JSON.parse(String(row.payload)) : initial();
    if (j.version !== 1 || !Array.isArray(j.copies)) throw Error("Unsupported backup journal. Local files were left in place.");
    const active=worker.getStore();
    if(active && (j.lease?.holder!==active.holder || j.lease.generation!==active.generation ||
        j.lease.expires<=active.now())) throw Error("Backup worker expired. Check history.");
    const result = change(j);
    if (!readOnly || !row) db.prepare("INSERT OR REPLACE INTO journal VALUES (1,?)").run(JSON.stringify(j));
    db.exec("COMMIT");
    if (!readOnly && process.env.AM_DATA_DIR) publishHealth(j);
    return result;
  } finally { db.close(); }
}
export const readJournal = () => changeJournal(j=>j,true);
export const destinationOf = (link:GoogleLink|null) => link
  ? createHash("sha256").update(JSON.stringify([link.subject ?? link.email.toLowerCase(),link.linkedAt])).digest("hex") : null;
