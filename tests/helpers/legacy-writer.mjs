// Copied into a temporary export of 33b1e42 by legacy-archive.test.ts.
// Every relative import below must resolve to that old source tree.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { backup } from "./engine/backup.ts";
import { prepareDatabase, APP_ROLE, databaseUrl } from "./engine/database.ts";
import { packBackup } from "./lib/server/backup-pack.ts";
import { makeDb } from "./lib/server/db.ts";
import { localWorkspaceActor } from "./lib/server/local-workspace.ts";
import { storeFile } from "./lib/server/files.ts";
import { getFinance } from "./lib/server/finance.ts";
import { getRevision, buildWeekReport } from "./lib/server/reports.ts";
import { reportToExcel, reportToPdf } from "./lib/server/export.ts";
import { readWorkbook } from "./lib/server/workbook.ts";
import { fridayOnOrAfter, todayIn } from "./lib/domain/weeks.ts";
import { mutate } from "./tests/helpers/testdb.ts";

const { root, config, secrets, password } = JSON.parse(readFileSync(0, "utf8"));
if (root !== process.env.AM_DATA_DIR || !root.endsWith("old-host")) throw Error("Missing isolated source");
mkdirSync(join(root, "secrets"), { recursive:true });
await prepareDatabase(config, secrets);
const { db, pool } = makeDb(databaseUrl(APP_ROLE, secrets.appPassword, config));
try {
  const actor = await localWorkspaceActor(db);
  const save = (action, fields) => mutate(db, actor, action, fields);
  const { lab } = await save("lab.create", { name:"Legacy lab" });
  const labId = lab.id;
  const { person } = await save("person.create", { name:"Test Custodian" });
  const { item } = await save("item.create", { labId, kind:"equipment", tracking:"individual", name:"Legacy camera", personId:person.id });
  const { item:stock } = await save("item.create", { labId, kind:"supply", name:"Legacy paper", quantity:7, stockUnit:"boxes" });
  const id = item.id;
  await save("finance.save", { id, expectedVersion:item.version, effectiveFrom:"2020-01-01", replacement:null,
    valuation:{originalCostMinor:100000,currency:"MYR",inServiceOn:"2020-01-01",depreciation:{method:"straight_line",usefulLifeMonths:10,residualValueMinor:10000}} });
  const file = await storeFile(db, actor, {name:"manual.pdf", bytes:Buffer.from("%PDF-1.4\n" + "fixture".repeat(20)), purpose:"item"});
  await save("item.attachment.add", {itemId:id,fileId:file.id,kind:"document",documentType:"manual"});
  const weekEnding = fridayOnOrAfter(todayIn());
  const { inspection } = await save("inspection.open",{labId,weekEnding});
  const inspectionId = inspection.id;
  await save("inspection.observe",{inspectionId,itemId:id,groups:[{quantity:1,presence:"present",condition:"working"}]});
  await save("inspection.declare",{inspectionId,noIncidents:true});
  const version = (await buildWeekReport(db,actor,labId,weekEnding)).inspection.version;
  await save("inspection.submit",{inspectionId,expectedVersion:version});
  const { checkout } = await save("checkout.create",{itemId:id,quantity:1,recipientKind:"person",recipientName:"Test Borrower"});
  const {meta,report} = await getRevision(db,actor,inspectionId);
  writeFileSync(join(root,"reference.pdf"),await reportToPdf(meta,report));
  const workbook = await readWorkbook(await reportToExcel(meta,report));
  const {calculation} = await getFinance(db,actor,{item:id,asOf:"2020-04-01"});
  const {folder} = await backup(config,secrets,root,join(root,"snapshot"));
  await packBackup(folder,join(root,"legacy.afbackup"),password);
  writeFileSync(join(root,"reference.json"),JSON.stringify({id,tag:item.tag,personId:person.id,stock:stock.id,
    checkout:checkout.id,inspectionId,labId,report,calculation,workbook,fileId:file.id}));
} finally { await pool.end(); }
