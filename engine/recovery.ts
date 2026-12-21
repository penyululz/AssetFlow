import { randomBytes, randomUUID } from "node:crypto";
import { statfsSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { backup,restore,verifyBackup,sha256 } from "./backup";
import {changeJournal,readJournal} from "./backup-state";
import {removeLink,clearBackupNow} from "../lib/server/backup/google-drive";
import { paths, programs, writeJson, type Settings } from "./config";
import { OWNER_ROLE, APP_ROLE, databaseUrl, ensureRoles, initCluster, prepareDatabase, startServer, stopServer } from "./database";
import { finishConversion, holdAccess, workspaceMode } from "./edition";
import { newSecret, type Secrets } from "./secrets";

/** Both a rehearsal and a replacement must survive the same upgrade and open with the app's own access. */
async function openRestoredCopy(config: Settings, secrets: Secrets, migrations: number) {
  const journal = JSON.parse(readFileSync(path.join(programs().migrations, "meta", "_journal.json"), "utf8"));
  if (migrations > journal.entries.length) throw new Error("This backup needs a newer version of AssetFlow.");
  // The copy being opened is itself a backup: it is not backed up again before its upgrade.
  await prepareDatabase(config, secrets, { backupBeforeUpgrade: false });
  const app = new pg.Client({ connectionString: databaseUrl(APP_ROLE, secrets.appPassword, config) });
  await app.connect();
  try {
    const counts = await app.query<{ sites: number; items: number; uploads: number }>(
      "select (select count(*)::int from labs) as sites, (select count(*)::int from items) as items, (select count(*)::int from files) as uploads",
    );
    const mode = await workspaceMode(app);
    return {...counts.rows[0]!,mode};
  } finally {
    await app.end();
  }
}

/** Use throwaway credentials and a separate cluster. Never resolve the installed workspace or change AM_DATA_DIR. */
type InspectCopy=(config:Settings,secrets:Secrets,point:"before"|"after"|"promotion")=>Promise<void>;
export async function rehearseBackup(folder: string, port: number, availableBytes=Infinity, inspect?:InspectCopy) {
  const manifest=await verifyBackup(folder);
  requireCapacity(os.tmpdir(),manifest.dump.bytes*4+manifest.files.bytes,availableBytes);
  if(manifest.migrations>JSON.parse(readFileSync(path.join(programs().migrations,"meta","_journal.json"),"utf8")).entries.length)
    throw Error("This backup needs a newer version of AssetFlow.");
  const root = mkdtempSync(path.join(os.tmpdir(), "assetflow-recovery-"));
  const config: Settings = { id: randomBytes(3).toString("hex"), database: "asset_management", ports: { database: port, app: 0 } };
  const secrets = { superPassword: newSecret(), ownerPassword: newSecret(), appPassword: newSecret() };
  try {
    initCluster(secrets, root);
    if (!startServer(config, root)) throw new Error("Could not start a private database for the recovery check.");
    await ensureRoles(config, secrets);
    const manifest = await restore(folder, config, secrets, root);
    await inspect?.(config,secrets,"before");
    const counts = await openRestoredCopy(config, secrets, manifest.migrations);
    await inspect?.(config,secrets,"after");
    return { madeAt: manifest.madeAt, ...counts, files: manifest.files.count, bytes: manifest.files.bytes };
  } finally {
    stopServer(root);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
}

function requireCapacity(dir:string,needed:number,available=Infinity){
  const disk=statfsSync(dir);
  if(Math.min(available,disk.bavail*disk.bsize)<needed+64*1024*1024) throw Error("Not enough space for a safe recovery.");
}

async function targetSummary(config:Settings,secrets:Secrets){
  const client=new pg.Client({connectionString:databaseUrl(OWNER_ROLE,secrets.ownerPassword,config)});
  await client.connect();
  try{
    const {rows}=await client.query(`select (select name from organisation order by created_at limit 1) as name,
      (select count(*)::int from labs) as sites,(select count(*)::int from items) as items,
      (select count(*)::int from files) as uploads,
      pg_database_size(current_database())::float8 as bytes`);
    const mode = await workspaceMode(client);
    const {name,sites,items,uploads,bytes}=rows[0];
    return {name:String(name||"AssetFlow "+config.id),mode:String(mode),sites,items,uploads,bytes};
  }finally{await client.end();}
}
const countsOf=(row:{sites:number;items:number;uploads:number})=>JSON.stringify([row.sites,row.items,row.uploads]);
const identity=(config:Settings)=>JSON.stringify([config.id,config.database,paths().root,readJournal().workspace,...(config.server?[config.server]:[])]);
const digestOf=(folder:string)=>sha256(path.join(folder,"manifest.json"));

export async function reviewRecovery(folder:string,config:Settings,secrets:Secrets,port:number,availableBytes=Infinity,inspect?:InspectCopy){
  const digest=await digestOf(folder);
  const report=await rehearseBackup(folder,port,availableBytes,inspect);
  const current=await targetSummary(config,secrets);
  if(inspect && (current.mode!=="hosted" || current.sites || current.items || current.uploads)) throw Error("Import requires an empty host.");
  if(!inspect && current.mode!==report.mode) throw Error("A different workspace mode requires a separate conversion.");
  if((await digestOf(folder))!==digest) throw Error("The backup changed during the rehearsal.");
  const target=identity(config),receipt=randomUUID();
  changeJournal(j=>{
    j.lastTest={digest,at:new Date().toISOString()};
    j.review={importFrom:inspect?report.mode:undefined,digest,target,name:current.name,receipt,expires:Date.now()+600000,mode:current.mode,
      counts:countsOf(report),current:countsOf(current)};
  });
  return {...report,receipt,digest,current,name:current.name};
}
export type Confirmation={name:string;receipt:string};
type Boundary="staged"|"database"|"old-files"|"new-files"|"committed";

function completeRecovery(){
  changeJournal(j=>{
    delete j.review;
    j.policy.pauseUntil="forever";j.policy.revision++;
    j.workspace=randomUUID();
    for(const c of j.copies){
      c.owned=false;
      if(["pending","failed","checking"].includes(c.state)){c.state="held";delete c.session;}
    }
    j.warnings.push("Restored records. Review access and reconnect integrations before resuming uploads.");
  });
  clearBackupNow();
  removeLink();
}

const pendingFile = () => path.join(paths().stateDir, "pending-restore.json");
const keptNames = (config: Settings, stamp: string) => ({
  database: `${config.database.slice(0, 41)}_before_${stamp}`,
  files: `${paths().files}.before-${stamp}`,
});

/** The database renames commit together. If they did not commit, put the original files back too.
 * A lost connection during COMMIT is ambiguous, so look at the database names on a fresh connection. */
export async function recoverInterruptedRestore(config: Settings, secrets: Secrets) {
  if (!existsSync(pendingFile())) return;
  const { stamp, staging, receipt, expected, hosted } = JSON.parse(readFileSync(pendingFile(), "utf8"));
  if (typeof stamp !== "string" || !/^\d{14}$/.test(stamp) || typeof staging !== "string" || !/^am_recovery_[a-f0-9]{16}$/.test(staging)) {
    throw new Error("The recovery record is damaged. The workspace has not been opened.");
  }
  const kept = keptNames(config, stamp);
  const admin = new pg.Client({ connectionString: databaseUrl("postgres", secrets.superPassword, config, "postgres") });
  await admin.connect();
  try {
    const names = (await admin.query("select datname from pg_database where datname = any($1)", [[config.database, kept.database, staging]])).rows.map((row) => row.datname);
    if (!names.includes(config.database) || names.includes(kept.database) === names.includes(staging)) {
      throw new Error("Cannot identify the original database after an interrupted restore. The workspace has not been opened.");
    }
    const files = paths().files;
    if (names.includes(staging) && existsSync(kept.files)) {
      if (existsSync(files)) renameSync(files, `${files}.interrupted-${stamp}`);
      renameSync(kept.files, files);
    }
    if (!existsSync(files)) throw new Error("The uploaded files could not be recovered. The workspace has not been opened.");
    if(names.includes(kept.database) && receipt){
      const summary=await targetSummary(config,secrets);
      if(countsOf(summary)!==expected) throw Error("Restored record counts changed. The workspace remains closed.");
      if (hosted) finishConversion(paths().root);
      if(readJournal().review?.receipt===receipt) completeRecovery();
      else {clearBackupNow();removeLink();}
    }
    rmSync(pendingFile());
    return names.includes(kept.database);
  } finally {
    await admin.end();
  }
}

/** Called with the maintenance lock held and the desktop closed. Only the last step changes live names. */
export async function replaceWorkspace(folder:string,config:Settings,secrets:Secrets,confirmation:Confirmation,
  checkpoint:(stage:Boundary)=>void=()=>{},mode:"standalone"|"hosted"="standalone",inspect?:InspectCopy){
  if(!existsSync(paths().lock)) throw Error("Close the workspace and obtain the maintenance lock.");
  const review=readJournal().review;
  if(!review || Boolean(review.importFrom)!==Boolean(inspect) || !confirmation || review.receipt!==confirmation.receipt || review.expires<Date.now() ||
    review.target!==identity(config) || review.digest!==await digestOf(folder)) throw Error("Rehearse this backup for this workspace again.");
  const current=await targetSummary(config,secrets);
  if(current.mode!==mode || confirmation.name!==current.name || current.name!==review.name || current.mode!==review.mode ||
    countsOf(current)!==review.current) throw Error("Confirm the current workspace name and impact again.");
  const source=await verifyBackup(folder);
  requireCapacity(paths().root,source.dump.bytes*4+source.files.bytes+current.bytes);
  const where = paths();
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const kept = keptNames(config, stamp);
  const staging = `am_recovery_${randomBytes(8).toString("hex")}`;
  const stagedConfig = { ...config, database: staging };
  const admin = new pg.Client({ connectionString: databaseUrl("postgres", secrets.superPassword, config, "postgres") });
  await admin.connect();
  let stagedRoot: string | undefined;
  let staged = false;
  let restoreLogin = false;
  try {
    await recoverInterruptedRestore(config, secrets);
    const existing = await admin.query("select datname from pg_database where datname = any($1)", [[config.database, kept.database]]);
    if (!existing.rows.some((row) => row.datname === config.database)) {
      throw new Error("The current database could not be found. Open AssetFlow first to set up the workspace.");
    }
    if (existsSync(kept.files) || existing.rows.some((row) => row.datname === kept.database)) {
      throw new Error("An earlier copy already has this name. Wait a second and try again.");
    }
    if(config.server) {
      // Pause only this database. Staging must still be checked through the real restricted role.
      const role=await admin.query("select has_database_privilege($1::name,$2::name,'CONNECT') as allowed",[APP_ROLE,config.database]);
      if(role.rows[0]?.allowed){
        await admin.query(`revoke connect on database "${config.database}" from ${APP_ROLE}`);
        restoreLogin=true;
        const access=await admin.query("select has_database_privilege($1::name,$2::name,'CONNECT') as allowed",[APP_ROLE,config.database]);
        if(access.rows[0]?.allowed) throw Error("The application still has access. Check database permissions.");
      }
      await admin.query("select pg_terminate_backend(pid,5000) from pg_stat_activity where datname=$1 and usename=$2",[config.database,APP_ROLE]);
    }
    const writers=await admin.query("select 1 from pg_stat_activity where datname=$1 and backend_type='client backend'",[config.database]);
    if(writers.rowCount) throw Error("Close all active workspace connections before replacing records.");
    const safety=(await backup(config,secrets,undefined,undefined,"manual",{lockHeld:true})).folder;
    await verifyBackup(safety);
    stagedRoot = mkdtempSync(path.join(path.dirname(where.files), "recovery-"));
    const manifest = await restore(folder, stagedConfig, secrets, stagedRoot);
    staged = true;
    const ready=await openRestoredCopy(stagedConfig,secrets,manifest.migrations);
    if(ready.mode!==(review.importFrom??review.mode) || countsOf(ready)!==review.counts || await digestOf(folder)!==review.digest)
      throw Error("The staged copy differs from the rehearsal.");
    await inspect?.(stagedConfig,secrets,"promotion");
    await holdAccess(stagedConfig,secrets,mode==="hosted");
    checkpoint("staged");
    mkdirSync(where.files, { recursive: true });
    writeJson(pendingFile(), { stamp, staging,hosted:mode==="hosted",receipt:review.receipt,expected:review.counts });
    try {
      await admin.query("begin");
      await admin.query(`alter database "${config.database}" rename to "${kept.database}"`);
      await admin.query(`alter database "${staging}" rename to "${config.database}"`);
      checkpoint("database");
      renameSync(where.files, kept.files);
      checkpoint("old-files");
      renameSync(paths(stagedRoot).files, where.files);
      checkpoint("new-files");
      await admin.query("commit");
      staged = false;
      checkpoint("committed");
      await recoverInterruptedRestore(config,secrets);
    } catch (error) {
      await admin.query("rollback").catch(() => undefined);
      if (!(await recoverInterruptedRestore(config, secrets))) throw error;
      staged = false;
    }
    return { safety, madeAt: manifest.madeAt, keptDatabase: kept.database, keptFiles: kept.files };
  } finally {
    try {
      if (!existsSync(pendingFile())) {
        if (staged) await admin.query(`drop database "${staging}" with (force)`);
        if (stagedRoot) rmSync(stagedRoot, { recursive: true, force: true, maxRetries: 3 });
      }
    } finally {
      try { if(restoreLogin) await admin.query(`grant connect on database "${config.database}" to ${APP_ROLE}`); }
      finally { await admin.end(); }
    }
  }
}
