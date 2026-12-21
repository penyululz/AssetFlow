import { seedRecovery, checkRecovery } from "../helpers/recovery-edition";
import {test,expect,vi} from "vitest";
import {once} from "node:events";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import path from "node:path";
import {existsSync,rmSync,mkdtempSync,readdirSync,writeFileSync,readFileSync} from "node:fs";
import pg from "pg";
import {init} from "../../engine/cli";
import {paths} from "../../engine/config";
import {backup,maintenanceLock,verifyBackup} from "../../engine/backup";
import {databaseUrl,OWNER_ROLE,startServer,stopServer} from "../../engine/database";
import {loadSecrets} from "../../engine/secrets";
import {readJournal} from "../../engine/backup-state";
import {reviewRecovery,replaceWorkspace} from "../../engine/recovery";

async function port(){
  const s=createServer().listen(0,"127.0.0.1");
  await once(s,"listening");
  const address=s.address();s.close();await once(s,"close");
  if(!address || typeof address==="string") throw Error("Missing port");
  return address.port;
}

test("rehearsal preserves the original and replacement rolls back interrupted promotion boundaries",async()=>{
  const dir=mkdtempSync(path.join(tmpdir(),"af-drill-"));
  vi.stubEnv("AM_DATA_DIR",dir);
  vi.stubEnv("AM_INSTALL_DIR",path.resolve(import.meta.dirname,"../.."));
  const {config}=await init({ports:{app:await port(),database:await port()}});
  const secrets=loadSecrets();
  const query=async(sql:string)=>{
    const c=new pg.Client({connectionString:databaseUrl(OWNER_ROLE,secrets.ownerPassword,config)});
    await c.connect();
    try{return (await c.query(sql)).rows;}finally{await c.end();}
  };
  try{
    startServer(config);
    await query("insert into labs(number,code,name) values(1,'D1','Before')");
    await seedRecovery(query);
    const {folder}=await backup(config,secrets);
    await query("update labs set name='After'");
    const marker=path.join(paths().files,"current-only");
    writeFileSync(marker,"current");
    await expect(reviewRecovery(folder,config,secrets,await port(),0)).rejects.toThrow(/space/);
    const report=await reviewRecovery(folder,config,secrets,await port());
    expect(report.sites).toBe(1);
    expect(readJournal().lastTest?.digest).toBe(report.digest);
    const original=async()=>{
      expect(await query("select name from labs")).toEqual([{name:"After"}]);
      expect(readFileSync(marker,"utf8")).toBe("current");
    };
    await original();
    const confirmation={name:report.name,receipt:report.receipt};
    const release=maintenanceLock(dir,"a test replacement");
    try{
      await expect(replaceWorkspace(folder,config,secrets,{...confirmation,name:"wrong"})).rejects.toThrow(/confirm/i);
      await expect(replaceWorkspace(folder,config,secrets,{...confirmation,receipt:"wrong"})).rejects.toThrow(/rehears/i);
      const manifest=path.join(folder,"manifest.json");
      const contents=readFileSync(manifest,"utf8");
      writeFileSync(manifest,contents+" ");
      await expect(replaceWorkspace(folder,config,secrets,confirmation)).rejects.toThrow(/rehears/i);
      writeFileSync(manifest,contents);
      for(const point of ["staged","database","old-files","new-files"]){
        await expect(replaceWorkspace(folder,config,secrets,confirmation,stage=>{
          if(stage===point) throw Error("Interruption at "+stage);
        })).rejects.toThrow("Interruption at "+point);
        await original();
      }
      const done=await replaceWorkspace(folder,config,secrets,confirmation,stage=>{
        if(stage==="committed") throw Error("Lost reply");
      });
      expect(await query("select name from labs")).toEqual([{name:"Before"}]);
      expect(existsSync(marker)).toBe(false);
      await checkRecovery(query);
      expect(readFileSync(path.join(done.keptFiles,"current-only"),"utf8")).toBe("current");
      expect(readdirSync(paths().backups).length).toBeGreaterThan(1);
      await verifyBackup(done.safety);
      expect(readJournal().policy.pauseUntil).toBe("forever");
      await expect(replaceWorkspace(folder,config,secrets,confirmation)).rejects.toThrow(/rehears/i);
    }finally{release();}
  }finally{
    stopServer(dir);vi.unstubAllEnvs();rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:300});
  }
},300000);
