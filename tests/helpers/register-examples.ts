import {mutate,type TestDb} from "./testdb";
import type {seedSites} from "./sample-workspace";
import {todayIn} from "@/lib/domain/weeks";

// Only for the dedicated layout fixture. Model each state through application writes.
export const examples=[
  ["lp3","L1-LP-003","HP ProBook 440","Room B","H440-0003","loan"],
  ["pr4","L1-PR-004","Epson EB-X49","Store 1","EBX49-0004","available"],
  ["lp8","L1-LP-008","Dell Latitude 5420","Room B","DL5420-0008","late"],
  ["sw5","L1-SW-005","Cisco Catalyst 1000","Room A","C1000-0005","available"],
  ["pc22","L1-PC-022","Lenovo ThinkCentre","Room A","LTC-0022","repair"],
  ["wc12","L1-WC-012","Logitech C920","Store 1","C920-0012","available"],
  ["mn17","L1-MN-017","Dell P2422H","Room A","P2422-0017","available"],
  ["pc12","L1-PC-012","Acer Veriton","Store 1","ACV-0012","archived"]
] as const;

export async function seedRegister(t:TestDb,sites:Awaited<ReturnType<typeof seedSites>>){
  const options=await t.owner.query("select seed_key,id from ref_options where seed_key like 'functional_condition.%'");
  const ids=Object.fromEntries(options.rows.map(row=>[row.seed_key,row.id]));
  for(const [,tag,name,location,serial,state] of examples){
    const {item}=await mutate<{item:{id:string;version:number}}>(t.db,t.admin,"item.create",{
      labId:sites.a.lab.id,kind:"equipment",tracking:"individual",name,tag,serial,location
    });
    await mutate(t.db,t.admin,"assessment.create",{itemId:item.id,groups:[{quantity:1,
      functionalConditionId:ids[state==="repair"?"functional_condition.not_working":"functional_condition.working"]}]});
    if(state==="loan"||state==="late"){
      await mutate(t.db,t.admin,"checkout.create",{itemId:item.id,quantity:1,recipientKind:"person",recipientName:"Test borrower",dueDate:todayIn()});
      if(state==="late")await t.owner.query("update checkouts set due_date=$1::date-1 where item_id=$2",[todayIn(),item.id]);
    }
    if(state==="repair")await mutate(t.db,t.admin,"workorder.create",{itemId:item.id,priorityId:sites.priorityId,title:"Keyboard"});
    if(state==="archived")await mutate(t.db,t.admin,"item.archive",{id:item.id,expectedVersion:item.version});
  }
}
