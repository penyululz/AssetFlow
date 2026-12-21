import {route} from "@/lib/server/http";
import {isUuid} from "@/lib/server/query-helpers";
import {licenceAccess,licenceSite,safeLicence,getLicence} from "@/lib/server/purchasing/licences";
import {can} from "@/lib/domain/permissions";
export async function GET(request:Request,{params}:{params:Promise<{id:string}>}){
  return route(request,"session",async({db,actor,principal})=>{
    const {id}=await params;
    const key=isUuid(id)?id:"00000000-0000-0000-0000-000000000000";
    return db.transaction(async tx=>{
      const lab=await licenceSite(tx,key,false);
      await licenceAccess(tx,principal,lab,false);
      const detail=await getLicence(tx,actor,key);
      return {...detail,licence:safeLicence(detail.licence,principal.kind==="local" || can(principal.grants,"finance.view",lab))};
    },{isolationLevel:"repeatable read"});
  });
}
